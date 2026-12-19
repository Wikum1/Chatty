"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "@/components/common/Dialog";
import { apiFetch, getSessionId } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { restoreAssistantHistory, saveAssistantHistory } from "@/lib/offline-store";
import {
  aiErrorMessage, aiLanguages, aiProviderNames, aiTextLimit, aiTool, recentAssistantTurns,
  streamAssistant, writingStyles, type AiProvider, type AiTask, type AssistantTurn
} from "@/lib/ai";

type AiStatus = { provider: AiProvider | null; voice?: boolean; files?: boolean; stickers?: boolean; error?: string };

export function useAiStatus() {
  const [result, setResult] = useState<AiStatus | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    apiFetch<AiStatus>("/ai/status?capabilities=1", { signal: controller.signal })
      .then(setResult)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ provider: null, error: aiErrorMessage(error) });
      });
    return () => controller.abort();
  }, []);
  return result;
}

export function ProviderStatus({ status, shared }: { status: ReturnType<typeof useAiStatus>; shared: string }) {
  if (!status) return <p className="muted text-sm" role="status">Checking AI availability…</p>;
  if (!status.provider) return <p className="muted text-sm" role="status">{status.error || "AI is unavailable until a provider is configured on the server."}</p>;
  return <p className="muted text-sm">{shared} sent to {aiProviderNames[status.provider]} when you submit.</p>;
}

type TaskDialogProps = { onClose: () => void } & (
  | { kind: "reply" | "translate"; source: string; chatId: number; messageId: number; onAddToDraft: (reply: string) => void; draftLength: number }
  | { kind: "write"; source: string; currentDraft: string; onReplaceDraft: (value: string) => void }
);

export function AiTaskDialog(props: TaskDialogProps) {
  const { kind, source, onClose } = props;
  const status = useAiStatus();
  const [language, setLanguage] = useState<keyof typeof aiLanguages>("en");
  const [style, setStyle] = useState<keyof typeof writingStyles>("grammar");
  const [preview, setPreview] = useState<{ text: string } | { suggestions: string[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const changed = props.kind === "write" && props.currentDraft !== source;
  const title = { reply: "Smart Reply", translate: "Translate message", write: "Writing Assistant" }[kind];

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!status?.provider || request.current || changed) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setPreview(null);
    setError("");
    try {
      let input: AiTask;
      if (props.kind === "write") input = { task: "write", style, draft: source };
      else {
        const selection = { chatId: props.chatId, messageId: props.messageId, expectedText: source };
        input = props.kind === "reply" ? { ...selection, task: "reply" } : { ...selection, task: "translate", language };
      }
      const response = await aiTool(input, status.provider, controller.signal);
      if (!controller.signal.aborted) setPreview(response);
    } catch (error) {
      if (!controller.signal.aborted) setError(aiErrorMessage(error));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <Dialog title={title} onClose={onClose}>
    <form className="dialog-fields" onSubmit={generate}>
      <ProviderStatus status={status} shared={kind === "write" ? "Your draft is" : "The selected message below is"} />
      <div className="field-label">{kind === "write" ? "Original draft" : "Selected message"}<p className="ai-text-preview" dir="auto">{source}</p></div>
      {kind === "translate" && <label className="field-label">Translate to
        <select className="form-input" value={language} disabled={busy} onChange={(event) => {
          setLanguage(event.target.value as keyof typeof aiLanguages); setPreview(null);
        }}>
          {Object.entries(aiLanguages).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
        </select>
      </label>}
      {kind === "write" && <label className="field-label">Revision
        <select className="form-input" value={style} disabled={busy} onChange={(event) => {
          setStyle(event.target.value as keyof typeof writingStyles); setPreview(null);
        }}>
          {Object.entries(writingStyles).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
        </select>
      </label>}
      {changed && <p className="muted text-sm" role="status">The draft changed. Reopen Writing Assistant to revise the current draft.</p>}
      {error && <p className="danger-text text-sm" role="alert">{error}</p>}
      <button type="submit" className="btn-primary" disabled={busy || !status?.provider || changed}>
        {busy ? "Generating…" : kind === "reply" ? "Generate 3 replies" : kind === "translate" ? "Translate message" : "Generate preview"}
      </button>
      {preview && "text" in preview && <div className="dialog-fields" role="region" aria-label={kind === "translate" ? "Translation" : "Revised draft"}>
        <div className="field-label">{kind === "translate" ? aiLanguages[language] + " translation" : "Revised draft"}
          <p className="ai-text-preview" dir="auto" lang={kind === "translate" ? language : undefined}>{preview.text}</p>
        </div>
        {props.kind === "write" && <button type="button" className="btn-secondary" disabled={changed}
          onClick={() => { props.onReplaceDraft(preview.text); onClose(); }}>Replace draft</button>}
      </div>}
      {preview && "suggestions" in preview && props.kind === "reply" && <div className="dialog-fields" role="region" aria-label="Reply suggestions">
        <p className="muted text-sm">Choose a reply to add it to your draft.</p>
        {preview.suggestions.map((reply) => <button key={reply} type="button" className="btn-secondary ai-reply-option" dir="auto"
          disabled={reply.length + props.draftLength + (props.draftLength ? 1 : 0) > aiTextLimit}
          onClick={() => { props.onAddToDraft(reply); onClose(); }}>{reply}</button>)}
      </div>}
    </form>
  </Dialog>;
}

const historyLimit = 30;

function readHistory(payload: unknown): AssistantTurn[] {
  if (!Array.isArray(payload)) return [];
  return payload.slice(-historyLimit).filter((turn): turn is AssistantTurn =>
    typeof turn?.prompt === "string" && turn.prompt.trim().length > 0 && turn.prompt.length <= aiTextLimit &&
    typeof turn?.answer === "string" && turn.answer.trim().length > 0 && turn.answer.length <= 12_000);
}

export function AiAssistantDialog({ userId, onClose, onMedia, initialDraft = "" }: {
  userId: number; onClose: () => void; onMedia: () => void; initialDraft?: string;
}) {
  const { token, offlineUnlocked } = useAuth();
  const [history, setHistory] = useState<AssistantTurn[]>([]);
  const [loading, setLoading] = useState(offlineUnlocked);
  const [draft, setDraft] = useState(initialDraft);
  const [pending, setPending] = useState<AssistantTurn | null>(null);
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [reading, setReading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const spoken = useRef<SpeechSynthesisUtterance | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const status = useAiStatus();
  useEffect(() => {
    if (!token || !offlineUnlocked) return;
    let current = true;
    void restoreAssistantHistory({ id: userId, token }).then((saved) => {
      if (current && getSessionId() === token) setHistory(readHistory(saved));
    }).catch(() => { if (current) setError("Could not load encrypted assistant history."); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [token, offlineUnlocked, userId]);
  useEffect(() => () => {
    request.current?.abort();
    if (spoken.current) {
      spoken.current = null;
      window.speechSynthesis.cancel();
    }
  }, []);
  useEffect(() => {
    if (list.current && follow.current) list.current.scrollTop = list.current.scrollHeight;
  }, [history, pending]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.trim() || !status?.provider || request.current || confirmClear || loading) return;
    const prompt = draft.trim();
    const controller = new AbortController();
    request.current = controller;
    follow.current = true;
    setPending({ prompt, answer: "" });
    setError("");
    try {
      const answer = await streamAssistant(prompt, recentAssistantTurns(history), status.provider, controller.signal, (text) => {
        if (!controller.signal.aborted) setPending({ prompt, answer: text });
      });
      if (controller.signal.aborted) return;
      const next = [...history, { prompt, answer }].slice(-historyLimit);
      setHistory(next);
      setDraft("");
      if (token && offlineUnlocked) {
        try { await saveAssistantHistory({ id: userId, token }, next); }
        catch { setError("Could not save encrypted assistant history."); }
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(aiErrorMessage(error));
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setPending(null);
      }
    }
  }

  function stop() {
    request.current?.abort();
    request.current = null;
    setPending(null);
  }

  function stopReading() {
    if (!spoken.current) return;
    spoken.current = null;
    window.speechSynthesis.cancel();
    setReading(false);
  }

  function readLatestAnswer() {
    if (spoken.current) { stopReading(); return; }
    const answer = history.at(-1)?.answer;
    if (!answer) return;
    const language = /[\u0D80-\u0DFF]/u.test(answer) ? "si" : /[\u0B80-\u0BFF]/u.test(answer) ? "ta" : "en";
    const voice = window.speechSynthesis?.getVoices().find((option) =>
      option.localService && option.lang.toLowerCase().split(/[-_]/)[0] === language);
    if (!voice) {
      setError("No on-device " + aiLanguages[language] + " voice is available in this browser.");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(answer);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    spoken.current = utterance;
    setError("");
    setReading(true);
    function settle() {
      if (spoken.current !== utterance) return;
      spoken.current = null;
      setReading(false);
    }
    utterance.onend = settle;
    utterance.onerror = () => {
      if (spoken.current === utterance) setError("The on-device voice could not read this answer.");
      settle();
    };
    window.speechSynthesis.speak(utterance);
  }

  async function clear() {
    stopReading();
    try {
      if (token && offlineUnlocked) await saveAssistantHistory({ id: userId, token }, []);
      setHistory([]);
      setError("");
    } catch { setError("This browser could not clear your assistant history."); }
    setConfirmClear(false);
  }

  return <Dialog title="AI Assistant" onClose={onClose}>
    <div className="dialog-fields">
      <ProviderStatus status={status} shared="Your prompt and recent assistant turns are" />
      <button type="button" className="btn-secondary justify-self-start" disabled={!!pending} onClick={onMedia}>Voice, files and stickers</button>
      {history.length > 0 && <div className="ai-history-actions">
        <p className="muted text-sm">{offlineUnlocked ? "History is encrypted on this device." : "History lasts until you close this dialog. Unlock offline storage to save it."}</p>
        {confirmClear ? <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={() => setConfirmClear(false)}>Cancel</button>
          <button type="button" className="btn-secondary danger-text" onClick={() => void clear()}>Clear history</button>
        </div> : <button type="button" className="btn-secondary" disabled={!!pending} onClick={() => setConfirmClear(true)}>Clear history</button>}
      </div>}
      {(history.length > 0 || pending) && <div className="ai-history" ref={list} tabIndex={0} role="region" aria-label="Assistant conversation history"
        onScroll={(event) => {
          const node = event.currentTarget;
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 64;
        }}>
        {(pending ? [...history, pending] : history).map((turn, index) => <div className="ai-turn" key={index}>
          <div className="ai-turn-user"><strong>You</strong><p dir="auto">{turn.prompt}</p></div>
          <div className="ai-turn-answer">
            <strong>Assistant</strong><p dir="auto">{turn.answer || "Thinking…"}</p>
            {index === history.length - 1 && <button type="button" className="btn-secondary" onClick={readLatestAnswer}>
              {reading ? "Stop reading" : "Read answer aloud"}
            </button>}
          </div>
        </div>)}
      </div>}
      {pending && <span role="status" className="sr-only">Generating an assistant response</span>}
      {error && <p className="danger-text text-sm" role="alert">{error}</p>}
      <form className="dialog-fields" onSubmit={send}>
        <label className="field-label">Ask the assistant
          <textarea className="form-input" value={draft} rows={3} maxLength={aiTextLimit} disabled={!!pending}
            onChange={(event) => setDraft(event.target.value)} />
        </label>
        <div className="dialog-actions">
          {pending ? <button type="button" className="btn-secondary" onClick={stop}>Stop response</button> :
            <button type="submit" className="btn-primary" disabled={!draft.trim() || !status?.provider || confirmClear}>Send to assistant</button>}
        </div>
      </form>
    </div>
  </Dialog>;
}
