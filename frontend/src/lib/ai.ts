import { ApiRequestError, apiFetch, apiResponse } from "@/lib/api";
import type { Message } from "@/lib/types";

export type AiProvider = "gemini" | "groq";
export type AssistantTurn = { prompt: string; answer: string };
export const aiProviderNames: Record<AiProvider, string> = { gemini: "Gemini", groq: "Groq" };
export const aiLanguages = { en: "English", si: "Sinhala", ta: "Tamil" } as const;
export const writingStyles = { grammar: "Correct grammar", professional: "Make professional", friendly: "Make friendly", concise: "Shorten and clarify" } as const;
export const aiTextLimit = 4000;
const maxBatchMessages = 24;
const batchTextLimit = 12_000;
export type AiTextMessage = Pick<Message, "id" | "chatId" | "content" | "expiresAt">;
export type AiSummary = { summary: string; keyPoints: string[]; actionItems: string[] };

export function canShareText(message: Message) {
  if (message.deletedForEveryone || message.type !== "TEXT" || message.attachment || message.attachmentUrl ||
    (message.expiresAt && Date.parse(message.expiresAt) <= Date.now()) || !message.content.trim() || message.content.length > aiTextLimit) return false;
  if (message.content.trimStart().startsWith("{")) {
    try {
      const value = JSON.parse(message.content);
      if (["contact", "poll", "event", "sticker", "video", "document", "voice"].includes(value?.kind)) return false;
    } catch {}
  }
  return true;
}

export function chooseAiText(messages: Message[]) {
  const selected: AiTextMessage[] = [];
  let remaining = batchTextLimit;
  for (const message of [...messages].sort((first, second) => second.id - first.id)) {
    if (selected.length >= maxBatchMessages) break;
    if (!canShareText(message) || message.content.length > remaining) continue;
    const { id, chatId, content, expiresAt } = message;
    selected.push({ id, chatId, content, expiresAt });
    remaining -= content.length;
  }
  return selected.reverse();
}

export function aiAdvanced<T>(path: "summary" | "semantic-search" | "transcribe" | "assistant-voice" | "files" | "sticker", input: object, provider: AiProvider, signal: AbortSignal) {
  return apiFetch<T>("/ai/" + path, { method: "POST", signal, body: JSON.stringify({ ...input, provider, consent: true }) });
}

export type AiTask =
  | { task: "write"; draft: string; style: keyof typeof writingStyles }
  | ({ chatId: number; messageId: number; expectedText: string } & (
    { task: "reply" } | { task: "translate"; language: keyof typeof aiLanguages; live?: true }
  ));

export function aiTool<T extends { text: string } | { suggestions: string[] }>(
  input: AiTask, provider: AiProvider, signal: AbortSignal
) {
  return apiFetch<T>("/ai/tools", {
    method: "POST", signal, body: JSON.stringify({ ...input, provider, consent: true })
  });
}

export function recentAssistantTurns(history: AssistantTurn[]) {
  const turns: AssistantTurn[] = [];
  let length = 0;
  for (const turn of history.slice(-6).reverse()) {
    length += turn.prompt.length + turn.answer.length;
    if (length > 24_000) break;
    turns.unshift(turn);
  }
  return turns;
}

export async function streamAssistant(prompt: string, history: AssistantTurn[], provider: AiProvider,
  signal: AbortSignal, onChunk: (text: string) => void) {
  const response = await apiResponse("/ai/assistant", {
    method: "POST", signal, body: JSON.stringify({ consent: true, provider, prompt, history })
  });
  const disconnected = () => new Error("The AI response was interrupted. Try again.");
  if (!response.body || !response.headers.get("Content-Type")?.includes("application/x-ndjson")) throw disconnected();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) throw disconnected();
      buffer += decoder.decode(result.value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const event = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (event.type === "done" && answer.trim()) return answer.trim();
        if (event.type === "error") throw new Error(event.message || "The AI provider could not respond.");
        if (event.type !== "delta" || typeof event.text !== "string") throw disconnected();
        answer += event.text;
        if (answer.length > 12_000) throw disconnected();
        onChunk(answer);
        newline = buffer.indexOf("\n");
      }
      if (buffer.length > 65_000) throw disconnected();
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function aiErrorMessage(error: unknown) {
  if (error instanceof ApiRequestError) return error.message;
  if (error instanceof TypeError) return "Chatty could not reach AI. Check your connection and try again.";
  return error instanceof Error ? error.message : "AI could not complete the request.";
}
