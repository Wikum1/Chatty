import { useEffect, useRef, useState } from "react";
import { getSessionId } from "@/lib/api";
import { restoreOfflineDraft, saveOfflineDraft } from "@/lib/offline-store";

export function useChatDraft(userId: number | undefined, chatId: number | undefined, token: string | null,
  unlocked: boolean, onError: (message: string) => void) {
  const cacheKey = userId && chatId && token ? userId + ":" + chatId + ":" + token : null;
  const current = useRef(new Map<string, string>());
  const dirty = useRef(new Set<string>());
  const writes = useRef(new Map<string, Promise<void>>());
  const channel = useRef<BroadcastChannel | null>(null);
  const [draft, setDraft] = useState<{ key: string; text: string } | null>(null);

  useEffect(() => {
    const memory = current.current;
    const pending = dirty.current;
    function hasUnsaved() { return [...pending].some((key) => key.endsWith(":" + token) && !!memory.get(key)); }
    function unload(event: BeforeUnloadEvent) {
      if (hasUnsaved()) { event.preventDefault(); event.returnValue = ""; }
    }
    function logout(event: Event) {
      if (hasUnsaved() && !window.confirm("Some drafts exist only in this tab. Sign out and discard those drafts?")) event.preventDefault();
    }
    window.addEventListener("beforeunload", unload);
    window.addEventListener("chatty:before-logout", logout);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("chatty:before-logout", logout);
    };
  }, [token]);

  useEffect(() => {
    for (const key of current.current.keys()) {
      if (!token || !key.endsWith(":" + token)) {
        current.current.delete(key);
        dirty.current.delete(key);
      }
    }
    if (!cacheKey || !userId || !chatId || !token) return;
    const account = { id: userId, token };
    const messages = typeof BroadcastChannel === "function" ? new BroadcastChannel("chatty-drafts") : null;
    channel.current = messages;
    let cancelled = false;
    let readVersion = 0;
    async function restore() {
      if (!cacheKey || !chatId || getSessionId() !== token || writes.current.has(cacheKey)) return;
      const version = ++readVersion;
      let text: string | undefined;
      try {
        if (unlocked) text = await restoreOfflineDraft(account, chatId);
        if (cancelled || version !== readVersion || getSessionId() !== token || writes.current.has(cacheKey)) return;
        const memory = current.current.get(cacheKey);
        if (unlocked && dirty.current.has(cacheKey) && memory !== undefined) {
          const merged = text && memory && text !== memory ? memory + "\n\n[Saved draft]\n" + text : memory || text || "";
          await saveOfflineDraft(account, chatId, merged);
          if (cancelled || current.current.get(cacheKey) !== memory) return;
          dirty.current.delete(cacheKey);
          text = merged;
        }
      } catch {
        if (!cancelled) onError("Could not restore or save this draft.");
        return;
      }
      if (cancelled || version !== readVersion || getSessionId() !== token || writes.current.has(cacheKey)) return;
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
  }, [cacheKey, userId, chatId, token, unlocked, onError]);

  function writeDraft(text: string, editing: boolean) {
    if (!cacheKey || !userId || !chatId || !token || getSessionId() !== token) return;
    const account = { id: userId, token };
    current.current.set(cacheKey, text);
    dirty.current.add(cacheKey);
    setDraft((previous) => editing || previous?.key === cacheKey ? { key: cacheKey, text } : previous);
    if (!unlocked) return;
    const previous = writes.current.get(cacheKey);
    const commit = (previous ?? Promise.resolve()).then(async () => {
      if (getSessionId() !== token) return;
      try {
        await saveOfflineDraft(account, chatId, text);
        if (current.current.get(cacheKey) === text) dirty.current.delete(cacheKey);
      } catch {
        if (getSessionId() === token) onError("Could not save this draft. It is still open in this tab.");
      }
    }).finally(() => {
      if (writes.current.get(cacheKey) !== commit) return;
      writes.current.delete(cacheKey);
      if (getSessionId() === token) channel.current?.postMessage(cacheKey);
    });
    writes.current.set(cacheKey, commit);
  }

  function change(text: string) { writeDraft(text, true); }

  function clearIfUnchanged(original: string) {
    if (!cacheKey || !chatId || !token || !userId || current.current.get(cacheKey) !== original) return;
    void (async () => {
      await writes.current.get(cacheKey);
      if (getSessionId() !== token || current.current.get(cacheKey) !== original) return;
      const saved = unlocked ? await restoreOfflineDraft({ id: userId, token }, chatId).catch(() => undefined) : undefined;
      if ((saved === undefined || saved === original) && current.current.get(cacheKey) === original) writeDraft("", false);
    })();
  }

  return { text: draft?.key === cacheKey ? draft.text : "", change, clearIfUnchanged };
}
