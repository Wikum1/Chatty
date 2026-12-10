"use client";

import { useEffect, useState } from "react";
import type { Socket } from "socket.io-client";
import { apiFetch } from "@/lib/api";
import type { ServiceStatus } from "@/components/admin/AdminDashboard";

export function useServiceStatus(userId: number | undefined, socket: Socket | null) {
  const [status, setStatus] = useState<ServiceStatus>();
  const [access, setAccess] = useState<{ userId: number; allowed: boolean }>();
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    let requestVersion = 0;
    function update(value: ServiceStatus) {
      requestVersion++;
      if (!controller.signal.aborted) setStatus(value);
    }
    function load() {
      const version = ++requestVersion;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
      void apiFetch<ServiceStatus>("/service-status", { signal }).then((value) => {
        if (version === requestVersion && !signal.aborted) setStatus(value);
      }).catch(() => {});
      void apiFetch<{ role: string | null }>("/admin/access", { signal }).then(({ role }) => {
        if (!signal.aborted) setAccess({ userId: userId!, allowed: role === "ADMIN" || role === "MODERATOR" });
      }).catch(() => {});
    }
    load();
    socket?.on("service_status", update);
    socket?.on("connect", load);
    window.addEventListener("focus", load);
    return () => {
      controller.abort();
      socket?.off("service_status", update);
      socket?.off("connect", load);
      window.removeEventListener("focus", load);
    };
  }, [socket, userId]);
  return { status, adminAccess: !!access?.allowed && access.userId === userId };
}
