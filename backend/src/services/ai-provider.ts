import { ApiError } from "../utils/api-error.js";

export type AiProviderName = "gemini" | "groq";
type AiTurn = { role: "user" | "assistant"; content: string };
export type AiRequest = { instruction: string; turns: AiTurn[]; maxTokens: number; json?: boolean };
export type AiProvider = {
  name: AiProviderName;
  generate(request: AiRequest, signal: AbortSignal): Promise<string>;
  stream(request: AiRequest, signal: AbortSignal): AsyncIterable<string>;
};

const unavailable = () => new ApiError(502, "AI_PROVIDER_ERROR", "The AI provider could not complete the request. Try again shortly.");
const refused = () => new ApiError(422, "AI_RESPONSE_BLOCKED", "The AI provider could not process this content.");

function providerFailure(status: number) {
  if (status === 429 || status === 402) return new ApiError(429, "AI_QUOTA_LIMIT", "The AI provider quota has been reached. Try again later.");
  if (status === 401 || status === 403 || status === 404) {
    return new ApiError(503, "AI_CONFIGURATION", "The AI provider rejected the server configuration.");
  }
  if (status === 408 || status === 504) return new ApiError(504, "AI_TIMEOUT", "The AI provider timed out. Try again.");
  return unavailable();
}

function providerError(error: unknown, signal: AbortSignal) {
  if (signal.aborted && signal.reason?.name === "TimeoutError") {
    return new ApiError(504, "AI_TIMEOUT", "The AI provider timed out. Try again.");
  }
  return error instanceof ApiError ? error : unavailable();
}

async function* events(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      for (let boundary = /\r?\n\r?\n/.exec(buffer); boundary; boundary = /\r?\n\r?\n/.exec(buffer)) {
        const event = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (event.length > 128_000) throw unavailable();
        const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart()).join("\n");
        if (data) yield data;
      }
      if (buffer.length > 128_000 || (done && buffer.trim())) throw unavailable();
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

type ProviderPayload = {
  error?: { code?: number | string };
  promptFeedback?: { blockReason?: string };
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  choices?: { finish_reason?: string; message?: { content?: string }; delta?: { content?: string } }[];
};

function readPayload(provider: AiProviderName, payload: ProviderPayload, streaming: boolean) {
  if (payload.error) throw providerFailure(Number(payload.error.code));
  if (provider === "gemini") {
    const candidate = payload.candidates?.[0];
    const finish = candidate?.finishReason;
    if (payload.promptFeedback?.blockReason || (finish && !["STOP", "MAX_TOKENS", "FINISH_REASON_UNSPECIFIED"].includes(finish))) {
      throw refused();
    }
    return {
      text: candidate?.content?.parts?.filter((part) => !part.thought).map((part) => part.text ?? "").join("") ?? "",
      finished: finish === "STOP" || finish === "MAX_TOKENS"
    };
  }
  const choice = payload.choices?.[0];
  if (choice?.finish_reason === "content_filter") throw refused();
  const text = (streaming ? choice?.delta?.content : choice?.message?.content) ?? "";
  if (typeof text !== "string") throw unavailable();
  return { text, finished: false };
}

export function createAiProvider(env: NodeJS.ProcessEnv = process.env, requestFetch: typeof fetch = fetch): AiProvider | null {
  const name = env.CHATTY_AI_PROVIDER?.trim().toLowerCase();
  if (name !== "gemini" && name !== "groq") return null;
  const key = (name === "gemini" ? env.GEMINI_API_KEY : env.GROQ_API_KEY)?.trim();
  const model = (name === "gemini" ? env.GEMINI_MODEL : env.GROQ_MODEL)?.trim();
  if (!key || !model || !/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)?$/i.test(model)) return null;
  const provider = name;

  async function request({ instruction, turns, maxTokens, json }: AiRequest, stream: boolean, signal: AbortSignal) {
    const gemini = provider === "gemini";
    const url = gemini
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model!)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`
      : "https://api.groq.com/openai/v1/chat/completions";
    const auth: Record<string, string> = gemini ? { "x-goog-api-key": key! } : { Authorization: `Bearer ${key}` };
    const body = gemini ? {
      systemInstruction: { parts: [{ text: instruction }] },
      contents: turns.map(({ role, content }) => ({ role: role === "assistant" ? "model" : "user", parts: [{ text: content }] })),
      generationConfig: { maxOutputTokens: maxTokens, ...(json && { responseMimeType: "application/json" }) }
    } : {
      model, messages: [{ role: "system", content: instruction }, ...turns], max_completion_tokens: maxTokens, stream,
      ...(json && { response_format: { type: "json_object" } })
    };
    const response = await requestFetch(url, {
      method: "POST", redirect: "error", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body), signal
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw providerFailure(response.status);
    }
    return response;
  }

  async function fullText(response: Response) {
    const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
    if (!reader) throw unavailable();
    let body = "";
    try {
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        body += part.value;
        if (body.length > 128_000) throw unavailable();
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const text = readPayload(provider, JSON.parse(body), false).text.trim();
    if (!text || text.length > 12_000) throw unavailable();
    return text;
  }

  return {
    name: provider,
    async generate(input, signal) {
      try { return await fullText(await request(input, false, signal)); }
      catch (error) { throw providerError(error, signal); }
    },
    async *stream(input, signal) {
      try {
        const response = await request(input, true, signal);
        if (response.headers.get("Content-Type")?.includes("application/json")) {
          yield await fullText(response);
          return;
        }
        if (!response.body || !response.headers.get("Content-Type")?.includes("text/event-stream")) throw unavailable();
        let finished = false;
        let total = 0;
        for await (const event of events(response.body)) {
          if (event === "[DONE]") { finished = true; break; }
          const chunk = readPayload(provider, JSON.parse(event), true);
          finished ||= chunk.finished;
          if (!chunk.text) continue;
          total += chunk.text.length;
          if (total > 12_000) throw unavailable();
          yield chunk.text;
        }
        if (!finished) throw unavailable();
      } catch (error) {
        throw providerError(error, signal);
      }
    }
  };
}
