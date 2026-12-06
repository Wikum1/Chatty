"use client";

import { useCallback, useEffect, useState } from "react";
import type { Socket } from "socket.io-client";
import { ArrowDownLeft, ArrowUpRight, Phone, Video } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import { EmptyState, ListSkeleton } from "@/components/common/Feedback";
import { useSocket } from "@/contexts/SocketContext";
import { apiFetch } from "@/lib/api";
import { callOutcomeText, type CallHistoryEntry } from "@/lib/calling";
import type { User } from "@/lib/types";

type Page = { entries: CallHistoryEntry[]; before: { at: string; id: string } | null; unread: number };

export function useMissedCalls(socket: Socket | null, userId?: number) {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    setUnread(0);
    if (!userId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let version = 0;
    function refresh() {
      clearTimeout(timer);
      const request = ++version;
      timer = setTimeout(() => {
        void apiFetch<{ unread: number }>("/calls/history?countOnly=1", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
        }).then((data) => {
          if (!controller.signal.aborted && request === version) setUnread(data.unread);
        }).catch(() => {});
      }, 150);
    }
    refresh();
    socket?.on("call:history-changed", refresh);
    socket?.on("connect", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      clearTimeout(timer);
      socket?.off("call:history-changed", refresh);
      socket?.off("connect", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [socket, userId]);
  return unread;
}

export function CallHistoryDialog({ user, onClose, onOpen }: { user: User; onClose: () => void; onOpen: (id: number) => void }) {
  const { socket } = useSocket();
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void apiFetch<Page>("/calls/history", {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
    }).then((data) => { if (!controller.signal.aborted) setPage(data); }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load call history.");
    });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    socket?.on("call:history-changed", refresh);
    socket?.on("connect", refresh);
    return () => {
      socket?.off("call:history-changed", refresh);
      socket?.off("connect", refresh);
    };
  }, [socket, refresh]);

  async function markRead() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch("/calls/history/missed", { method: "PATCH" });
      if (!socket?.connected) refresh();
    } catch { setError("Could not mark missed calls as read."); }
    finally { setBusy(false); }
  }

  async function more() {
    if (busy || !page?.before) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams(page.before);
      const result = await apiFetch<Page>("/calls/history?" + query.toString());
      setPage((previous) => previous && previous.before?.id === page.before?.id ?
        { ...result, entries: [...previous.entries, ...result.entries] } : previous);
    } catch { setError("Could not load more calls."); }
    finally { setBusy(false); }
  }

  return <Dialog title="Call history" onClose={onClose}>
    {page && page.unread > 0 && <button type="button" className="btn-secondary mb-3" onClick={() => void markRead()} disabled={busy}>
      Mark missed calls as read
    </button>}
    {!page && !error && <ListSkeleton rows={3} label="Loading call history" />}
    {page?.entries.length === 0 && <EmptyState title="No recent calls" icon={Phone} />}
    <div className="feature-list">
      {page?.entries.map((entry) => {
        const outgoing = user.id === entry.callerId;
        const peer = outgoing ? entry.callee : entry.caller;
        const newMissed = !outgoing && entry.outcome === "missed" && !entry.missedSeenAt;
        const Direction = outgoing ? ArrowUpRight : ArrowDownLeft;
        const Type = entry.mode === "video" ? Video : Phone;
        const duration = entry.connectedAt ? Math.max(0, Math.floor((Date.parse(entry.endedAt) - Date.parse(entry.connectedAt)) / 1000)) : null;
        return <button type="button" className="feature-entry notification-entry" key={entry.id}
          data-unread={newMissed} onClick={() => onOpen(entry.chatId)}>
          <Avatar name={peer.name} image={peer.avatarUrl} size="sm" />
          <span className="feature-summary">
            <strong>{peer.name}</strong>
            <span className="feature-inline"><Direction size={14} aria-label={outgoing ? "Outgoing" : "Incoming"} /><Type size={14} />
              {callOutcomeText[entry.outcome]}{duration != null && " · " + Math.floor(duration / 60) + ":" + String(duration % 60).padStart(2, "0")}</span>
            <time className="muted" dateTime={entry.endedAt}>{new Date(entry.endedAt).toLocaleString()}</time>
          </span>
          {newMissed && <span className="notification-dot" aria-label="Unread missed call" />}
        </button>;
      })}
    </div>
    {page?.before && <button type="button" className="btn-secondary feature-more" disabled={busy} onClick={() => void more()}>Load more</button>}
    {error && <div className="feature-error"><p role="alert" className="form-error">{error}</p>
      <button type="button" className="btn-secondary" disabled={busy} onClick={refresh}>Try again</button></div>}
  </Dialog>;
}
