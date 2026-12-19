"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ApiRequestError, apiFetch, getSessionId, readBrowserSession, sessionEndedEvent, setSessionId, updateMediaSession } from "@/lib/api";
import { countLegacyQueue, migrateLegacyQueue, protectLegacyQueue } from "@/lib/messageQueue";
import { clearPushDevice } from "@/lib/push-device";
import { clearOfflineHistory, countLegacyDrafts, migrateLegacyAssistant, migrateLegacyDrafts, offlineEnabled, rememberIdentity, restoreIdentity,
  offlinePreferenceKey, retireLegacySession, setOfflineEnabled } from "@/lib/offline-store";
import { hasVault, lockVault, offlineKey, unlockVault, useVaultKey } from "@/lib/offline-vault";
import type { User } from "@/lib/types";
import { contactQuery, readContactLink } from "@/lib/contact-link";
import { notificationQuery } from "@/lib/notification-link";
import { useToast } from "./ToastContext";

type Session = { user: User; sessionId: string };
type OfflineHint = { owner: number; sessionId: string };
type AuthContextValue = {
  user: User | null; token: string | null; isLoading: boolean; mediaReady: boolean; offlineSession: boolean;
  offlineHistory: boolean; offlineUnlocked: boolean; offlineAvailable: boolean; vaultExists: boolean;
  legacyPending: boolean; recoveryNotice: string;
  setOfflineHistory: (enabled: boolean) => Promise<void>;
  unlockOffline: (passphrase: string) => Promise<void>;
  login: (email: string, password: string, code?: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setUser: (user: User) => void;
};
const AuthContext = createContext<AuthContextValue | null>(null);
const authChange = "chatty:auth-change";
const offlineHint = "chatty:offline-account";
const pendingLogout = "chatty:pending-logout";
const retryLogout = "chatty:retry-logout";

function hint(): OfflineHint | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(offlineHint) ?? "null");
    if (Number.isSafeInteger(value?.owner) && value.owner > 0 && /^[a-f0-9]{64}$/.test(value.sessionId)) return value;
  } catch {}
}

function validate(data: Session) {
  if (!Number.isSafeInteger(data.user?.id) || data.user.id < 1 || !/^[a-f0-9]{64}$/.test(data.sessionId)) {
    throw new Error("Could not verify your sign-in.");
  }
  return data;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const notify = useToast();
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [offlineSession, setOfflineSession] = useState(false);
  const [offlineAvailable, setOfflineAvailable] = useState(false);
  const [offlineUnlocked, setOfflineUnlocked] = useState(false);
  const [offlineHistory, setHistory] = useState(false);
  const [mediaToken, setMediaToken] = useState<string | null>(null);
  const [vaultExists, setVaultExists] = useState(false);
  const [legacyPending, setLegacyPending] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const generation = useRef(0);
  const owner = useRef<number | undefined>(undefined);
  const verified = useRef<string | undefined>(undefined);
  const userId = user?.id;

  const clear = useCallback(() => {
    generation.current++;
    owner.current = undefined;
    verified.current = undefined;
    setSessionId(null);
    lockVault();
    setToken(null);
    setUser(null);
    setMediaToken(null);
    setOfflineSession(false);
    setOfflineUnlocked(false);
    setHistory(false);
    setVaultExists(false);
    setLegacyPending(false);
    setRecoveryNotice("");
    setOfflineAvailable(false);
  }, []);

  const adopt = useCallback((data: Session) => {
    const { user, sessionId } = validate(data);
    if (owner.current !== user.id || (verified.current && verified.current !== sessionId)) clear();
    const cached = hint();
    if (cached && (cached.owner !== user.id || cached.sessionId !== sessionId)) localStorage.removeItem(offlineHint);
    generation.current++;
    owner.current = user.id;
    verified.current = sessionId;
    setSessionId(sessionId);
    setToken(sessionId);
    setUser(user);
    setOfflineSession(false);
    setOfflineAvailable(false);
  }, [clear]);

  useEffect(() => {
    const lifecycle = new AbortController();
    let attempt: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function verify() {
      clearTimeout(timer);
      attempt?.abort();
      const request = new AbortController();
      attempt = request;
      const signal = AbortSignal.any([lifecycle.signal, request.signal, AbortSignal.timeout(6000)]);
      const started = generation.current;
      try {
        const data = validate(await readBrowserSession<User>(signal));
        if (generation.current !== started || signal.aborted) return;
        const pending = localStorage.getItem(pendingLogout);
        if (pending === data.sessionId) {
          setSessionId(pending);
          try { await updateMediaSession(pending, "DELETE", signal); }
          finally { if (getSessionId() === pending) setSessionId(null); }
          if (localStorage.getItem(pendingLogout) === pending) localStorage.removeItem(pendingLogout);
        } else {
          if (pending && localStorage.getItem(pendingLogout) === pending) localStorage.removeItem(pendingLogout);
          adopt(data);
        }
      } catch (error) {
        if (lifecycle.signal.aborted || request.signal.aborted || started !== generation.current) return;
        if (error instanceof ApiRequestError && error.status < 500) {
          localStorage.removeItem(offlineHint);
          clear();
        } else {
          const cached = hint();
          if (owner.current) setOfflineSession(true);
          else setOfflineAvailable(Boolean(cached && cached.sessionId !== localStorage.getItem(pendingLogout)));
        }
      } finally {
        if (!lifecycle.signal.aborted && !request.signal.aborted) {
          setIsLoading(false);
          if (navigator.onLine && localStorage.getItem(pendingLogout)) timer = setTimeout(verify, 10000);
        }
      }
    }
    function expired() {
      localStorage.removeItem(offlineHint);
      clear();
    }
    function offline() { if (owner.current) setOfflineSession(true); }
    function changed(event: StorageEvent) {
      if (event.key !== authChange && event.key !== pendingLogout && event.key !== null) return;
      clear();
      void verify();
    }
    void Promise.all([protectLegacyQueue(), retireLegacySession()]).catch(() => {});
    void verify();
    window.addEventListener("storage", changed);
    window.addEventListener(sessionEndedEvent, expired);
    window.addEventListener("online", verify);
    window.addEventListener("offline", offline);
    window.addEventListener(retryLogout, verify);
    return () => {
      lifecycle.abort();
      clearTimeout(timer);
      window.removeEventListener("storage", changed);
      window.removeEventListener(sessionEndedEvent, expired);
      window.removeEventListener("online", verify);
      window.removeEventListener("offline", offline);
      window.removeEventListener(retryLogout, verify);
    };
  }, [adopt, clear]);

  useEffect(() => {
    if (!userId || !token || offlineSession || offlineUnlocked) return;
    let cancelled = false;
    void Promise.all([hasVault(userId), countLegacyQueue(userId), countLegacyDrafts(userId)]).then(([exists, queue, drafts]) => {
      if (cancelled || getSessionId() !== token) return;
      setVaultExists(exists);
      setLegacyPending(queue + drafts > 0 || localStorage.getItem(`chatty:assistant:${userId}`) !== null);
    }).catch(() => { if (!cancelled) setRecoveryNotice("Could not check this browser for saved messages."); });
    return () => { cancelled = true; };
  }, [userId, token, offlineSession, offlineUnlocked]);

  useEffect(() => {
    if (user && token && offlineUnlocked && !offlineSession) {
      void rememberIdentity({ id: user.id, token }, user).catch(() => {});
    }
  }, [user, token, offlineUnlocked, offlineSession]);

  useEffect(() => {
    if (!userId || !offlineUnlocked) return;
    const id = userId;
    function preference(event: StorageEvent) {
      if (event.key === offlinePreferenceKey(id)) setHistory(offlineEnabled(id));
    }
    window.addEventListener("storage", preference);
    return () => window.removeEventListener("storage", preference);
  }, [userId, offlineUnlocked]);

  async function unlockOffline(passphrase: string) {
    if (!window.isSecureContext || !window.indexedDB || !crypto.subtle) {
      throw new Error("Offline storage requires a secure connection and browser storage.");
    }
    const started = generation.current;
    const active = () => started === generation.current;
    const current = verified.current && user && !offlineSession ? { owner: user.id, sessionId: verified.current } : undefined;
    const cached = current ?? hint();
    const offlineOwner = offlineAvailable || (offlineSession && user?.id === cached?.owner);
    if (!cached || (!current && (!offlineOwner || cached.sessionId === localStorage.getItem(pendingLogout)))) {
      throw new Error("Sign in online before unlocking offline storage.");
    }
    const key = await unlockVault(cached.owner, passphrase, !!current, active);
    if (!active()) throw new DOMException("The session changed", "AbortError");
    const account = { id: cached.owner, token: current?.sessionId ?? token ?? crypto.randomUUID() };
    if (!current) setSessionId(account.token);
    useVaultKey(account.id, key);
    try {
      if (current && user) {
        const recover = async () => {
          await migrateLegacyQueue(account);
          const unresolved = await migrateLegacyDrafts(account);
          const assistantRecovered = await migrateLegacyAssistant(account).then(() => true, () => false);
          return { unresolved, assistantRecovered };
        };
        const { unresolved, assistantRecovered } = navigator.locks
          ? await navigator.locks.request(`chatty-migrate-${account.id}`, recover) : await recover();
        if (!active()) return;
        await rememberIdentity(account, user);
        if (!active()) return;
        setLegacyPending(false);
        const notices = [];
        if (unresolved) notices.push(`${unresolved} older drafts could not be decrypted. Their saved copies were kept.`);
        if (!assistantRecovered) notices.push("The previous assistant history could not be recovered. Its saved copy was kept.");
        setRecoveryNotice(notices.join(" "));
        localStorage.setItem(offlineHint, JSON.stringify(cached));
      } else {
        const restored = await restoreIdentity(account);
        if (!active()) return;
        if (!restored) throw new Error("This account has no saved offline identity. Sign in online first.");
        owner.current = restored.id;
        verified.current = cached.sessionId;
        setUser(restored);
        setToken(account.token);
        setOfflineSession(true);
      }
      setVaultExists(true);
      setOfflineUnlocked(true);
      setHistory(offlineEnabled(account.id));
    } catch (error) {
      if (active()) {
        lockVault();
        if (!current && !token) setSessionId(null);
      }
      throw error;
    }
  }

  async function setOfflineHistory(enabled: boolean) {
    if (!userId || !token || !offlineKey({ id: userId, token })) throw new Error("Unlock offline storage first.");
    await setOfflineEnabled({ id: userId, token }, enabled);
    if (getSessionId() === token) setHistory(enabled);
  }

  useEffect(() => {
    if (!userId || !token || offlineSession) return;
    const controller = new AbortController();
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (pending || controller.signal.aborted || !token || !navigator.onLine) return;
      clearTimeout(timer);
      pending = true;
      let delay = 180000;
      try {
        await updateMediaSession(token, "POST", controller.signal);
        if (!controller.signal.aborted && getSessionId() === token) setMediaToken(token);
      } catch {
        if (!controller.signal.aborted) setMediaToken(null);
        delay = 10000;
      } finally {
        pending = false;
        if (!controller.signal.aborted) timer = setTimeout(refresh, delay);
      }
    }
    function visible() { if (document.visibilityState === "visible") void refresh(); }
    void refresh();
    document.addEventListener("visibilitychange", visible);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [userId, token, offlineSession]);

  async function enter(path: "/auth/login" | "/auth/register", fields: object) {
    if (owner.current && !window.dispatchEvent(new Event("chatty:before-logout", { cancelable: true }))) return;
    generation.current++;
    const value = await apiFetch<Session>(path, { method: "POST", body: JSON.stringify(fields) });
    localStorage.removeItem(pendingLogout);
    localStorage.removeItem(offlineHint);
    clear();
    adopt(value);
    setIsLoading(false);
    localStorage.setItem(authChange, crypto.randomUUID());
    router.push("/chat" + (notificationQuery(window.location.search) || contactQuery(readContactLink(window.location.search))));
  }

  async function logout() {
    if (!token || getSessionId() !== token || !userId) return;
    if (!window.dispatchEvent(new Event("chatty:before-logout", { cancelable: true }))) return;
    if (offlineSession || !navigator.onLine) {
      if (verified.current) localStorage.setItem(pendingLogout, verified.current);
      notify("Signed out on this device. Server sign-out will be retried when Chatty reconnects.");
    } else {
      try { await updateMediaSession(token, "DELETE", AbortSignal.timeout(5000)); }
      catch (cause) { throw new Error("Could not confirm sign-out with the server. Try again.", { cause }); }
    }
    localStorage.removeItem(offlineHint);
    clear();
    localStorage.setItem(authChange, crypto.randomUUID());
    if (localStorage.getItem(pendingLogout)) window.dispatchEvent(new Event(retryLogout));
    router.push("/login");
    await Promise.allSettled([clearOfflineHistory(userId), clearPushDevice(userId)]);
  }

  return <AuthContext.Provider value={{
    user, token, isLoading, mediaReady: Boolean(token && !offlineSession && mediaToken === token), offlineSession, offlineHistory,
    offlineUnlocked, offlineAvailable, vaultExists, legacyPending, recoveryNotice, setOfflineHistory, unlockOffline,
    login: (email, password, code) => enter("/auth/login", { email, password, code }),
    register: (name, email, password) => enter("/auth/register", { name, email, password }), logout, setUser
  }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
