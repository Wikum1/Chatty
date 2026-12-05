"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { io, Socket } from "socket.io-client";
import { apiFetch } from "@/lib/api";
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
      auth: { token }
    });
    function checkSession() {
      void apiFetch("/auth/me").catch(() => {});
    }
    function handleDisconnect(reason: Socket.DisconnectReason) {
      if (reason === "io server disconnect") checkSession();
    }
    nextSocket.on("disconnect", handleDisconnect);
    nextSocket.on("connect_error", checkSession);

    setSocket(nextSocket);

    return () => {
      nextSocket.off("disconnect", handleDisconnect);
      nextSocket.off("connect_error", checkSession);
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
