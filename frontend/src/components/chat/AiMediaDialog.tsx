"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "@/components/common/Dialog";
import { apiFetch, getSessionId, uploadChatFile } from "@/lib/api";
import { aiAdvanced, aiErrorMessage, aiLanguages, aiProviderNames } from "@/lib/ai";
import { useAiStatus } from "./AiDialogs";
import { useVoiceDraft } from "./useVoiceDraft";

export type AiChatFile = { chatId: number; messageId: number; label: string; url: string; task: "image" | "document" };
type Pack = { id: number; name: string };
type Task = "voice" | "image" | "document" | "sticker";
const labels: Record<Task, string> = { voice: "Voice prompt", image: "Describe image", document: "Summarize document", sticker: "Generate sticker" };

export function AiMediaDialog({ file, onUseVoice, onClose }: {
  file?: AiChatFile; onUseVoice: (text: string) => void; onClose: () => void;
}) {
  const status = useAiStatus();
  const [task, setTask] = useState<Task>(file?.task ?? "voice");
  const [language, setLanguage] = useState<keyof typeof aiLanguages>("en");
  const [consent, setConsent] = useState(false);
  const [selected, setSelected] = useState<File | null>(null);
  const [prompt, setPrompt] = useState("");
  const [output, setOutput] = useState("");
  const [sticker, setSticker] = useState<{ dataUrl: string; fileName: string } | null>(null);
  const [packs, setPacks] = useState<Pack[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const voice = useVoiceDraft(task === "voice" ? 1 : undefined, setError);
  useEffect(() => () => operation.current?.abort(), []);
  const supported = task === "voice" ? status?.voice : task === "sticker" ? status?.stickers : status?.files;

  async function run(action: (signal: AbortSignal, token: string) => Promise<void>) {
    const token = getSessionId();
    if (operation.current || !token) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]), token); }
    catch (cause) { if (!controller.signal.aborted) setError(aiErrorMessage(cause)); }
    finally {
      if (operation.current === controller) {
        operation.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  function choose(next: Task) {
    setTask(next);
    setConsent(false);
    setOutput("");
    setSticker(null);
    setSelected(null);
    setError("");
    setNotice("");
    voice.discard();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const provider = status?.provider;
    if (!provider || !supported || !consent) return;
    setConsent(false);
    setOutput("");
    setSticker(null);
    void run(async (signal, token) => {
      const checkSession = () => {
        signal.throwIfAborted();
        if (token !== getSessionId()) throw Error("Your session changed.");
      };
      if (task === "sticker") {
        const result = await aiAdvanced<{ dataUrl: string; fileName: string }>("sticker", { language, prompt }, provider, signal);
        checkSession();
        if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(result.dataUrl)) throw Error("The generated image is unavailable.");
        setSticker(result);
        setPacks((await apiFetch<{ packs: Pack[] }>("/stickers", { signal })).packs);
        return;
      }
      if (task === "voice") {
        const input = voice.preview?.file;
        if (!input || input.size > 5 * 1024 * 1024) throw Error("Record up to 5 MiB of audio.");
        const { file } = await uploadChatFile(input, "voice", signal);
        checkSession();
        const result = await aiAdvanced<{ text: string }>("assistant-voice", { attachmentId: file.id, language }, provider, signal);
        checkSession();
        setOutput(result.text);
        return;
      }
      let source: { kind: "chat"; chatId: number; messageId: number } | { kind: "upload"; attachmentId: string };
      if (file) source = { kind: "chat", chatId: file.chatId, messageId: file.messageId };
      else {
        if (!selected || selected.size > 8 * 1024 * 1024) throw Error("Select a file up to 8 MiB.");
        const uploaded = await uploadChatFile(selected, task === "image" ? "media" : "document", signal);
        checkSession();
        source = { kind: "upload", attachmentId: uploaded.file.id };
      }
      const result = await aiAdvanced<{ text: string }>("files", { task, language, source }, provider, signal);
      checkSession();
      setOutput(result.text);
    });
  }

  function saveSticker(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sticker) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(async (signal, token) => {
      const blob = await fetch(sticker.dataUrl, { signal }).then((reply) => reply.blob());
      const { file } = await uploadChatFile(new File([blob], sticker.fileName, { type: blob.type }), "media", signal);
      if (getSessionId() !== token) throw Error("Your session changed.");
      await apiFetch("/stickers/" + Number(data.get("pack")), {
        method: "POST", body: JSON.stringify({ attachmentId: file.id, label: data.get("label") }), signal
      });
      setNotice("Sticker saved to your pack.");
      setSticker(null);
    });
  }

  const sourceReady = task === "voice" ? !!voice.preview : task === "sticker" ? prompt.trim().length >= 2 : !!file || !!selected;

  return <Dialog title={file ? labels[task] : "Assistant voice, files and stickers"} onClose={onClose}>
    {!file && <div className="feature-tabs" aria-label="Assistant tools">
      {(Object.keys(labels) as Task[]).map((next) => <button key={next} type="button" className="btn-secondary"
        aria-pressed={task === next} disabled={busy} onClick={() => choose(next)}>{labels[next]}</button>)}
    </div>}
    {!status && <p className="muted" role="status">Checking AI availability…</p>}
    {status && !supported && <p className="muted">{status.error || "This tool needs a compatible AI provider configured by the server operator."}</p>}
    {supported && <form className="dialog-fields" onSubmit={submit}>
      {task === "voice" && <div className="feature-entry">
        {voice.preview ? <>
          <audio controls src={voice.preview.url} aria-label="Review voice prompt" />
          <button type="button" className="btn-secondary justify-self-start" disabled={busy} onClick={() => { voice.discard(); setConsent(false); setOutput(""); }}>Discard recording</button>
        </> : <button type="button" className="btn-secondary justify-self-start" disabled={voice.starting || busy}
          onClick={() => voice.recording ? voice.stop() : void voice.start()}>
          {voice.recording ? "Stop and preview (" + voice.seconds + "s)" : voice.starting ? "Opening microphone…" : "Record voice prompt"}
        </button>}
        <p className="muted text-sm">Review the recording and turn its transcript into an editable assistant prompt.</p>
      </div>}
      {!file && (task === "image" || task === "document") && <label className="field-label">Choose {task === "image" ? "an image" : "a document"}
        <input key={task} type="file" className="form-input" disabled={busy} required
          accept={task === "image" ? "image/jpeg,image/png,image/webp" : "application/pdf,text/plain,.pdf,.txt"}
          onChange={(event) => { setSelected(event.target.files?.[0] ?? null); setConsent(false); setOutput(""); }} />
      </label>}
      {file && <div className="feature-entry">
        <strong>{file.label}</strong>
        {file.task === "image" ? <img className="message-media" alt={file.label} src={file.url} /> :
          <a href={file.url} target="_blank" rel="noopener noreferrer">Review the attachment</a>}
      </div>}
      {task === "sticker" && <label className="field-label">Sticker idea<textarea className="form-input" value={prompt}
        maxLength={500} minLength={2} required rows={3} disabled={busy}
        onChange={(event) => { setPrompt(event.target.value); setConsent(false); }} /></label>}
      <label className="field-label">{task === "voice" ? "Spoken language" : "Result language"}
        <select className="form-input" value={language} disabled={busy}
          onChange={(event) => { setLanguage(event.target.value as keyof typeof aiLanguages); setConsent(false); }}>
          {Object.entries(aiLanguages).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <label className="setting-check"><input type="checkbox" checked={consent} disabled={!sourceReady || busy}
        onChange={(event) => setConsent(event.target.checked)} />
        Share this {task === "voice" ? "recording" : task === "sticker" ? "prompt" : task === "image" ? "image" : "document"} with {status?.provider && aiProviderNames[status.provider]} for this request
      </label>
      <button type="submit" className="btn-primary" disabled={!sourceReady || !consent || busy || voice.recording}>
        {busy ? "Processing…" : task === "voice" ? "Transcribe prompt" : labels[task]}
      </button>
    </form>}
    {output && <div className="feature-entry mt-3">
      <p className="ai-text-preview" dir="auto">{output}</p>
      {task === "voice" && <button type="button" className="btn-primary justify-self-start"
        onClick={() => onUseVoice(output.slice(0, 4000))}>Use transcript in assistant</button>}
    </div>}
    {sticker && <div className="feature-entry mt-3">
      <img src={sticker.dataUrl} alt="Generated sticker preview" className="message-media sticker-image" />
      <a href={sticker.dataUrl} download={sticker.fileName}>Download sticker</a>
      {!!packs?.length && <form className="dialog-fields" onSubmit={saveSticker}>
        <label className="field-label">Your sticker pack<select name="pack" required className="form-input">
          {packs.map((pack) => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
        </select></label>
        <label className="field-label">Sticker description<input name="label" maxLength={80} required className="form-input" /></label>
        <button type="submit" className="btn-secondary justify-self-start" disabled={busy}>Save to sticker pack</button>
      </form>}
    </div>}
    {notice && <p className="muted" role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </Dialog>;
}
