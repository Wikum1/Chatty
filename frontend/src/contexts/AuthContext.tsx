"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { apiFetch, sessionEndedEvent, updateMediaSession } from "@/lib/api";
import type { User } from "@/lib/types";
import { contactQuery, readContactLink } from "@/lib/contact-link";

type AuthContextValue = {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  mediaReady: boolean;
  login: (email: string, password: string, code?: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setUser: (user: User) => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [mediaToken, setMediaToken] = useState<string | null>(null);
  const userId = user?.id;

  const clearSession = useCallback(() => {
    localStorage.removeItem("chatty_token");
    setToken(null);
    setUser(null);
    setMediaToken(null);
  }, []);

  useEffect(() => {
    window.addEventListener(sessionEndedEvent, clearSession);
    return () => window.removeEventListener(sessionEndedEvent, clearSession);
  }, [clearSession]);

  useEffect(() => {
    const savedToken = localStorage.getItem("chatty_token");
    if (!savedToken) {
      setIsLoading(false);
      return;
    }

    setToken(savedToken);
    apiFetch<{ user: User }>("/auth/me")
      .then((data) => {
        if (localStorage.getItem("chatty_token") === savedToken) setUser(data.user);
      })
      .catch(() => {
        if (localStorage.getItem("chatty_token") === savedToken) setToken(null);
      })
      .finally(() => setIsLoading(false));
  }, []);

  useEffect(() => {
    function handleAuthChange(event: StorageEvent) {
      if ((event.key === "chatty_token" || event.key === null) && localStorage.getItem("chatty_token") !== token) {
        setToken(null);
        setUser(null);
      }
    }
    window.addEventListener("storage", handleAuthChange);
    return () => window.removeEventListener("storage", handleAuthChange);
  }, [token]);

  useEffect(() => {
    if (!userId || !token) return;
    const controller = new AbortController();
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;

    async function refresh() {
      if (pending || controller.signal.aborted || !token) return;
      clearTimeout(timer);
      pending = true;
      let delay = 3 * 60 * 1000;
      try {
        await updateMediaSession(token, "POST", controller.signal);
        if (!controller.signal.aborted) setMediaToken(token);
      } catch {
        if (!controller.signal.aborted) setMediaToken(null);
        delay = 10000;
      } finally {
        pending = false;
        if (!controller.signal.aborted) timer = setTimeout(refresh, delay);
      }
    }

    function refreshWhenVisible() {
      if (document.visibilityState === "visible") void refresh();
    }
    void refresh();
    window.addEventListener("online", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("online", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [userId, token]);

  const login = useCallback(async (email: string, password: string, code?: string) => {
    const data = await apiFetch<{ user: User; token: string }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, code })
    });

    localStorage.setItem("chatty_token", data.token);
    setToken(data.token);
    setUser(data.user);
    router.push("/chat" + contactQuery(readContactLink(window.location.search)));
  }, [router]);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const data = await apiFetch<{ user: User; token: string }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password })
    });

    localStorage.setItem("chatty_token", data.token);
    setToken(data.token);
    setUser(data.user);
    router.push("/chat" + contactQuery(readContactLink(window.location.search)));
  }, [router]);

  const logout = useCallback(async () => {
    if (token) await updateMediaSession(token, "DELETE");
    clearSession();
    router.push("/login");
  }, [clearSession, router, token]);

  const mediaReady = Boolean(userId && token && mediaToken === token);
  const value = useMemo(
    () => ({ user, token, isLoading, mediaReady, login, register, logout, setUser }),
    [user, token, isLoading, mediaReady, login, register, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
