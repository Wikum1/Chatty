"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";

type Page<T> = { entries: T[]; before?: string | number | null };
type View<T> = Page<T> & { path: string };

export function usePaged<T>(path: string) {
  const [view, setView] = useState<View<T> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [version, setVersion] = useState(0);
  const request = useRef<AbortController | null>(null);
  const reload = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    setBusy(true);
    setError("");
    const controller = new AbortController();
    request.current = controller;
    void apiFetch<Page<T>>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]) })
      .then((page) => { if (!controller.signal.aborted) setView({ path, ...page }); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load this list."); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => {
      controller.abort();
      request.current?.abort();
    };
  }, [path, version]);

  async function more() {
    if (busy || view?.path !== path || !view.before) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const page = await apiFetch<Page<T>>(path + (path.includes("?") ? "&" : "?") + "before=" + encodeURIComponent(view.before),
        { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]) });
      if (!controller.signal.aborted) setView({ path, before: page.before, entries: [...view.entries, ...page.entries] });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load more.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return {
    entries: view?.path === path ? view.entries : [],
    hasMore: view?.path === path && !!view.before,
    busy, error, more, reload
  };
}
