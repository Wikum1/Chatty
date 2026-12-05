import { useCallback, useEffect, useRef, useState } from "react";

export function useChatDraft(userId: number | undefined, chatId: number | undefined) {
  const key = userId && chatId ? `chatty:draft:${userId}:${chatId}` : null;
  const drafts = useRef(new Map<string, string>());
  const [current, setCurrent] = useState<{ key: string; text: string } | null>(null);

  useEffect(() => {
    if (!key) return;
    function restore() {
      if (!key) return;
      let text = drafts.current.get(key) ?? "";
      try { text = localStorage.getItem(key) ?? ""; } catch {}
      drafts.current.set(key, text);
      setCurrent({ key, text });
    }
    function onStorage(event: StorageEvent) {
      if (event.key === key || event.key === null) restore();
    }
    restore();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);

  const write = useCallback((target: string, text: string) => {
    drafts.current.set(target, text);
    try {
      if (text) localStorage.setItem(target, text);
      else localStorage.removeItem(target);
    } catch {}
    setCurrent((previous) => previous?.key === target ? { key: target, text } : previous);
  }, []);

  function change(text: string) {
    if (!key) return;
    write(key, text);
    setCurrent({ key, text });
  }

  function clearIfUnchanged(original: string) {
    if (!key) return;
    let text = drafts.current.get(key);
    try { text = localStorage.getItem(key) ?? ""; } catch {}
    if (text === original) write(key, "");
  }

  return { text: current?.key === key ? current.text : "", change, clearIfUnchanged };
}
