"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/common/Dialog";
import { useSocket } from "@/contexts/SocketContext";
import { apiFetch, getSessionId } from "@/lib/api";
import { getChatDisplay } from "@/lib/chat";
import type { Chat, ChatFolder } from "@/lib/types";

export function useChatFolders(userId?: number) {
  const { socket } = useSocket();
  const [data, setData] = useState<{ userId: number; folders: ChatFolder[]; error: string }>();
  const request = useRef(0);
  const invalidate = useCallback(() => { request.current++; }, []);
  const reload = useCallback(async () => {
    const token = getSessionId();
    if (!userId || !token) return;
    const attempt = ++request.current;
    try {
      const { folders } = await apiFetch<{ folders: ChatFolder[] }>("/folders", { signal: AbortSignal.timeout(10000) });
      if (attempt === request.current && getSessionId() === token) setData({ userId, folders, error: "" });
    } catch (cause) {
      if (attempt !== request.current || getSessionId() !== token) return;
      const error = cause instanceof Error ? cause.message : "Could not load folders.";
      setData((prior) => ({ userId, folders: prior?.userId === userId ? prior.folders : [], error }));
    }
  }, [userId]);
  useEffect(() => {
    const update = () => { void reload(); };
    update();
    socket?.on("folders:changed", update);
    socket?.on("connect", update);
    return () => {
      socket?.off("folders:changed", update);
      socket?.off("connect", update);
      invalidate();
    };
  }, [socket, reload, invalidate]);
  const current = data?.userId === userId ? data : undefined;
  return { folders: current?.folders ?? [], loading: !current, error: current?.error ?? "", reload };
}

export function ChatFoldersDialog({ directory, chats, userId, onSelect, onClose }: {
  directory: ReturnType<typeof useChatFolders>; chats: Chat[]; userId: number;
  onSelect: (folderId: number) => void; onClose: () => void;
}) {
  const [selectedId, select] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  const selected = directory.folders.find(({ id }) => id === selectedId);

  async function change(path: string, method: string, body?: object, after?: () => void) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch("/folders" + path, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      after?.();
      await directory.reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update this folder."); }
    finally { setBusy(false); }
  }

  const matching = chats.map((chat) => ({ id: chat.id, title: getChatDisplay(chat, userId).title }))
    .filter(({ title }) => title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  return <Dialog title={selected ? "Manage " + selected.name : "Chat folders"} onClose={onClose}>
    {selected ? <div className="dialog-fields">
      <button type="button" className="btn-secondary justify-self-start" onClick={() => { select(null); setQuery(""); setRemove(false); setError(""); }}>All folders</button>
      <form className="feature-inline" key={selected.name} onSubmit={(event) => {
        event.preventDefault();
        void change("/" + selected.id, "PATCH", { name: new FormData(event.currentTarget).get("name") });
      }}>
        <input name="name" aria-label="Folder name" className="form-input" required maxLength={36} defaultValue={selected.name} />
        <button type="submit" className="btn-secondary" disabled={busy}>Rename</button>
      </form>
      <label className="field-label">Choose chats<input type="search" className="form-input" value={query} maxLength={100}
        onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="feature-list">
        {matching.slice(0, 50).map(({ id, title }) => <label className="setting-check" key={id}>
          <input type="checkbox" checked={selected.chatIds.includes(id)} disabled={busy}
            onChange={(event) => void change("/" + selected.id + "/chats/" + id, "PUT", { included: event.target.checked })} />{title}
        </label>)}
        {!matching.length && <p className="muted">No matching conversations.</p>}
        {matching.length > 50 && <p className="muted text-sm">Narrow your search to find more chats.</p>}
      </div>
      {remove ? <div className="dialog-actions">
        <button type="button" className="btn-secondary" onClick={() => setRemove(false)}>Cancel</button>
        <button type="button" className="btn-secondary danger-text" disabled={busy}
          onClick={() => void change("/" + selected.id, "DELETE", undefined, () => { select(null); setRemove(false); })}>Confirm delete folder</button>
      </div> : <button type="button" className="btn-secondary danger-text justify-self-start" onClick={() => setRemove(true)}>Delete folder</button>}
    </div> : <>
      <form className="dialog-fields" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void change("", "POST", { name: new FormData(form).get("name") }, () => form.reset());
      }}>
        <label className="field-label">New folder name<input name="name" className="form-input" required maxLength={36} /></label>
        <button type="submit" className="btn-primary" disabled={busy}>Create folder</button>
      </form>
      <div className="feature-list mt-3">
        {directory.folders.map((folder) => <section className="feature-entry" key={folder.id}>
          <strong>{folder.name}</strong>
          <div className="feature-actions">
            <button type="button" className="btn-primary" aria-label={"Open folder " + folder.name}
              onClick={() => onSelect(folder.id)}>Open folder</button>
            <button type="button" className="btn-secondary" aria-label={"Manage folder " + folder.name}
              onClick={() => { select(folder.id); setError(""); }}>Manage</button>
          </div>
        </section>)}
        {directory.loading && <p className="muted" role="status">Loading folders…</p>}
      </div>
    </>}
    {(error || directory.error) && <p className="form-error mt-2" role="alert">{error || directory.error}</p>}
  </Dialog>;
}
