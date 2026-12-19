import { useCallback, useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import { ApiRequestError, apiFetch, getSessionId } from "@/lib/api";
import { forgetOfflineMedia, refreshCachedMessage, rememberHistory, restoreHistory } from "@/lib/offline-store";
import type { Message } from "@/lib/types";

type Cursor = { version: number; id: number };
type Page = { messages: Message[]; beforeId: number | null; syncCursor: Cursor };
type Sync = { messages: Message[]; more: boolean; syncCursor: Cursor };
type History = {
  chatId: number;
  userId: number;
  token: string;
  controller: AbortController;
  items: Map<number, Message>;
  cursor?: Cursor;
  before?: number | null;
  loading: boolean;
  loadingOlder: boolean;
  again: boolean;
  floor: number;
  cached: boolean;
  error?: string;
};
type Report = { delivered: Set<number>; seen: Set<number> };

const emptyMessages: Message[] = [];

export function useChatTimeline({
  chatId, socket, userId, token, offlineHistory, onError, onChatsChanged, onAccessLost
}: {
  chatId: number | undefined;
  socket: Socket | null;
  userId: number | undefined;
  token: string | null;
  offlineHistory: boolean;
  onError: (text: string) => void;
  onChatsChanged: () => void;
  onAccessLost: (chatId: number) => void;
}) {
  const current = useRef<History | null>(null);
  const reporter = useRef<((chatId: number, ids: number[], seen: boolean) => void) | null>(null);
  const [view, setView] = useState<{
    chatId: number; userId: number; messages: Message[]; hasOlder: boolean;
    loadingOlder: boolean; ready: boolean; error: string; cached: boolean;
  } | null>(null);
  const retry = useRef<(() => void) | null>(null);
  const settings = useRef(offlineHistory);
  settings.current = offlineHistory;
  const retryHistory = useCallback(() => retry.current?.(), []);

  const refreshView = useCallback((history: History) => {
    if (current.current !== history || history.controller.signal.aborted) return;
    const messages = [...history.items.values()].filter((message) => message.id >= history.floor).sort((a, b) => a.id - b.id);
    setView({
      chatId: history.chatId,
      userId: history.userId,
      messages,
      hasOlder: typeof history.before === "number",
      loadingOlder: history.loadingOlder,
      ready: !!history.cursor || history.cached,
      error: history.error ?? "",
      cached: history.cached
    });
    if (settings.current && history.cursor && !history.cached) {
      void rememberHistory({ id: history.userId, token: history.token }, history.chatId, messages, history.controller.signal).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (offlineHistory && current.current?.cursor) refreshView(current.current);
  }, [offlineHistory, refreshView]);

  const merge = useCallback((history: History, messages: Message[]) => {
    if (current.current !== history || history.controller.signal.aborted || getSessionId() !== history.token) return;
    let changed = false;
    for (const message of messages) {
      if (message.chatId !== history.chatId) continue;
      const existing = history.items.get(message.id);
      if (!existing || (message.syncVersion ?? 0) > (existing.syncVersion ?? 0)) {
        history.items.set(message.id, message);
        changed = true;
      }
    }
    if (changed) refreshView(history);
  }, [refreshView]);

  const applyMessages = useCallback((messages: Message[]) => {
    const history = current.current;
    if (history) merge(history, messages);
  }, [merge]);

  const noteDelivered = useCallback((messages: Message[]) => {
    if (!userId || !token || getSessionId() !== token) return;
    const batches = new Map<number, number[]>();
    for (const message of messages) {
      if (message.deletedForEveryone || message.senderId === userId ||
        message.receipts?.some((receipt) => receipt.userId === userId && receipt.deliveredAt)) continue;
      const ids = batches.get(message.chatId) ?? [];
      ids.push(message.id);
      batches.set(message.chatId, ids);
    }
    for (const [id, ids] of batches) reporter.current?.(id, ids, false);
  }, [userId, token]);

  useEffect(() => {
    if (!userId || !token) return;
    const controller = new AbortController();
    const reports = new Map<number, Report>();
    const active = () => !controller.signal.aborted && getSessionId() === token;
    let timer: ReturnType<typeof setTimeout>;
    let running = false;

    function schedule(delay = 250) {
      clearTimeout(timer);
      if (active() && navigator.onLine) timer = setTimeout(() => { void flush(); }, delay);
    }

    async function flush() {
      if (running || !active() || !navigator.onLine) return;
      running = true;
      let nextDelay = 250;
      try {
        for (const [id, report] of reports) {
          if (!active()) break;
          const seen = report.seen.size > 0;
          const backlog = seen ? report.seen : report.delivered;
          if (!backlog.size) {
            reports.delete(id);
            continue;
          }
          const ids = [...backlog].slice(0, 100);
          try {
            await apiFetch(`/messages/${id}/${seen ? "seen" : "delivered"}`, {
              method: "POST",
              body: JSON.stringify({ messageIds: ids }),
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
            });
            if (seen && active()) onChatsChanged();
          } catch (error) {
            if (!(error instanceof ApiRequestError) || error.status >= 500 || error.status === 429) {
              nextDelay = Math.max(3000, (error instanceof ApiRequestError ? error.retryAfter ?? 0 : 0) * 1000);
              break;
            }
          }
          ids.forEach((messageId) => backlog.delete(messageId));
          if (!report.seen.size && !report.delivered.size) reports.delete(id);
        }
      } finally {
        running = false;
        if (reports.size) schedule(nextDelay);
      }
    }

    reporter.current = (id, ids, seen) => {
      if (!active()) return;
      const report = reports.get(id) ?? { seen: new Set(), delivered: new Set() };
      for (const messageId of ids) {
        if (seen) {
          report.seen.add(messageId);
          report.delivered.delete(messageId);
        } else if (!report.seen.has(messageId)) report.delivered.add(messageId);
      }
      reports.set(id, report);
      if (!running) schedule();
    };
    const resume = () => schedule(0);
    window.addEventListener("online", resume);
    return () => {
      controller.abort();
      clearTimeout(timer);
      reporter.current = null;
      window.removeEventListener("online", resume);
    };
  }, [userId, token, onChatsChanged]);

  const getLatestMessage = useCallback((original: Message) => {
    const history = current.current;
    const newer = history?.chatId === original.chatId ? history.items.get(original.id) : undefined;
    return newer && (newer.syncVersion ?? 0) > (original.syncVersion ?? 0) ? newer : original;
  }, []);

  const reportVisible = useCallback((messages: Message[]) => {
    const history = current.current;
    if (!history || !userId || getSessionId() !== history.token ||
      document.visibilityState !== "visible" || !document.hasFocus()) return;
    const unseen = messages.map(getLatestMessage).filter((message) => {
      return message.chatId === history.chatId && !message.deletedForEveryone && message.senderId !== userId &&
        !message.receipts?.some((receipt) => receipt.userId === userId && receipt.seenAt);
    }).map((message) => message.id);
    if (unseen.length) reporter.current?.(history.chatId, unseen, true);
  }, [userId, getLatestMessage]);

  useEffect(() => {
    if (!socket) return;
    function cacheChanged(message: Message) {
      if (!settings.current || !token || !userId || getSessionId() !== token) return;
      if (current.current?.chatId !== message.chatId) {
        void refreshCachedMessage({ id: userId, token }, message).catch(() => {});
      } else if (message.deletedForEveryone || message.expiresAt) {
        void forgetOfflineMedia(userId, message.id).catch(() => {});
      }
    }
    function received(message: Message) {
      applyMessages([message]);
      noteDelivered([message]);
      cacheChanged(message);
    }
    function changed(message: Message) {
      applyMessages([message]);
      cacheChanged(message);
    }
    function receipts(payload: { chatId: number; userId: number; messages: Message[] }) {
      applyMessages(payload.messages);
      if (payload.userId === userId) onChatsChanged();
    }
    socket.on("receive_message", received);
    socket.on("message_edited", changed);
    socket.on("message_deleted", changed);
    socket.on("message_reacted", changed);
    socket.on("message_receipts", receipts);
    return () => {
      socket.off("receive_message", received);
      socket.off("message_edited", changed);
      socket.off("message_deleted", changed);
      socket.off("message_reacted", changed);
      socket.off("message_receipts", receipts);
    };
  }, [socket, userId, token, applyMessages, noteDelivered, onChatsChanged]);

  const loadOlder = useCallback(async () => {
    const history = current.current;
    if (!history || !history.before || history.loadingOlder || getSessionId() !== history.token) return;
    history.loadingOlder = true;
    refreshView(history);
    try {
      const page = await apiFetch<Page>(`/messages/${history.chatId}?before=${history.before}`,
        { signal: AbortSignal.any([history.controller.signal, AbortSignal.timeout(12000)]) });
      if (current.current !== history) return;
      history.before = page.beforeId;
      history.floor = page.messages.at(0)?.id ?? history.floor;
      merge(history, page.messages);
      noteDelivered(page.messages);
    } catch (error) {
      if (current.current !== history) return;
      if (error instanceof ApiRequestError && error.status === 404) onAccessLost(history.chatId);
      else onError(error instanceof Error ? error.message : "Could not load older messages");
    } finally {
      history.loadingOlder = false;
      refreshView(history);
    }
  }, [merge, noteDelivered, onAccessLost, onError, refreshView]);

  useEffect(() => {
    if (!chatId || !token || !userId) return;
    const history: History = {
      chatId, userId, token, items: new Map(), controller: new AbortController(),
      floor: 0, loading: false, loadingOlder: false, again: false, cached: false
    };
    current.current = history;
    refreshView(history);
    const active = () => current.current === history && !history.controller.signal.aborted && getSessionId() === token;
    let denied = false;

    async function restore() {
      if (!settings.current || !active() || !userId || !token || !chatId) return false;
      const snapshot = await restoreHistory({ id: userId, token }, chatId).catch(() => undefined);
      if (!active() || !snapshot || history.cursor || denied) return false;
      history.cached = true;
      history.error = undefined;
      merge(history, snapshot.messages);
      refreshView(history);
      return true;
    }

    async function refresh() {
      if (!active()) return;
      if (!navigator.onLine) {
        if (!history.cursor && !history.cached && !(await restore()) && active()) {
          history.error = "No history for this conversation is available offline yet.";
          refreshView(history);
        }
        return;
      }
      if (history.loading) {
        history.again = true;
        return;
      }
      history.loading = true;
      if (history.error) {
        history.error = undefined;
        refreshView(history);
      }
      try {
        const signal = () => AbortSignal.any([history.controller.signal, AbortSignal.timeout(12000)]);
        if (!history.cursor) {
          const page = await apiFetch<Page>(`/messages/${history.chatId}`, { signal: signal() });
          if (!active()) return;
          if (history.cached) {
            history.items.clear();
            history.cached = false;
            history.again = true;
          }
          history.cursor = page.syncCursor;
          history.before = page.beforeId;
          history.floor = page.messages[0]?.id ?? 0;
          merge(history, page.messages);
          refreshView(history);
          noteDelivered(page.messages);
          return;
        }
        let cursor: Cursor = history.cursor;
        let more: boolean;
        do {
          const page: Sync = await apiFetch<Sync>(
            `/messages/${history.chatId}/sync?version=${cursor.version}&afterId=${cursor.id}`, { signal: signal() });
          if (!active()) return;
          cursor = history.cursor = page.syncCursor;
          merge(history, page.messages);
          noteDelivered(page.messages);
          more = page.more;
        } while (more && active());
      } catch (error) {
        if (!active()) return;
        if (error instanceof ApiRequestError && [403, 404].includes(error.status)) {
          denied = true;
          history.controller.abort();
          onAccessLost(history.chatId);
        }
        else if (error instanceof ApiRequestError && error.code === "SYNC_CURSOR_EXPIRED") {
          history.items.clear();
          history.cursor = undefined;
          history.before = undefined;
          history.again = true;
        } else if (!history.cursor && !history.cached && !(await restore()) && active()) {
          history.error = error instanceof Error ? error.message : "Could not load messages";
          refreshView(history);
        }
      } finally {
        history.loading = false;
        if (history.again && active()) {
          history.again = false;
          void refresh();
        }
      }
    }

    function reconnect() {
      if (socket?.connected) socket.emit("join_chat", history.chatId);
      void refresh();
    }
    function becomeVisible() {
      if (document.visibilityState === "visible") void refresh();
    }
    retry.current = () => void refresh();
    socket?.on("connect", reconnect);
    window.addEventListener("online", reconnect);
    document.addEventListener("visibilitychange", becomeVisible);
    const timer = setInterval(becomeVisible, 30000);
    reconnect();
    return () => {
      history.controller.abort();
      retry.current = null;
      if (current.current === history) current.current = null;
      socket?.off("connect", reconnect);
      if (socket?.connected) socket.emit("leave_chat", history.chatId);
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", becomeVisible);
      clearInterval(timer);
    };
  }, [chatId, socket, userId, token, merge, noteDelivered, onAccessLost, onError, refreshView]);

  const selected = view?.chatId === chatId && view?.userId === userId ? view : null;
  return { messages: selected?.messages ?? emptyMessages, hasOlder: Boolean(selected?.hasOlder),
    loadingOlder: Boolean(selected?.loadingOlder), loadingHistory: !!chatId && !selected?.ready && !selected?.error,
    historyError: selected?.error ?? "", usingSavedHistory: !!selected?.cached, retryHistory, applyMessages, loadOlder, reportVisible, getLatestMessage };
}
