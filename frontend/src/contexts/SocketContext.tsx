"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { io, Socket } from "socket.io-client";
import { ApiRequestError, apiFetch, getToken } from "@/lib/api";
import { useAuth } from "./AuthContext";

const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:5000";

type SocketContextValue = {
  socket: Socket | null;
};

const SocketContext = createContext<SocketContextValue | null>(null);

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const { token } = useAuth();
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    if (!token) return;

    const nextSocket = io(SOCKET_URL, {
      auth: { token },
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
        if (stopped || getToken() !== token) return;
        try {
          await apiFetch("/auth/me", { signal: AbortSignal.timeout(8000) });
          if (!stopped && getToken() === token) nextSocket.connect();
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

    setSocket(nextSocket);

    return () => {
      nextSocket.off("disconnect", handleDisconnect);
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("online", scheduleRecovery);
      nextSocket.off("connect_error", scheduleRecovery);
      nextSocket.off("connect", handleConnect);
      nextSocket.disconnect();
      setSocket(null);
    };
  }, [token]);

  const value = useMemo(() => ({ socket }), [socket]);

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket() {
  const value = useContext(SocketContext);
  if (!value) throw new Error("useSocket must be used inside SocketProvider");
  return value;
}
