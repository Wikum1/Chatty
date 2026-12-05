"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useToast } from "@/contexts/ToastContext";
import { useSocket } from "@/contexts/SocketContext";
import type { Chat, Message } from "@/lib/types";
import { excerpt } from "./AdvancedDialogs";

export type MessageIntent = "copy" | "forward" | "star" | "pin" | "select";
const selectionLimit = 24;

export function useMessageTools(chat: Chat | null, visible: Message[], apply: (messages: Message[]) => void) {
  const notify = useToast();
  const { socket } = useSocket();
  const [starred, setStarred] = useState<Set<number>>(new Set());
  const [selection, setSelection] = useState<{ chatId: number; ids: number[] } | null>(null);
  const [modal, setModal] = useState<{ chatId: number; kind: "forward" | "delete"; messages: Message[] } | null>(null);
  const clear = useCallback(() => {
    setSelection(null);
    setModal(null);
  }, []);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const chatId = chat?.id;
  const ids = visible.filter((message) => !message.deletedForEveryone).map((message) => message.id).join(",");
  const route = "/messages/" + chatId;
  const activeSelection = selection?.chatId === chatId ? selection : null;
  const activeModal = modal?.chatId === chatId ? modal : null;
  const selected = activeSelection ? visible.filter((message) =>
    !message.deletedForEveryone && activeSelection.ids.includes(message.id)
  ) : [];

  useEffect(() => {
    function update(event: { chatId: number }) {
      if (event.chatId === chatId) setRevision((number) => number + 1);
    }
    const refresh = () => setRevision((number) => number + 1);
    socket?.on("stars_changed", update);
    socket?.on("connect", refresh);
    return () => {
      socket?.off("stars_changed", update);
      socket?.off("connect", refresh);
    };
  }, [chatId, socket]);

  useEffect(() => {
    if (!chatId || !ids) {
      setStarred(new Set());
      return;
    }
    const controller = new AbortController();
    const messageIds = ids.split(",").map(Number);
    const requests = [];
    for (let start = 0; start < messageIds.length; start += 100) {
      requests.push(apiFetch<{ ids: number[] }>("/messages/" + chatId + "/stars/lookup", {
        method: "POST", body: JSON.stringify({ messageIds: messageIds.slice(start, start + 100) }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
      }));
    }
    void Promise.all(requests).then((data) => {
      if (!controller.signal.aborted) setStarred(new Set(data.flatMap((page) => page.ids)));
    }).catch(() => {});
    return () => controller.abort();
  }, [chatId, ids, revision]);

  function toggle(message: Message) {
    if (!chatId) return;
    setSelection((previous) => {
      const current = previous?.chatId === chatId ? previous.ids : [];
      if (current.includes(message.id)) return { chatId, ids: current.filter((id) => id !== message.id) };
      return { chatId, ids: current.length < selectionLimit ? [...current, message.id] : current };
    });
  }

  async function copy(messages: Message[]) {
    try {
      await navigator.clipboard.writeText(messages.map((message) =>
        message.type === "TEXT" ? message.content : excerpt(message)).join("\n\n"));
      notify(messages.length > 1 ? "Messages copied" : "Message copied", "success");
    } catch {
      notify("Clipboard access is unavailable in this browser.", "error");
    }
  }

  async function stars(messages: Message[], value: boolean) {
    if (busy || !messages.length) return;
    setBusy(true);
    try {
      await apiFetch(route + "/stars", {
        method: "PUT", body: JSON.stringify({ messageIds: messages.map((message) => message.id), starred: value })
      });
      setStarred((previous) => {
        const next = new Set(previous);
        for (const message of messages) {
          if (value) next.add(message.id);
          else next.delete(message.id);
        }
        return next;
      });
      if (!socket?.connected) setRevision((number) => number + 1);
      notify(value ? "Saved to starred messages" : "Removed from starred messages", "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update starred messages.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function pin(message: Message) {
    try {
      const result = await apiFetch<{ message: Message }>(route + "/pins/" + message.id, {
        method: "PUT", body: JSON.stringify({ pinned: !message.pinnedAt })
      });
      apply([result.message]);
      notify(message.pinnedAt ? "Message unpinned" : "Message pinned", "success");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update pinned messages.", "error");
    }
  }

  async function removeSelection() {
    if (busy || activeModal?.kind !== "delete") return;
    setBusy(true);
    try {
      const result = await apiFetch<{ messages: Message[] }>(route + "/delete-selection", {
        method: "POST", body: JSON.stringify({ messageIds: activeModal.messages.map((message) => message.id) })
      });
      apply(result.messages);
      setSelection(null);
      setModal(null);
      notify("Messages deleted", "success");
    } catch (cause) {
      setModal(null);
      notify(cause instanceof Error ? cause.message : "Could not delete the selection.", "error");
    } finally {
      setBusy(false);
    }
  }

  function action(intent: MessageIntent, message: Message) {
    if (!chatId) return;
    if (intent === "select") toggle(message);
    else if (intent === "copy") void copy([message]);
    else if (intent === "forward") setModal({ chatId, kind: "forward", messages: [message] });
    else if (intent === "star") void stars([message], !starred.has(message.id));
    else if (intent === "pin") void pin(message);
  }

  return {
    starred, selected, selecting: !!activeSelection, limit: selectionLimit, busy, modal: activeModal,
    action, toggle,
    clear,
    start: () => { if (chatId) setSelection({ chatId, ids: [] }); },
    close: () => setModal(null),
    forwardSelection: () => { if (chatId && selected.length) setModal({ chatId, kind: "forward", messages: selected }); },
    deleteSelection: () => { if (chatId && selected.length) setModal({ chatId, kind: "delete", messages: selected }); },
    copySelection: () => void copy(selected),
    starSelection: (value: boolean) => void stars(selected, value),
    removeSelection,
    forwarded: (messages: Message[]) => {
      apply(messages);
      setModal(null);
      setSelection(null);
      notify(messages.length === 1 ? "Message forwarded" : "Messages forwarded", "success");
    }
  };
}
