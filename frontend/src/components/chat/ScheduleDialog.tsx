"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, X } from "lucide-react";
import { Dialog } from "@/components/common/Dialog";
import { EmptyState, ListSkeleton } from "@/components/common/Feedback";
import { ApiRequestError, apiFetch, getSessionId, uploadedMessageInfo, uploadChatFile, type UploadedFile } from "@/lib/api";
import { useSocket } from "@/contexts/SocketContext";
import { useToast } from "@/contexts/ToastContext";

type Item = {
  id: string;
  content: string;
  sendAt: string;
  state: "PENDING" | "FAILED";
  version: number;
  type?: "TEXT" | "IMAGE" | "AUDIO" | "FILE";
  attachmentId?: string | null;
  attachment?: Pick<UploadedFile, "fileName" | "mimeType" | "size"> | null;
};
type Page = { entries: Item[]; after?: string };

function localDate(value: Date) {
  const date = new Date(value.getTime() - value.getTimezoneOffset() * 60000);
  return date.toISOString().slice(0, 16);
}

function scheduleLabel(item: Item) {
  if (item.type === "FILE" && item.attachment) {
    try {
      const card = JSON.parse(item.content);
      if (typeof card.title === "string") return card.title;
    } catch {}
    return item.attachment.fileName;
  }
  return item.content;
}

export function ScheduleDialog({ chatId, draft, onScheduled, onClose }: {
  chatId: number;
  draft: string;
  onScheduled: (content: string) => void;
  onClose: () => void;
}) {
  const path = "/chats/" + chatId + "/scheduled";
  const { socket } = useSocket();
  const notify = useToast();
  const [items, setItems] = useState<Page | null>(null);
  const [editing, setEditing] = useState<Item | null>(null);
  const [cancelling, setCancelling] = useState<Item | null>(null);
  const [content, setContent] = useState(draft);
  const [sendAt, setSendAt] = useState(() => localDate(new Date(Date.now() + 15 * 60000)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<File | null>(null);
  const [removeAttachment, setRemoveAttachment] = useState(false);
  const [optimize, setOptimize] = useState(false);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const upload = useRef<{ source: File; optimize: boolean; uploaded: UploadedFile } | null>(null);
  const operation = useRef(crypto.randomUUID());

  const load = useCallback(async (after?: string, signal?: AbortSignal) => {
    try {
      const page = await apiFetch<Page>(path + (after ? "?after=" + encodeURIComponent(after) : ""),
        { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000) });
      if (!signal?.aborted) setItems((previous) => after && previous ? {
        entries: [...previous.entries, ...page.entries], after: page.after
      } : page);
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "Could not load scheduled messages.");
    }
  }, [path]);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => void load(undefined, controller.signal);
    refresh();
    const changed = (event: { chatId: number }) => {
      if (event.chatId === chatId) refresh();
    };
    socket?.on("scheduled_changed", changed);
    socket?.on("connect", refresh);
    return () => {
      controller.abort();
      socket?.off("scheduled_changed", changed);
      socket?.off("connect", refresh);
    };
  }, [chatId, load, socket]);

  function reset() {
    setEditing(null);
    setContent("");
    setSendAt(localDate(new Date(Date.now() + 15 * 60000)));
    operation.current = crypto.randomUUID();
    clearAttachmentChoice();
  }

  function clearAttachmentChoice() {
    setPicked(null);
    setRemoveAttachment(false);
    setOptimize(false);
    upload.current = null;
    if (attachmentInput.current) attachmentInput.current.value = "";
  }

  const existingMedia = !removeAttachment && editing?.attachment && editing.attachmentId ? {
    ...editing.attachment, id: editing.attachmentId, kind: "media" as const
  } : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (!content.trim() && !picked && !existingMedia)) return;
    setBusy(true);
    setError("");
    try {
      let media: UploadedFile | null = existingMedia;
      if (picked) {
        if (upload.current?.source !== picked || upload.current.optimize !== optimize) {
          const token = getSessionId();
          const selected = optimize ? await import("@/lib/media-compression").then(({ optimizeChatMedia }) => optimizeChatMedia(picked)).catch(() => picked) : picked;
          if (!token || getSessionId() !== token) throw Error("Your session changed.");
          const kind = selected.type.startsWith("audio/") ? "audio" : /^(image|video)\//.test(selected.type) ? "media" : "document";
          const { file } = await uploadChatFile(selected, kind, AbortSignal.timeout(90000));
          if (getSessionId() !== token) throw Error("Your session changed.");
          upload.current = { source: picked, optimize, uploaded: file };
        }
        media = upload.current.uploaded;
      }
      const message = media ? uploadedMessageInfo(media, content) : { content, type: "TEXT", attachmentId: null };
      const body = { ...message, sendAt: new Date(sendAt).toISOString() };
      await apiFetch(editing ? path + "/" + editing.id : path, {
        method: editing ? "PATCH" : "POST",
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify(editing ? { ...body, version: editing.version } : { ...body, id: operation.current })
      });
      if (!editing) onScheduled(content);
      notify(editing ? "Schedule updated" : "Message scheduled", "success");
      reset();
      if (!socket?.connected) await load();
    } catch (cause) {
      if (cause instanceof ApiRequestError && cause.code === "INVALID_ATTACHMENT") upload.current = null;
      setError(cause instanceof Error ? cause.message : "Could not schedule the message.");
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (busy || !cancelling) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch(path + "/" + cancelling.id, { method: "DELETE", body: JSON.stringify({ version: cancelling.version }) });
      if (editing?.id === cancelling.id) reset();
      setCancelling(null);
      if (!socket?.connected) await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not cancel this message.");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Scheduled messages" onClose={() => { if (!busy) onClose(); }}>
    <form className="dialog-fields" onSubmit={submit}>
      <label className="field-label">{editing ? "Edit scheduled message" : "Message to schedule"}
        <textarea className="form-input" value={content} rows={3} maxLength={60000}
          onChange={(event) => setContent(event.target.value)} required={!picked && !existingMedia} />
      </label>
      <label className="field-label">Attachment<input type="file" className="form-input" ref={attachmentInput} disabled={busy}
        accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt"
        onChange={(event) => setPicked(event.target.files?.[0] ?? null)} /></label>
      {existingMedia && !picked && <div className="feature-actions">
        <span className="muted">{existingMedia.fileName}</span>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setRemoveAttachment(true)}>Remove attachment</button>
      </div>}
      {picked && /^(image|video)\//.test(picked.type) && <label className="setting-check">
        <input type="checkbox" checked={optimize} disabled={busy} onChange={(event) => setOptimize(event.target.checked)} /> Optimize the attachment
      </label>}
      <label className="field-label">Send time in your local timezone
        <input className="form-input" type="datetime-local" value={sendAt} onChange={(event) => setSendAt(event.target.value)} required />
      </label>
      <div className="feature-actions">
        {editing && <button className="btn-secondary" type="button" onClick={reset} disabled={busy}><X size={16} />Cancel edit</button>}
        <button className="btn-primary" type="submit" disabled={busy || (!content.trim() && !picked && !existingMedia)}>
          <CalendarClock size={17} />{editing ? "Save schedule" : "Schedule message"}
        </button>
      </div>
    </form>
    {error && <p className="form-error mt-2" role="alert">{error}</p>}
    {!items && !error && <ListSkeleton rows={2} label="Loading scheduled messages" />}
    {items && !items.entries.length && <EmptyState title="No messages queued" icon={CalendarClock} />}
    <div className="feature-list">
      {items?.entries.map((item) => <div className="feature-entry" key={item.id}>
        <p className="feature-wrap">{scheduleLabel(item)}</p>
        {item.attachment && <p className="muted text-sm">{item.attachment.fileName}</p>}
        <time className="muted" dateTime={item.sendAt}>{new Date(item.sendAt).toLocaleString()}</time>
        {item.state === "FAILED" && <p className="danger-text">Delivery failed. Edit or cancel this message.</p>}
        <div className="feature-actions">
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => {
            clearAttachmentChoice();
            setEditing(item); setContent(scheduleLabel(item)); setSendAt(localDate(new Date(item.sendAt))); setError("");
          }}>Edit schedule</button>
          <button type="button" className="btn-secondary danger-text" disabled={busy} onClick={() => setCancelling(item)}>Cancel message</button>
        </div>
      </div>)}
    </div>
    {cancelling && <div className="member-confirm">
      <p>Cancel this scheduled message?</p>
      <div className="dialog-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setCancelling(null)}>Keep message</button>
        <button type="button" className="btn-secondary danger-text" disabled={busy} onClick={() => void cancel()}>Confirm cancellation</button>
      </div>
    </div>}
    {items?.after && <button type="button" className="btn-secondary feature-more" disabled={busy} onClick={() => {
      setBusy(true);
      void load(items.after).finally(() => setBusy(false));
    }}>Load more</button>}
  </Dialog>;
}
