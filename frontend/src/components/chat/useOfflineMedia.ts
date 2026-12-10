import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { forgetOfflineMedia, perMediaLimit, rememberOfflineMedia, restoreOfflineMedia } from "@/lib/offline-store";
import type { Message } from "@/lib/types";

export function useOfflineMedia(message: Message, source: string | null, online: boolean) {
  const { offlineHistory, token, user, mediaReady } = useAuth();
  const [cached, setCached] = useState<{ id: number; token: string; url: string }>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const owner = user?.id;
  const id = message.id;
  const length = message.attachment?.size;
  const type = message.attachment?.mimeType;
  const supported = !!(type && !type.includes("svg") &&
    /^(?:image\/|audio\/|video\/|application\/pdf$|text\/plain$)/.test(type));
  const allowed = !!(offlineHistory && token && owner && source && supported && length && length <= perMediaLimit &&
    !message.deletedForEveryone && !message.expiresAt);
  const available = allowed && cached?.id === id && cached?.token === token ? cached.url : null;

  useEffect(() => {
    if (!allowed || !owner || !token) return;
    let released = false;
    let url: string | undefined;
    void restoreOfflineMedia({ id: owner, token }, id).then((blob) => {
      if (released) return;
      if (blob) {
        url = URL.createObjectURL(blob);
        setCached({ id, token, url });
      } else setCached(undefined);
    }).catch(() => {});
    return () => {
      released = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [allowed, owner, id, token, revision]);

  useEffect(() => {
    setBusy(false);
    setError(false);
    return () => pending.current?.abort();
  }, [id, token, allowed]);

  async function toggle() {
    if (!allowed || !owner || !token || !source || pending.current || (!available && (!online || !mediaReady))) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(false);
    try {
      if (available) await forgetOfflineMedia(owner, id);
      else {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
        const response = await fetch(source, { credentials: "same-origin", cache: "no-store", signal });
        const responseType = response.headers.get("Content-Type")?.split(";")[0];
        if (response.status !== 200 || responseType !== type || Number(response.headers.get("Content-Length")) > perMediaLimit) {
          throw Error("Could not save the attachment.");
        }
        const blob = await response.blob();
        signal.throwIfAborted();
        await rememberOfflineMedia({ id: owner, token }, message, new Blob([blob], { type: responseType }));
      }
      if (!controller.signal.aborted) {
        setCached(undefined);
        setRevision((value) => value + 1);
      }
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return { available, allowed, canSave: online && mediaReady, busy, error, toggle };
}
