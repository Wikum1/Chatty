"use client";

import { useEffect, useRef, useState } from "react";
import { ApiRequestError, apiFetch, getSessionId } from "@/lib/api";
import {
  clearPushDevice,
  pushApplicationKey,
  pushDeviceEvent,
  putBrowserSubscription,
  readPushDevice,
  rememberPushSubscription,
  syncPushDevice,
  withPushDeviceLock,
  type PushPreferences,
  type PushSubscriptionRecord
} from "@/lib/push-device";

const defaults: PushPreferences = { messages: true, calls: true, previews: false };
type Setup = { registration: ServiceWorkerRegistration; publicKey: string };

export function PushNotificationSettings({ userId }: { userId: number }) {
  const [setup, setSetup] = useState<Setup>();
  const [subscription, setSubscription] = useState<PushSubscriptionRecord>();
  const [deviceId, setDeviceId] = useState<string>();
  const [preferences, setPreferences] = useState(defaults);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [revision, setRevision] = useState(0);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    const onWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === "CHATTY_PUSH_SUBSCRIPTION_CHANGED") refresh();
    };
    window.addEventListener(pushDeviceEvent, refresh);
    navigator.serviceWorker?.addEventListener("message", onWorkerMessage);
    return () => {
      window.removeEventListener(pushDeviceEvent, refresh);
      navigator.serviceWorker?.removeEventListener("message", onWorkerMessage);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      if (!window.isSecureContext || !navigator.serviceWorker || typeof PushManager === "undefined" || typeof Notification === "undefined") {
        setNotice("Push notifications require a compatible browser. On iPhone and iPad, open the installed Chatty app.");
        setReady(true);
        return;
      }
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
        const [{ publicKey }, worker] = await Promise.all([
          apiFetch<{ publicKey: string | null }>("/push/config", { signal }),
          navigator.serviceWorker.getRegistration()
        ]);
        if (signal.aborted) return;
        if (!publicKey || !worker?.active) {
          setNotice(publicKey ? "The notification worker is starting. Reopen settings in a moment." : "Web Push is unavailable on this server.");
          return;
        }
        const device = await readPushDevice();
        if (signal.aborted) return;
        setDeviceId(device?.owner === userId ? device.id : undefined);
        setSetup({ registration: worker, publicKey });
        const activeSub = await syncPushDevice(userId, signal, { registration: worker, publicKey });
        const currentDevice = await readPushDevice();
        if (signal.aborted) return;
        setDeviceId(currentDevice?.owner === userId ? currentDevice.id : undefined);
        if (activeSub) {
          setSubscription(activeSub);
          setPreferences({ messages: activeSub.messages, calls: activeSub.calls, previews: activeSub.previews });
        } else {
          setSubscription(undefined);
          setPreferences(defaults);
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load browser push settings.");
      } finally {
        if (!controller.signal.aborted) setReady(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [userId, revision]);

  async function run(action: (signal: AbortSignal, token: string) => Promise<void>) {
    const token = getSessionId();
    if (!token || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    try {
      await withPushDeviceLock(signal, async () => {
        signal.throwIfAborted();
        if (getSessionId() !== token) throw new DOMException("The account changed", "AbortError");
        await action(signal, token);
      });
    }
    catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not update browser push."); }
    finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function enable() {
    if (!setup) return;
    const { publicKey, registration } = setup;
    // Request permission during the click, before waiting for a lock held by another tab.
    const permission = Notification.permission === "default" ? Notification.requestPermission().catch(() => Notification.permission) :
      Promise.resolve(Notification.permission);
    void run(async (signal, token) => {
      await permission;
      signal.throwIfAborted();
      if (getSessionId() !== token) throw new DOMException("The account changed", "AbortError");
      if (Notification.permission !== "granted") {
        throw Error("Allow notifications for Chatty in your browser settings first.");
      }
      const existing = await registration.pushManager.getSubscription();
      if (existing) await existing.unsubscribe();
      signal.throwIfAborted();
      const device = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushApplicationKey(publicKey) });
      try {
        signal.throwIfAborted();
        const { subscription: saved } = await putBrowserSubscription(device, defaults, signal);
        signal.throwIfAborted();
        if (getSessionId() !== token) throw new DOMException("The account changed", "AbortError");
        await rememberPushSubscription(userId, token, saved);
        setDeviceId(saved.id);
        setSubscription(saved);
        setPreferences(defaults);
        setNotice("Push notifications enabled for this browser.");
      } catch (cause) {
        void device.unsubscribe().catch(() => {});
        throw cause;
      }
    });
  }

  function save() {
    if (!subscription) return;
    const { messages, calls, previews } = preferences;
    void run(async (signal, token) => {
      const device = await readPushDevice();
      if (device?.owner !== userId || getSessionId() !== token) return;
      const { subscription: updated } = await apiFetch<{ subscription: PushSubscriptionRecord }>("/push/subscriptions/" + device.id, {
        method: "PATCH", signal, body: JSON.stringify({ messages, calls, previews })
      });
      await rememberPushSubscription(userId, token, updated, device);
      setSubscription(updated);
      setNotice("Push preferences saved.");
    });
  }

  function disable() {
    void run(async (signal, token) => {
      const current = await readPushDevice();
      if (getSessionId() !== token) return;
      if (current?.owner === userId) {
        await apiFetch("/push/subscriptions/" + current.id, { method: "DELETE", signal }).catch((cause) => {
          if (!(cause instanceof ApiRequestError && cause.status === 404)) throw cause;
        });
      }
      if (getSessionId() !== token) return;
      await clearPushDevice(userId, false);
      setSubscription(undefined);
      setDeviceId(undefined);
      setPreferences(defaults);
      const active = await setup?.registration.pushManager.getSubscription();
      await Promise.allSettled([active?.unsubscribe()]);
      setNotice("Push notifications turned off for this browser.");
    });
  }

  const changed = subscription && (subscription.messages !== preferences.messages || subscription.calls !== preferences.calls ||
    subscription.previews !== preferences.previews);
  return <div className="feature-entry">
    <strong>Push notifications</strong>
    {!ready && <p className="muted text-sm" role="status">Checking push availability…</p>}
    {ready && setup && !subscription && <button type="button" className="btn-secondary justify-self-start" disabled={busy}
      onClick={enable}>Enable push on this browser</button>}
    {ready && !subscription && deviceId && <button type="button" className="btn-secondary justify-self-start" disabled={busy}
      onClick={disable}>Turn off push</button>}
    {subscription && <>
      <label className="setting-check"><input type="checkbox" checked={preferences.messages} disabled={busy}
        onChange={(event) => setPreferences({ ...preferences, messages: event.target.checked })} /> New messages</label>
      <label className="setting-check"><input type="checkbox" checked={preferences.calls} disabled={busy}
        onChange={(event) => setPreferences({ ...preferences, calls: event.target.checked })} /> Incoming calls</label>
      <label className="setting-check"><input type="checkbox" checked={preferences.previews} disabled={busy}
        onChange={(event) => setPreferences({ ...preferences, previews: event.target.checked })} /> Include message text in previews</label>
      <div className="dialog-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={disable}>Turn off push</button>
        <button type="button" className="btn-primary" disabled={busy || !changed} onClick={save}>Save push preferences</button>
      </div>
    </>}
    {notice && <p className="muted text-sm" role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
