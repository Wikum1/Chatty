import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { Message } from "@/lib/types";

type SearchPage = { messages: Message[]; beforeId: number | null };
type SearchState = SearchPage & { key: string; loading: boolean; error?: string };

export function useMessageSearch(chatId: number | undefined, input: string, online: boolean) {
  const query = input.trim();
  const key = chatId && query ? `${chatId}:${query}` : "";
  const controller = useRef<AbortController | null>(null);
  const [state, setState] = useState<SearchState | null>(null);
  const active = state?.key === key ? state : null;

  useEffect(() => {
    if (!chatId || !query || !online) return;
    const request = new AbortController();
    controller.current = request;
    setState({ key, messages: [], beforeId: null, loading: true });
    const timer = setTimeout(async () => {
      try {
        const data = await apiFetch<SearchPage>(`/messages/${chatId}/search?q=${encodeURIComponent(query)}`,
          { signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]) });
        if (!request.signal.aborted) setState({ ...data, key, loading: false });
      } catch (error) {
        if (!request.signal.aborted) setState({
          key, messages: [], beforeId: null, loading: false,
          error: error instanceof Error ? error.message : "Could not search this chat"
        });
      }
    }, 250);
    return () => { clearTimeout(timer); request.abort(); };
  }, [chatId, query, key, online]);

  async function loadOlder() {
    const request = controller.current;
    if (!chatId || !active?.beforeId || active.loading || !request || request.signal.aborted) return;
    setState({ ...active, loading: true, error: undefined });
    try {
      const page = await apiFetch<SearchPage>(`/messages/${chatId}/search?q=${encodeURIComponent(query)}&before=${active.beforeId}`,
        { signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]) });
      if (!request.signal.aborted) setState({ key, messages: [...page.messages, ...active.messages], beforeId: page.beforeId, loading: false });
    } catch (error) {
      if (!request.signal.aborted) setState({
        ...active, loading: false, error: error instanceof Error ? error.message : "Could not load search results"
      });
    }
  }

  return { searching: Boolean(key), results: active?.messages, hasOlder: Boolean(active?.beforeId), loading: Boolean(key && online && (!active || active.loading)),
    error: !online && key ? "Connect to search this chat." : active?.error, loadOlder };
}
