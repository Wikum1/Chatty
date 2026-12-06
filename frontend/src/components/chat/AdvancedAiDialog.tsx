"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "@/components/common/Dialog";
import { aiAdvanced, aiErrorMessage, aiLanguages, type AiSummary, type AiTextMessage } from "@/lib/ai";
import { ProviderStatus, useAiStatus } from "./AiDialogs";

type Props = { chatId: number; onClose: () => void } & (
  | { kind: "summary" | "search"; messages: AiTextMessage[]; initialQuery?: string; stale: boolean; onJump?: (id: number) => void }
  | { kind: "transcribe"; messageId: number; label: string; audioUrl: string }
);
type Result = AiSummary | { ids: number[] } | { text: string };

export function AdvancedAiDialog(props: Props) {
  const { chatId, kind, onClose } = props;
  const provider = useAiStatus();
  const [query, setQuery] = useState(props.kind !== "transcribe" ? props.initialQuery ?? "" : "");
  const [language, setLanguage] = useState<keyof typeof aiLanguages>("en");
  const [state, setState] = useState<{ busy?: boolean; result?: Result; error?: string }>({});
  const [expired, setExpired] = useState(false);
  const request = useRef<AbortController | null>(null);
  const source = props.kind === "transcribe" ? null : props.messages;
  const stale = expired || (props.kind !== "transcribe" && props.stale);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!source?.length) return;
    const deadline = Math.min(...source.map((message) => message.expiresAt ? Date.parse(message.expiresAt) : Infinity));
    if (deadline === Infinity) return;
    let timer: ReturnType<typeof setTimeout>;
    function expire() {
      const remaining = deadline - Date.now();
      if (remaining > 0) timer = setTimeout(expire, Math.min(remaining, 2147483647));
      else { request.current?.abort(); setExpired(true); }
    }
    expire();
    return () => clearTimeout(timer);
  }, [source]);
  useEffect(() => {
    if (stale) request.current?.abort();
  }, [stale]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale || !provider?.provider || request.current || (kind === "search" && !query.trim())) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ busy: true });
    try {
      const name = provider.provider;
      const signal = controller.signal;
      let result: Result;
      if (props.kind === "transcribe") {
        result = await aiAdvanced<{ text: string }>("transcribe", { chatId, messageId: props.messageId, language }, name, signal);
      } else {
        const input = { chatId, messages: props.messages.map(({ id, content }) => ({ messageId: id, expectedText: content })) };
        result = kind === "summary" ? await aiAdvanced<AiSummary>("summary", input, name, signal)
          : await aiAdvanced<{ ids: number[] }>("semantic-search", { ...input, query }, name, signal);
      }
      if (!signal.aborted) setState({ result });
    } catch (error) {
      if (!controller.signal.aborted) setState({ error: aiErrorMessage(error) });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  const title = { summary: "Summarize messages", search: "Search by meaning", transcribe: "Voice-to-text" }[kind];
  const { result, error, busy } = state;
  return <Dialog title={title} onClose={onClose}>
    <form className="dialog-fields" onSubmit={submit}>
      <ProviderStatus status={provider} shared={kind === "transcribe" ? "This recording is" : kind === "search"
        ? "Your query and the messages listed below are" : "The messages listed below are"} />
      {stale ? <p role="status" className="muted text-sm">The selection changed or expired. Reopen this tool to review the current messages.</p> : <>
        {kind === "search" && <label className="field-label">Describe what you’re looking for
          <input className="form-input" value={query} disabled={busy} maxLength={200}
            onChange={(event) => { setQuery(event.target.value); setState({}); }} required />
        </label>}
        {props.kind === "transcribe" ? <>
          <span className="field-label">{props.label}</span>
          <audio controls preload="none" src={props.audioUrl} aria-label="Original recording" className="ai-voice-preview" />
          <label className="field-label">Spoken language
            <select className="form-input" disabled={busy} value={language} onChange={(event) => {
              setLanguage(event.target.value as keyof typeof aiLanguages); setState({});
            }}>
              {Object.entries(aiLanguages).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
            </select>
          </label>
        </> : <div className="field-label">{props.messages.length} {props.messages.length === 1 ? "message" : "messages"} to share
          <ol className="ai-text-preview ai-source-list" tabIndex={0}>
            {props.messages.map((message) => <li key={message.id} dir="auto">{message.content}</li>)}
          </ol>
        </div>}
        {error && <p className="danger-text text-sm" role="alert">{error}</p>}
        <button type="submit" className="btn-primary" disabled={!!busy || !provider?.provider ||
          (kind !== "transcribe" && !source?.length) || (kind === "search" && !query.trim())}>
          {busy ? "Processing…" : { summary: "Generate summary", search: "Search selected messages", transcribe: "Transcribe recording" }[kind]}
        </button>
        {busy && <span className="sr-only" role="status">Processing your request</span>}
        {result && "summary" in result && <section className="dialog-fields" aria-label="Summary results">
          <div className="field-label">Summary<p className="ai-text-preview" dir="auto">{result.summary}</p></div>
          {([ ["Key points", result.keyPoints], ["Action items", result.actionItems] ] as const).map(([label, items]) =>
            <div className="field-label" key={label}>{label}
              {items.length ? <ul className="ai-text-preview ai-result-list">{items.map((item, index) => <li key={index} dir="auto">{item}</li>)}</ul>
                : <p className="muted text-sm">None identified.</p>}
            </div>)}
        </section>}
        {result && "ids" in result && props.kind === "search" && <section className="dialog-fields" aria-label="Meaning-based results">
          {result.ids.length === 0 && <p className="muted text-sm" role="status">No relevant matches in these messages.</p>}
          {result.ids.map((id) => {
            const message = props.messages.find((item) => item.id === id);
            return message && <button key={id} type="button" className="btn-secondary ai-reply-option" dir="auto"
              title="Jump to message" onClick={() => props.onJump?.(id)}>{message.content}</button>;
          })}
        </section>}
        {result && "text" in result && <div className="field-label" role="region" aria-label="Transcript">Transcript
          <p className="ai-text-preview" dir="auto" lang={language}>{result.text}</p>
        </div>}
      </>}
    </form>
  </Dialog>;
}
