import { apiFetch, ApiRequestError, getSessionId } from "./api";

export type PushPreferences = { messages: boolean; calls: boolean; previews: boolean };
export type PushSubscriptionRecord = PushPreferences & { id: string; endpointHash?: string };
export type PushDevice = { owner: number; id: string; needsSync?: boolean; sessionHash?: string;
  endpointHash?: string; preferences?: PushPreferences };
type PushSetup = { registration: ServiceWorkerRegistration; publicKey: string };
const store = "device";
const key = "active";
export const pushDeviceEvent = "chatty:push-device";

function openDeviceStore() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("chatty-push-device", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function deviceRequest<T>(mode: IDBTransactionMode, request: (device: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDeviceStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const reply = request(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(reply.result);
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? reply.error ?? new Error("Could not update push settings"));
    });
  } finally { db.close(); }
}

export function readPushDevice(): Promise<PushDevice | undefined> {
  return deviceRequest("readonly", (device) => device.get(key));
}

let queuedDeviceWork: Promise<unknown> = Promise.resolve();

export function withPushDeviceLock<T>(signal: AbortSignal, work: () => Promise<T>) {
  if (navigator.locks) return navigator.locks.request("chatty-push-device", { signal }, work);
  const next = queuedDeviceWork.then(() => { signal.throwIfAborted(); return work(); });
  queuedDeviceWork = next.catch(() => {});
  return next;
}

async function writePushDevice(device: PushDevice, token: string, previous?: PushDevice, announce = true) {
  const db = await openDeviceStore();
  try {
    const changed = await new Promise<boolean>((resolve, reject) => {
      const transaction = db.transaction(store, "readwrite");
      const records = transaction.objectStore(store);
      const request = records.get(key);
      let written = false;
      request.onsuccess = () => {
        const current = request.result as PushDevice | undefined;
        if (getSessionId() !== token || (previous && (current?.owner !== previous.owner || current.id !== previous.id))) {
          transaction.abort();
          return;
        }
        if (JSON.stringify(current) === JSON.stringify(device)) return;
        records.put(device, key);
        written = true;
      };
      transaction.oncomplete = () => resolve(written);
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new DOMException("The push device changed", "AbortError"));
    });
    if (changed && announce) window.dispatchEvent(new Event(pushDeviceEvent));
  } finally { db.close(); }
}

export async function clearPushDevice(owner: number, unsubscribe = true) {
  if (!window.indexedDB || !navigator.serviceWorker) return;
  const db = await openDeviceStore();
  let cleared = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(store, "readwrite");
      const records = transaction.objectStore(store);
      const pending = records.get(key);
      pending.onsuccess = () => {
        if ((pending.result as PushDevice | undefined)?.owner !== owner) return;
        records.delete(key);
        cleared = true;
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear push settings"));
    });
  } finally { db.close(); }
  if (!cleared) return;
  window.dispatchEvent(new Event(pushDeviceEvent));
  if (unsubscribe && navigator.onLine) {
    void navigator.serviceWorker.getRegistration().then((registration) => registration?.pushManager.getSubscription())
      .then((subscription) => subscription?.unsubscribe()).catch(() => {});
  }
}

export function pushApplicationKey(publicKey: string) {
  const base64 = publicKey.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (char) => char.charCodeAt(0));
}

export function matchingPushKey(subscription: PushSubscription | null, publicKey: string) {
  const browserKey = subscription?.options?.applicationServerKey;
  if (!browserKey) return false;
  const expected = pushApplicationKey(publicKey);
  const actual = new Uint8Array(browserKey);
  return actual.length === expected.length && actual.every((byte, index) => byte === expected[index]);
}

export async function endpointDigest(endpoint: string) {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function preferencesOf({ messages, calls, previews }: PushSubscriptionRecord): PushPreferences {
  return { messages, calls, previews };
}

export async function rememberPushSubscription(owner: number, token: string, record: PushSubscriptionRecord, previous?: PushDevice) {
  await writePushDevice({ owner, id: record.id, sessionHash: await endpointDigest(token), endpointHash: record.endpointHash,
    preferences: preferencesOf(record) }, token, previous);
}

export function putBrowserSubscription(
  subscription: PushSubscription,
  preferences: PushPreferences,
  signal: AbortSignal,
  replaceId?: string
) {
  const record = subscription.toJSON();
  return apiFetch<{ subscription: PushSubscriptionRecord }>("/push/subscriptions", {
    method: "POST",
    body: JSON.stringify({
      endpoint: record.endpoint,
      keys: record.keys,
      preferences,
      ...(replaceId ? { replaceId } : {})
    }),
    signal
  });
}

export async function syncPushDevice(userId: number, signal = AbortSignal.timeout(12000), setup?: PushSetup): Promise<PushSubscriptionRecord | null> {
  if (typeof window === "undefined" || !window.isSecureContext || !navigator.serviceWorker ||
    typeof PushManager === "undefined" || typeof Notification === "undefined" || !navigator.onLine) {
    return null;
  }
  const token = getSessionId();
  if (!token) return null;
  return withPushDeviceLock(signal, async () => {
    function checkSession() {
      signal.throwIfAborted();
      if (getSessionId() !== token) throw new DOMException("The account changed", "AbortError");
    }
    checkSession();
    const device = await readPushDevice();
    if (!device || device.owner !== userId) return null;
    const [{ publicKey }, worker] = setup ? [{ publicKey: setup.publicKey }, setup.registration] : await Promise.all([
      apiFetch<{ publicKey: string | null }>("/push/config", { signal }), navigator.serviceWorker.getRegistration()
    ]);
    if (!publicKey || !worker?.active) return null;
    const [{ subscriptions }, existing, sessionHash] = await Promise.all([
      apiFetch<{ subscriptions: PushSubscriptionRecord[] }>("/push/subscriptions", { signal }),
      worker.pushManager.getSubscription(), endpointDigest(token)
    ]);
    checkSession();
    const serverSub = subscriptions.find((entry) => entry.id === device.id);
    if (Notification.permission !== "granted") {
      if (serverSub) await apiFetch("/push/subscriptions/" + serverSub.id, { method: "DELETE", signal }).catch((cause) => {
        if (!(cause instanceof ApiRequestError && cause.status === 404)) throw cause;
      });
      checkSession();
      await clearPushDevice(userId, false);
      await existing?.unsubscribe();
      return null;
    }

    const preferences = serverSub ? preferencesOf(serverSub) : device.preferences;
    if (!preferences) return null;
    const endpointHash = serverSub?.endpointHash ?? device.endpointHash;
    const browserHash = existing ? await endpointDigest(existing.endpoint) : undefined;
    const replaceEndpoint = !existing || !matchingPushKey(existing, publicKey) ||
      (!serverSub && device.sessionHash === sessionHash && (!endpointHash || browserHash === endpointHash));
    if (serverSub && !replaceEndpoint && !device.needsSync && browserHash === endpointHash) {
      // Backfill recovery data for browsers enrolled before preference snapshots were stored.
      checkSession();
      await rememberPushSubscription(userId, token, serverSub, device);
      return serverSub;
    }

    checkSession();
    await writePushDevice({ owner: userId, id: device.id, sessionHash, endpointHash, preferences, needsSync: true }, token, device, false);
    checkSession();
    if (replaceEndpoint && existing) await existing.unsubscribe();
    checkSession();
    const current = replaceEndpoint ? await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushApplicationKey(publicKey) }) : existing;
    if (!serverSub && replaceEndpoint && endpointHash && await endpointDigest(current.endpoint) === endpointHash) {
      throw new Error("The browser returned the expired push subscription. Try again after reconnecting.");
    }
    checkSession();
    const { subscription: saved } = await putBrowserSubscription(current, preferences, signal, device.id);
    checkSession();
    await rememberPushSubscription(userId, token, saved, device);
    return saved;
  });
}
