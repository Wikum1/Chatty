"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { io, Socket } from "socket.io-client";
import { ApiRequestError, apiFetch, getSocketCredentials, getSessionId } from "@/lib/api";
import { useAuth } from "./AuthContext";

type SocketContextValue = {
  socket: Socket | null;
};

const SocketContext = createContext<SocketContextValue | null>(null);

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const { token } = useAuth();
  const [connection, setConnection] = useState<{ token: string; socket: Socket } | null>(null);

  useEffect(() => {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return;

    const lifecycle = new AbortController();
    let authRequest: AbortController | undefined;
    const nextSocket = io({
      addTrailingSlash: false,
      auth(callback) {
        authRequest?.abort();
        const attempt = new AbortController();
        authRequest = attempt;
        const engine = nextSocket.io.engine;
        const signal = AbortSignal.any([lifecycle.signal, attempt.signal, AbortSignal.timeout(8000)]);
        function send(credentials: object) {
          if (!lifecycle.signal.aborted && !attempt.signal.aborted && nextSocket.io.engine === engine && engine.readyState === "open") {
            callback(credentials);
          }
        }
        void getSocketCredentials(token, signal).then(
          send,
          () => send({})
        );
      },
      withCredentials: true,
      autoConnect: false,
      reconnection: true,
      reconnectionDelayMax: 10000
    });
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let delay = 1000;
    function scheduleRecovery() {
      if (stopped || nextSocket.active || !navigator.onLine) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (stopped || getSessionId() !== token) return;
        try {
          await apiFetch("/auth/me", { signal: AbortSignal.timeout(8000) });
          if (!stopped && getSessionId() === token) nextSocket.connect();
        } catch (error) {
          if (!(error instanceof ApiRequestError) || error.status !== 401) scheduleRecovery();
        }
      }, delay);
      delay = Math.min(delay * 2, 10000);
    }
    function handleConnect() {
      clearTimeout(timer);
      delay = 1000;
    }
    function handleDisconnect(reason: Socket.DisconnectReason) {
      if (reason === "io server disconnect") scheduleRecovery();
    }
    nextSocket.on("disconnect", handleDisconnect);
    nextSocket.on("connect_error", scheduleRecovery);
    nextSocket.on("connect", handleConnect);
    window.addEventListener("online", scheduleRecovery);
    nextSocket.connect();

    setConnection({ token, socket: nextSocket });

    return () => {
      nextSocket.off("disconnect", handleDisconnect);
      stopped = true;
      lifecycle.abort();
      clearTimeout(timer);
      window.removeEventListener("online", scheduleRecovery);
      nextSocket.off("connect_error", scheduleRecovery);
      nextSocket.off("connect", handleConnect);
      nextSocket.disconnect();
      setConnection((current) => current?.socket === nextSocket ? null : current);
    };
  }, [token]);

  const socket = connection?.token === token ? connection.socket : null;
  const value = useMemo(() => ({ socket }), [socket]);

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket() {
  const value = useContext(SocketContext);
  if (!value) throw new Error("useSocket must be used inside SocketProvider");
  return value;
}
