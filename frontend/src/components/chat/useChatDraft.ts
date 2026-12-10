import { useEffect, useRef, useState } from "react";
import { getToken } from "@/lib/api";
import { restoreOfflineDraft, saveOfflineDraft } from "@/lib/offline-store";

export function useChatDraft(userId: number | undefined, chatId: number | undefined, token: string | null) {
  const cacheKey = userId && chatId && token ? userId + ":" + chatId : null;
  const legacyKey = cacheKey && "chatty:draft:" + cacheKey;
  const current = useRef(new Map<string, string>());
  const writes = useRef(new Map<string, Promise<void>>());
  const channel = useRef<BroadcastChannel | null>(null);
  const [draft, setDraft] = useState<{ key: string; text: string } | null>(null);

  useEffect(() => {
    if (!cacheKey || !userId || !chatId || !token || !legacyKey) return;
    const account = { id: userId, token };
    const messages = typeof BroadcastChannel === "function" ? new BroadcastChannel("chatty-drafts") : null;
    channel.current = messages;
    let cancelled = false;
    let readVersion = 0;
    async function restore() {
      if (!cacheKey || !legacyKey || !chatId || getToken() !== token || writes.current.has(cacheKey)) return;
      const version = ++readVersion;
      let text: string | undefined;
      try {
        text = await restoreOfflineDraft(account, chatId);
        const legacy = text === undefined ? localStorage.getItem(legacyKey) : null;
        if (legacy !== null) {
          text = legacy;
          if (!cancelled && getToken() === token && !writes.current.has(cacheKey)) {
            await saveOfflineDraft(account, chatId, legacy);
            if (getToken() === token) localStorage.removeItem(legacyKey);
          }
        }
      } catch {
        try { text = localStorage.getItem(legacyKey) ?? undefined; } catch {}
      }
      if (cancelled || version !== readVersion || getToken() !== token || writes.current.has(cacheKey)) return;
      const restored = text ?? current.current.get(cacheKey) ?? "";
      current.current.set(cacheKey, restored);
      setDraft({ key: cacheKey, text: restored });
    }
    if (messages) messages.onmessage = (event) => {
      if (event.data === cacheKey) void restore();
    };
    void restore();
    return () => {
      cancelled = true;
      messages?.close();
      if (channel.current === messages) channel.current = null;
    };
  }, [cacheKey, userId, chatId, token, legacyKey]);

  function writeDraft(text: string, editing: boolean) {
    if (!cacheKey || !userId || !chatId || !token || getToken() !== token || !legacyKey) return;
    const account = { id: userId, token };
    current.current.set(cacheKey, text);
    setDraft((previous) => editing || previous?.key === cacheKey ? { key: cacheKey, text } : previous);
    const previous = writes.current.get(cacheKey);
    const commit = (previous ?? Promise.resolve()).then(async () => {
      if (getToken() !== token) return;
      try {
        await saveOfflineDraft(account, chatId, text);
        if (getToken() === token) localStorage.removeItem(legacyKey);
      } catch {
        if (getToken() !== token) return;
        try {
          if (text) localStorage.setItem(legacyKey, text);
          else localStorage.removeItem(legacyKey);
        } catch {}
      }
    }).finally(() => {
      if (writes.current.get(cacheKey) !== commit) return;
      writes.current.delete(cacheKey);
      if (getToken() === token) channel.current?.postMessage(cacheKey);
    });
    writes.current.set(cacheKey, commit);
  }

  function change(text: string) { writeDraft(text, true); }

  function clearIfUnchanged(original: string) {
    if (!cacheKey || !chatId || !token || !userId || current.current.get(cacheKey) !== original) return;
    void (async () => {
      await writes.current.get(cacheKey);
      if (getToken() !== token || current.current.get(cacheKey) !== original) return;
      const saved = await restoreOfflineDraft({ id: userId, token }, chatId).catch(() => undefined);
      if ((saved === undefined || saved === original) && current.current.get(cacheKey) === original) writeDraft("", false);
    })();
  }

  return { text: draft?.key === cacheKey ? draft.text : "", change, clearIfUnchanged };
}
