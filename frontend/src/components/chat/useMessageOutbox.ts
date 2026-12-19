import { useEffect, useRef, useState } from "react";
import { ApiRequestError, apiFetch, getSessionId, uploadedMessageInfo, uploadChatFile, type UploadKind } from "@/lib/api";
import { listQueuedMessages, removeQueuedMessage, saveQueuedMessage, type QueuedMessage } from "@/lib/messageQueue";
import type { Message } from "@/lib/types";

type QueueInput = { chatId: number; content: string; file?: File; kind?: UploadKind;
  type?: QueuedMessage["type"]; attachmentId?: string };
type Worker = { userId: number; changed: () => void };

async function sendQueuedMessage(entry: QueuedMessage, token: string, signal: AbortSignal, persistent = true) {
  let message = entry;
  function ensureCurrentAccount() {
    signal.throwIfAborted();
    if (getSessionId() !== token) throw new DOMException("The account changed", "AbortError");
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    ensureCurrentAccount();
    if (message.file && message.kind && !message.attachmentId) {
      const { file } = await uploadChatFile(message.file, message.kind, AbortSignal.any([signal, AbortSignal.timeout(90000)]));
      ensureCurrentAccount();
      message = { ...message, ...uploadedMessageInfo(file, message.kind === "voice" ? "Voice message" : undefined) };
      // Keep the upload ID across timeouts so a committed send can be replayed exactly.
      if (persistent) await saveQueuedMessage(message, token);
    }
    try {
      ensureCurrentAccount();
      const result = await apiFetch<{ message: Message }>("/messages", {
        method: "POST",
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        body: JSON.stringify({
          chatId: message.chatId, type: message.type, content: message.content,
          attachmentId: message.attachmentId, clientMessageId: message.id
        })
      });
      return result.message;
    } catch (error) {
      if (attempt === 0 && message.file && message.attachmentId &&
        error instanceof ApiRequestError && error.code === "INVALID_ATTACHMENT") {
        message = { ...message, attachmentId: undefined };
        if (persistent) await saveQueuedMessage(message, token);
        continue;
      }
      throw error;
    }
  }
  throw new Error("Could not send attachment");
}

export function useMessageOutbox(userId: number | undefined, token: string | null, unlocked: boolean, offlineSession: boolean, onAccepted: (message: Message) => void,
  onError: (text: string) => void) {
  const [rows, setRows] = useState<{ token: string; messages: QueuedMessage[] }>();
  const [sending, setSending] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const worker = useRef<Worker | null>(null);

  useEffect(() => {
    if (!userId || !token || !unlocked) return;
    const account = userId;
    const identity = { id: account, token };
    const controller = new AbortController();
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("chatty-outbox") : null;
    const active = () => !controller.signal.aborted && getSessionId() === token;
    let timer: ReturnType<typeof setTimeout>;
    let busy = false;
    let rerun = false;
    let retryUntil = 0;
    let backoff = 1500;
    let readNumber = 0;

    async function refresh() {
      const sequence = ++readNumber;
      const messages = await listQueuedMessages(identity);
      if (active() && sequence === readNumber) setRows({ token: identity.token, messages });
      return messages;
    }

    function schedule(delay = 0) {
      clearTimeout(timer);
      if (active()) timer = setTimeout(() => { void drain(); }, Math.max(delay, retryUntil - Date.now()));
    }

    async function sendAvailable() {
      const available = await refresh();
      for (const entry of available) {
        if (!active() || offlineSession || !navigator.onLine) break;
        if (entry.failure) continue;
        setSending(entry.id);
        try {
          const message = await sendQueuedMessage(entry, token!, controller.signal);
          await removeQueuedMessage(identity, entry.id);
          retryUntil = 0;
          backoff = 1500;
          if (active()) onAccepted(message);
          channel?.postMessage(account);
        } catch (error) {
          if (!active()) break;
          const temporary = !(error instanceof ApiRequestError) || error.status >= 500 ||
            error.status === 429 || error.code === "RETRY_REQUEST";
          if (temporary) {
            retryUntil = Date.now() + Math.max(backoff, (error instanceof ApiRequestError ? error.retryAfter ?? 0 : 0) * 1000);
            backoff = Math.min(backoff * 2, 30000);
            schedule();
            break;
          }
          // Reload to keep an upload ID already persisted during this attempt.
          const saved = (await listQueuedMessages(identity)).find(({ id }) => id === entry.id);
          if (saved && active()) await saveQueuedMessage({ ...saved, failure: error.message }, token!);
          channel?.postMessage(account);
        } finally {
          if (active()) setSending(null);
        }
      }
      if (active()) await refresh();
    }

    async function drain() {
      if (!active()) return;
      if (busy) { rerun = true; return; }
      busy = true;
      try {
        if (offlineSession || !navigator.onLine) {
          await refresh();
        } else if (navigator.locks) {
          await navigator.locks.request(`chatty-outbox-${account}`, { ifAvailable: true }, async (lock) => {
            if (lock && active()) await sendAvailable();
            else if (active()) schedule(1000);
          });
        } else {
          await sendAvailable();
        }
      } catch {
        if (active()) onError("The message queue could not be read or saved");
      } finally {
        busy = false;
        if (rerun) { rerun = false; schedule(); }
      }
    }

    function changed() {
      channel?.postMessage(account);
      void refresh().catch(() => { if (active()) onError("The message queue could not be read"); });
      schedule();
    }
    function connectivity() {
      setOnline(navigator.onLine);
      schedule();
    }
    if (channel) channel.onmessage = (event) => {
      if (event.data === account) {
        void refresh().catch(() => {});
        schedule();
      }
    };
    worker.current = { userId: account, changed };
    window.addEventListener("online", connectivity);
    window.addEventListener("offline", connectivity);
    connectivity();
    return () => {
      controller.abort();
      clearTimeout(timer);
      channel?.close();
      worker.current = null;
      window.removeEventListener("online", connectivity);
      window.removeEventListener("offline", connectivity);
    };
  }, [userId, token, unlocked, offlineSession, onAccepted, onError]);

  async function enqueue(input: QueueInput) {
    if (!userId || !token || getSessionId() !== token) return false;
    try {
      if (input.file && input.file.size > 50 * 1024 * 1024) throw new Error("File must be 50MB or smaller");
      const entry = { ...input, id: crypto.randomUUID(), userId, createdAt: Date.now(), type: input.type ?? "TEXT" } as QueuedMessage;
      if (!unlocked) {
        if (offlineSession || !navigator.onLine) throw new Error("Unlock offline storage to queue this message.");
        const message = await sendQueuedMessage(entry, token, AbortSignal.timeout(105000), false);
        if (getSessionId() === token) onAccepted(message);
        return true;
      }
      await saveQueuedMessage(entry, token);
      if (worker.current?.userId === userId) worker.current.changed();
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not save the message for sending");
      return false;
    }
  }

  async function recover(id: string, retry: boolean) {
    if (!userId || !token || !unlocked || getSessionId() !== token || sending === id) return;
    try {
      const account = { id: userId, token };
      const update = async () => {
        if (getSessionId() !== account.token) return;
        const entry = (await listQueuedMessages(account)).find((item) => item.id === id);
        if (!entry) return;
        if (retry) await saveQueuedMessage({ ...entry, failure: undefined }, account.token);
        else await removeQueuedMessage(account, id);
      };
      if (navigator.locks) await navigator.locks.request(`chatty-outbox-${userId}`, update);
      else await update();
      if (worker.current?.userId === userId) worker.current.changed();
    } catch {
      onError("Could not update the queued message");
    }
  }

  return { pending: unlocked && rows?.token === token ? rows.messages : [], enqueue, recover, sending, online: online && !offlineSession };
}
