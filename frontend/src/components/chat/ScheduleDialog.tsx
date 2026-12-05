"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, X } from "lucide-react";
import { Dialog } from "@/components/common/Dialog";
import { EmptyState, ListSkeleton } from "@/components/common/Feedback";
import { apiFetch } from "@/lib/api";
import { useSocket } from "@/contexts/SocketContext";
import { useToast } from "@/contexts/ToastContext";

type Item = {
  id: string;
  content: string;
  sendAt: string;
  state: "PENDING" | "FAILED";
  version: number;
};
type Page = { entries: Item[]; after?: string };

function localDate(value: Date) {
  const date = new Date(value.getTime() - value.getTimezoneOffset() * 60000);
  return date.toISOString().slice(0, 16);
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
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !content.trim()) return;
    setBusy(true);
    setError("");
    try {
      const body = { content, sendAt: new Date(sendAt).toISOString() };
      await apiFetch(editing ? path + "/" + editing.id : path, {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(editing ? { ...body, version: editing.version } : { ...body, id: operation.current })
      });
      if (!editing) onScheduled(content);
      notify(editing ? "Schedule updated" : "Message scheduled", "success");
      reset();
      if (!socket?.connected) await load();
    } catch (cause) {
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
          onChange={(event) => setContent(event.target.value)} required />
      </label>
      <label className="field-label">Send time in your local timezone
        <input className="form-input" type="datetime-local" value={sendAt} onChange={(event) => setSendAt(event.target.value)} required />
      </label>
      <div className="feature-actions">
        {editing && <button className="btn-secondary" type="button" onClick={reset} disabled={busy}><X size={16} />Cancel edit</button>}
        <button className="btn-primary" type="submit" disabled={busy || !content.trim()}>
          <CalendarClock size={17} />{editing ? "Save schedule" : "Schedule message"}
        </button>
      </div>
    </form>
    {error && <p className="form-error mt-2" role="alert">{error}</p>}
    {!items && !error && <ListSkeleton rows={2} label="Loading scheduled messages" />}
    {items && !items.entries.length && <EmptyState title="No messages queued" icon={CalendarClock} />}
    <div className="feature-list">
      {items?.entries.map((item) => <div className="feature-entry" key={item.id}>
        <p className="feature-wrap">{item.content}</p>
        <time className="muted" dateTime={item.sendAt}>{new Date(item.sendAt).toLocaleString()}</time>
        {item.state === "FAILED" && <p className="danger-text">Delivery failed. Edit or cancel this message.</p>}
        <div className="feature-actions">
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => {
            setEditing(item); setContent(item.content); setSendAt(localDate(new Date(item.sendAt))); setError("");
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
