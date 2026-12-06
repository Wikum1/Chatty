"use client";

import { useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";
import type { CallingView } from "@/lib/calling";
import { useToast } from "@/contexts/ToastContext";
import { CallSession } from "./call-session";

export function useCalling(socket: Socket | null, userId?: number) {
  const [view, setView] = useState<CallingView | null>(null);
  const session = useRef<CallSession | null>(null);
  const notify = useToast();

  useEffect(() => {
    if (!socket || !userId) return;
    const current = new CallSession(socket, setView, notify);
    session.current = current;
    return () => {
      current.dispose();
      if (session.current === current) session.current = null;
    };
  }, [socket, userId, notify]);

  return { view, session };
}
