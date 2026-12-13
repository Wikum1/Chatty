"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ApiRequestError, apiFetch, getToken, sessionEndedEvent, updateMediaSession } from "@/lib/api";
import { clearQueuedMessages } from "@/lib/messageQueue";
import { clearPushDevice } from "@/lib/push-device";
import { clearOfflineAccount, offlineEnabled, offlinePreferenceKey, offlinePreferencesEvent, rememberIdentity,
  restoreIdentity, setOfflineEnabled, tokenExpiry, tokenOwner } from "@/lib/offline-store";
import type { User } from "@/lib/types";
import { contactQuery, readContactLink } from "@/lib/contact-link";
import { notificationQuery } from "@/lib/notification-link";
import { useToast } from "./ToastContext";

type AuthContextValue = {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  mediaReady: boolean;
  offlineSession: boolean;
  offlineHistory: boolean;
  setOfflineHistory: (enabled: boolean) => Promise<void>;
  login: (email: string, password: string, code?: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setUser: (user: User) => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const notify = useToast();
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [mediaToken, setMediaToken] = useState<string | null>(null);
  const [offlineSession, setOfflineSession] = useState(false);
  const [historyPreference, setHistoryPreference] = useState<{ userId: number; enabled: boolean }>();
  const userId = user?.id;
  const offlineHistory = historyPreference?.userId === userId && !!historyPreference?.enabled;

  const clearSession = useCallback(async () => {
    const existing = getToken();
    const owner = existing && tokenOwner(existing, true);
    localStorage.removeItem("chatty_token");
    setToken(null);
    setUser(null);
    setMediaToken(null);
    setOfflineSession(false);
    if (owner) await Promise.all([clearOfflineAccount(owner, existing), clearQueuedMessages(owner), clearPushDevice(owner).catch(() => {})]);
  }, []);

  useEffect(() => {
    const expired = () => { void clearSession().catch(() => {}); };
    window.addEventListener(sessionEndedEvent, expired);
    return () => window.removeEventListener(sessionEndedEvent, expired);
  }, [clearSession]);

  useEffect(() => {
    const savedToken = localStorage.getItem("chatty_token");
    if (!savedToken) {
      setIsLoading(false);
      return;
    }
    if (tokenExpiry(savedToken) <= Date.now()) {
      void clearSession().catch(() => {}).finally(() => setIsLoading(false));
      return;
    }

    const controller = new AbortController();
    function current() { return !controller.signal.aborted && getToken() === savedToken; }
    let refreshing = false;
    async function verify() {
      if (!savedToken || !current() || refreshing) return;
      refreshing = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]);
        const { user } = await apiFetch<{ user: User }>("/auth/me", { signal });
        if (!current()) return;
        setToken(savedToken);
        setUser(user);
        setOfflineSession(false);
      } catch (cause) {
        if (!current()) return;
        if (cause instanceof ApiRequestError && cause.status < 500) return;
        const restored = await restoreIdentity(savedToken).catch(() => undefined);
        if (!current() || !restored) return;
        setToken(savedToken);
        setUser(restored);
        setOfflineSession(true);
      } finally {
        refreshing = false;
        if (!controller.signal.aborted) setIsLoading(false);
      }
    }
    void verify();
    window.addEventListener("online", verify);
    return () => {
      controller.abort();
      window.removeEventListener("online", verify);
    };
  }, [clearSession]);

  useEffect(() => {
    function handleAuthChange(event: StorageEvent) {
      if ((event.key === "chatty_token" || event.key === null) && localStorage.getItem("chatty_token") !== token) {
        setToken(null);
        setUser(null);
        setOfflineSession(false);
      }
    }
    window.addEventListener("storage", handleAuthChange);
    return () => window.removeEventListener("storage", handleAuthChange);
  }, [token]);

  useEffect(() => {
    if (!userId) return;
    const owner = userId;
    function updatePreference() { setHistoryPreference({ userId: owner, enabled: offlineEnabled(owner) }); }
    function syncPreference(event: StorageEvent) {
      if (event.key === offlinePreferenceKey(owner) || event.key === null) updatePreference();
    }
    updatePreference();
    window.addEventListener(offlinePreferencesEvent, updatePreference);
    window.addEventListener("storage", syncPreference);
    return () => {
      window.removeEventListener(offlinePreferencesEvent, updatePreference);
      window.removeEventListener("storage", syncPreference);
    };
  }, [userId]);

  useEffect(() => {
    if (token && user && offlineHistory && !offlineSession) {
      void rememberIdentity({ id: user.id, token }, user).catch(() => {});
    }
  }, [token, user, offlineHistory, offlineSession]);

  const setOfflineHistory = useCallback(async (enabled: boolean) => {
    if (!token || !user) return;
    const account = { id: user.id, token };
    if (enabled && (!window.isSecureContext || !window.indexedDB || !crypto.subtle)) {
      throw new Error("Offline storage requires a secure connection and browser storage.");
    }
    await setOfflineEnabled(account, enabled);
    if (enabled) {
      try { await rememberIdentity(account, user); }
      catch (cause) {
        await setOfflineEnabled(account, false).catch(() => {});
        throw cause;
      }
    }
  }, [token, user]);

  useEffect(() => {
    if (!token) return;
    let timer: ReturnType<typeof setTimeout>;
    function check() {
      if (!token || getToken() !== token) return;
      const remaining = tokenExpiry(token) - Date.now();
      if (remaining <= 0) void clearSession().catch(() => {});
      else timer = setTimeout(check, Math.min(remaining, 2147483647));
    }
    check();
    return () => clearTimeout(timer);
  }, [token, clearSession]);

  useEffect(() => {
    if (!userId || !token) return;
    const controller = new AbortController();
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;

    async function refresh() {
      if (pending || controller.signal.aborted || !token || !navigator.onLine) return;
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
    setOfflineSession(false);
    router.push("/chat" + (notificationQuery(window.location.search) || contactQuery(readContactLink(window.location.search))));
  }, [router]);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const data = await apiFetch<{ user: User; token: string }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password })
    });

    localStorage.setItem("chatty_token", data.token);
    setToken(data.token);
    setUser(data.user);
    setOfflineSession(false);
    router.push("/chat" + (notificationQuery(window.location.search) || contactQuery(readContactLink(window.location.search))));
  }, [router]);

  const logout = useCallback(async () => {
    if (!token || getToken() !== token) return;
    const offline = !navigator.onLine;
    if (!offline) {
      try {
        await updateMediaSession(token, "DELETE", AbortSignal.timeout(5000));
      } catch (cause) {
        throw new Error("Could not confirm sign-out with the server. Try again.", { cause });
      }
    }
    if (getToken() !== token) return;
    try { await clearSession(); }
    finally {
      if (offline) notify("Signed out on this browser only. The server session may still be active.");
      router.push("/login");
    }
  }, [clearSession, notify, router, token]);

  const mediaReady = Boolean(userId && token && mediaToken === token);
  const value = useMemo(
    () => ({ user, token, isLoading, mediaReady, offlineSession, offlineHistory, setOfflineHistory, login, register, logout, setUser }),
    [user, token, isLoading, mediaReady, offlineSession, offlineHistory, setOfflineHistory, login, register, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
