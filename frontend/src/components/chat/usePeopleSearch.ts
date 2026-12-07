"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { PublicUser } from "@/lib/types";

export function usePeopleSearch(value: string) {
  const query = value.trim();
  const [result, setResult] = useState<{ query: string; users: PublicUser[]; error: string }>({ query: "", users: [], error: "" });

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { users } = await apiFetch<{ users: PublicUser[] }>(
          "/users/search?q=" + encodeURIComponent(query),
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) }
        );
        if (!controller.signal.aborted) setResult({ query, users, error: "" });
      } catch (cause) {
        if (!controller.signal.aborted) {
          setResult({ query, users: [], error: cause instanceof Error ? cause.message : "Could not search people." });
        }
      }
    }, 260);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query]);

  return {
    users: result.query === query ? result.users : [],
    error: result.query === query ? result.error : "",
    busy: !!query && result.query !== query
  };
}
