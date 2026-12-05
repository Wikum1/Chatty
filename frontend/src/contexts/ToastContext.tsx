"use client";

import { CheckCircle2, CircleAlert, Info, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

type Tone = "error" | "success" | "info";
type Toast = { id: number; text: string; tone: Tone };
const Context = createContext<((text: string, tone?: Tone) => void) | null>(null);

function ToastItem({ toast, dismiss }: { toast: Toast; dismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => dismiss(toast.id), toast.tone === "error" ? 8500 : 5200);
    return () => clearTimeout(timer);
  }, [toast, dismiss, paused]);
  const Icon = toast.tone === "error" ? CircleAlert : toast.tone === "success" ? CheckCircle2 : Info;
  return <div className="toast" data-tone={toast.tone} onMouseEnter={() => setPaused(true)}
    onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
    <span role={toast.tone === "error" ? "alert" : "status"}><Icon size={18} aria-hidden="true" />{toast.text}</span>
    <button type="button" className="icon-button" aria-label="Dismiss notification" onClick={() => dismiss(toast.id)}><X size={16} /></button>
  </div>;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);
  const push = useCallback((text: string, tone: Tone = "info") => {
    if (!text) return;
    const toast = { id: ++nextId.current, text, tone };
    setToasts((current) => [...current.filter((entry) => entry.text !== text).slice(-2), toast]);
  }, []);
  const dismiss = useCallback((id: number) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);
  return <Context.Provider value={push}>
    {children}
    <div className="toast-stack" aria-label="Notifications">{toasts.map((toast) => <ToastItem key={toast.id} toast={toast} dismiss={dismiss} />)}</div>
  </Context.Provider>;
}

export function useToast() {
  const push = useContext(Context);
  if (!push) throw new Error("ToastProvider is required");
  return push;
}
