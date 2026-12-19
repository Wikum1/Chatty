import type { Chat, Message, User } from "./types";
import { offlineKey, openOffline, sealOffline, type OfflineAccount } from "./offline-vault";

type Kind = "identity" | "chats" | "history" | "draft" | "media" | "unreadableDraft" | "assistant";
type Sealed = { owner: number; kind: Kind; id: number; saved: number; iv: Uint8Array<ArrayBuffer>; bytes: ArrayBuffer;
  mime?: string; chatId?: number; format?: 1 };
type Account = OfflineAccount;
type HistorySnapshot = { messages: Message[]; saved: number };
const storeName = "records";
const historyLimit = 120;
const chatLimit = 50;
const mediaLimit = 32 * 1024 * 1024;
export const perMediaLimit = 5 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
let database: Promise<IDBDatabase> | undefined;
const writes = new Map<string, Promise<void>>();

function inOrder(scope: string, action: () => Promise<void>) {
  const pending = (writes.get(scope) ?? Promise.resolve()).catch(() => {}).then(action).finally(() => {
    if (writes.get(scope) === pending) writes.delete(scope);
  });
  writes.set(scope, pending);
  return pending;
}

function open() {
  if (database) return database;
  database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("chatty-offline", 3);
    request.onupgradeneeded = (event) => {
      const store = event.oldVersion === 0 ? request.result.createObjectStore(storeName, { keyPath: ["owner", "kind", "id"] })
        : request.transaction!.objectStore(storeName);
      if (!store.indexNames.contains("ownerAndKind")) store.createIndex("ownerAndKind", ["owner", "kind"]);
      if (!store.indexNames.contains("ownerKindTime")) store.createIndex("ownerKindTime", ["owner", "kind", "saved", "id"]);
      if (!store.indexNames.contains("ownerMedia")) store.createIndex("ownerMedia", ["owner", "chatId", "id"]);
      if (event.oldVersion > 0) {
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          const record = row.value as Sealed;
          if (record.format !== 1 && record.kind !== "draft") row.delete();
          row.continue();
        };
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Close older Chatty tabs to upgrade offline storage."));
  }).catch((error) => { database = undefined; throw error; });
  return database;
}

function scope(owner: number, kind: Kind, id: number, chatId?: number, mime?: string) {
  return [owner, kind, id, chatId ?? "", mime ?? ""].join(":");
}

function active(account: Account) {
  return !!offlineKey(account);
}

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = action(transaction.objectStore(storeName));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error ?? new Error("Could not access offline data"));
  });
}

async function save(account: Account, kind: Kind, id: number, payload: BufferSource, options?: {
  mime?: string; chatId?: number; signal?: AbortSignal;
}) {
  const { mime, chatId, signal } = options ?? {};
  const key = offlineKey(account);
  const userContent = kind === "draft" || kind === "assistant";
  const allowed = () => key && offlineKey(account) === key && !signal?.aborted &&
    (userContent || kind === "identity" || offlineEnabled(account.id));
  if (!key || !allowed()) {
    if (userContent) throw new Error("Unlock offline storage to save this content on this device.");
    return;
  }
  const encrypted = await sealOffline(key, scope(account.id, kind, id, chatId, mime), payload);
  await transact("readwrite", (store) => {
    if (!allowed()) {
      if (userContent) throw new DOMException("The offline vault locked", "AbortError");
      return store.get([account.id, kind, id]);
    }
    return store.put({ owner: account.id, kind, id, saved: Date.now(), ...encrypted, mime, chatId, format: 1 } satisfies Sealed);
  });
}

async function read(account: Account, kind: Kind, id: number) {
  const key = offlineKey(account);
  if (!key) return;
  const record = await transact("readonly", (store) => store.get([account.id, kind, id])) as Sealed | undefined;
  if (record?.format !== 1 || offlineKey(account) !== key) return;
  const bytes = await openOffline(key, scope(account.id, kind, id, record.chatId, record.mime), record);
  if (offlineKey(account) === key) return { bytes, mime: record.mime, saved: record.saved };
}

function saveJson(account: Account, kind: Kind, id: number, value: unknown, signal?: AbortSignal) {
  return save(account, kind, id, encoder.encode(JSON.stringify(value)), { signal });
}

async function readJson<T>(account: Account, kind: Kind, id: number): Promise<T | undefined> {
  const row = await read(account, kind, id);
  return row ? JSON.parse(decoder.decode(row.bytes)) as T : undefined;
}

async function remove(owner: number, kinds: Kind[], keep?: (record: { id: number; chatId?: number }) => boolean) {
  const db = await open();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    const store = transaction.objectStore(storeName);
    const last = Number.MAX_SAFE_INTEGER;
    for (const kind of kinds) {
      const byChat = kind === "media" && !!keep;
      const cursor = byChat
        ? store.index("ownerMedia").openKeyCursor(IDBKeyRange.bound([owner, 0, 0], [owner, last, last]))
        : keep
          ? store.index("ownerKindTime").openKeyCursor(IDBKeyRange.bound([owner, kind, 0, 0], [owner, kind, last, last]), "prev")
          : store.index("ownerAndKind").openKeyCursor(IDBKeyRange.only([owner, kind]));
      cursor.onsuccess = () => {
        const item = cursor.result;
        if (!item) return;
        const id = Number((item.primaryKey as [number, Kind, number])[2]);
        const chatId = byChat ? Number((item.key as [number, number, number])[1]) : undefined;
        if (!keep?.({ id, chatId })) store.delete(item.primaryKey);
        item.continue();
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear offline data"));
  });
}

function collect(owner: number, kind: Kind) {
  return transact("readonly", (store) => store.index("ownerAndKind").getAll(IDBKeyRange.only([owner, kind]))) as Promise<Sealed[]>;
}

const legacyTokenKey = "chatty_token";

function legacyTokenOwner(token: string) {
  try {
    const claims = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return Number.isSafeInteger(claims.userId) && claims.userId > 0 ? Number(claims.userId) : undefined;
  } catch { return undefined; }
}

function legacyDraftKeys(owner: number) {
  const prefix = `chatty:draft:${owner}:`;
  return Object.keys(localStorage).filter((name) => name.startsWith(prefix) && /^[1-9]\d*$/.test(name.slice(prefix.length)));
}

export async function retireLegacySession() {
  const token = localStorage.getItem(legacyTokenKey);
  if (!token) return;
  const owner = legacyTokenOwner(token);
  if (owner && (await collect(owner, "draft")).some((row) => row.format !== 1)) return;
  if (localStorage.getItem(legacyTokenKey) === token) localStorage.removeItem(legacyTokenKey);
}

export async function countLegacyDrafts(owner: number) {
  return (await collect(owner, "draft")).filter((row) => row.format !== 1).length + legacyDraftKeys(owner).length;
}

export function restoreAssistantHistory(account: Account) {
  return readJson<unknown>(account, "assistant", 0);
}

export function saveAssistantHistory(account: Account, turns: unknown[]) {
  return saveJson(account, "assistant", 0, turns);
}

export async function migrateLegacyAssistant(account: Account) {
  const name = `chatty:assistant:${account.id}`;
  const snapshot = localStorage.getItem(name);
  if (snapshot === null) return;
  const turns: unknown = JSON.parse(snapshot);
  if (!Array.isArray(turns)) throw new Error("The previous assistant history could not be recovered.");
  const current = await restoreAssistantHistory(account);
  if (!Array.isArray(current)) await saveAssistantHistory(account, turns);
  else if (JSON.stringify(current) !== JSON.stringify(turns)) {
    const combined = new Map([...turns, ...current].map((turn) => [JSON.stringify(turn), turn]));
    await saveAssistantHistory(account, [...combined.values()]);
  }
  if (active(account) && localStorage.getItem(name) === snapshot) localStorage.removeItem(name);
}

export async function migrateLegacyDrafts(account: Account) {
  const token = localStorage.getItem(legacyTokenKey);
  const rows = (await collect(account.id, "draft")).filter((row) => row.format !== 1);
  let unresolved = (await collect(account.id, "unreadableDraft")).length;
  const unreadable: Sealed[] = [];
  if (rows.length && token && legacyTokenOwner(token) === account.id) {
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode("chatty-local-offline-v1:" + token));
    const recoveryKey = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["decrypt"]);
    for (const row of rows) {
      let value: string;
      try {
        const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv,
          additionalData: encoder.encode(scope(account.id, "draft", row.id, row.chatId, row.mime)) }, recoveryKey, row.bytes);
        value = JSON.parse(decoder.decode(bytes));
        if (typeof value !== "string") throw new Error("Invalid recovery draft");
      } catch {
        unreadable.push(row);
        continue;
      }
      await saveOfflineDraft(account, row.id, value);
    }
  } else {
    unreadable.push(...rows);
  }
  for (const row of unreadable) {
    await transact("readwrite", (store) => {
      if (!active(account)) throw new DOMException("The account changed", "AbortError");
      store.put({ ...row, kind: "unreadableDraft" } satisfies Sealed);
      return store.delete([account.id, "draft", row.id]);
    });
  }
  unresolved += unreadable.length;
  if (token && legacyTokenOwner(token) === account.id && localStorage.getItem(legacyTokenKey) === token) {
    localStorage.removeItem(legacyTokenKey);
  }

  for (const name of legacyDraftKeys(account.id)) {
    const text = localStorage.getItem(name);
    if (text === null) continue;
    const chatId = Number(name.split(":").at(-1));
    const current = await restoreOfflineDraft(account, chatId);
    const suffix = "\n\n[Recovered draft]\n" + text;
    if (!current || (current !== text && !current.endsWith(suffix))) {
      await saveOfflineDraft(account, chatId, current ? current + suffix : text);
    }
    if (active(account) && localStorage.getItem(name) === text) localStorage.removeItem(name);
  }
  return unresolved;
}

export const offlinePreferenceKey = (owner: number) => "chatty:offline:" + owner;
export const offlinePreferencesEvent = "chatty:offline-preferences";

export function offlineEnabled(owner: number) {
  try { return localStorage.getItem(offlinePreferenceKey(owner)) === "1"; }
  catch { return false; }
}

export async function setOfflineEnabled(account: Account, enabled: boolean) {
  if (!active(account)) return;
  if (enabled) localStorage.setItem(offlinePreferenceKey(account.id), "1");
  else localStorage.removeItem(offlinePreferenceKey(account.id));
  window.dispatchEvent(new Event(offlinePreferencesEvent));
  if (!enabled) await remove(account.id, ["chats", "history", "media"]);
}

export function clearOfflineHistory(owner: number) {
  return remove(owner, ["identity", "chats", "history", "media"]);
}

function cacheAllowed(account: Account) {
  return active(account) && offlineEnabled(account.id);
}

export function rememberIdentity(account: Account, user: User) {
  if (!active(account) || account.id !== user.id) return Promise.resolve();
  return saveJson(account, "identity", 0, { id: user.id, name: user.name, username: user.username, email: "", isOnline: false } satisfies User);
}

export async function restoreIdentity(account: Account) {
  const user = await readJson<User>(account, "identity", 0);
  return user?.id === account.id ? user : undefined;
}

function privateSnapshot(message: Message) {
  return !message.expiresAt && !message.deletedForEveryone;
}

export function rememberChats(account: Account, chats: Chat[]) {
  if (!cacheAllowed(account)) return Promise.resolve();
  const entries = chats.slice(0, chatLimit).map((chat) => ({
    ...chat, members: chat.members.map((member) => ({ ...member, user: { ...member.user, isOnline: false } })),
    latestMessage: chat.latestMessage && privateSnapshot(chat.latestMessage) ? chat.latestMessage : null
  }));
  return inOrder("chats:" + account.id, async () => {
    if (!cacheAllowed(account)) return;
    const accessible = new Set(chats.map((chat) => chat.id));
    await remove(account.id, ["history"], (record) => accessible.has(record.id));
    await remove(account.id, ["media"], (record) => !!record.chatId && accessible.has(record.chatId));
    await saveJson(account, "chats", 0, entries);
  });
}

export async function restoreChats(account: Account) {
  return cacheAllowed(account) ? (await readJson<Chat[]>(account, "chats", 0)) ?? [] : [];
}

export function rememberHistory(account: Account, chatId: number, messages: Message[], signal?: AbortSignal) {
  const visible = messages.filter(privateSnapshot);
  const history = visible.slice(-historyLimit);
  return inOrder("history:" + account.id + ":" + chatId, async () => {
    if (signal?.aborted || !cacheAllowed(account)) return;
    const available = new Set(visible.filter((message) => message.attachment || message.attachmentUrl).map((message) => message.id));
    const floor = messages[0]?.id ?? 0;
    await remove(account.id, ["media"], (record) => record.chatId !== chatId || record.id < floor || available.has(record.id));
    await saveJson(account, "history", chatId, { messages: history, saved: Date.now() } satisfies HistorySnapshot, signal);
    if (cacheAllowed(account)) {
      let retained = 0;
      await remove(account.id, ["history"], () => ++retained <= chatLimit);
    }
  });
}

export async function restoreHistory(account: Account, chatId: number) {
  if (!cacheAllowed(account)) return;
  return readJson<HistorySnapshot>(account, "history", chatId);
}

export function refreshCachedMessage(account: Account, message: Message) {
  const { chatId } = message;
  return inOrder("history:" + account.id + ":" + chatId, async () => {
    if (!cacheAllowed(account)) return;
    if (!privateSnapshot(message)) await forgetOfflineMedia(account.id, message.id);
    const snapshot = await restoreHistory(account, chatId);
    if (!snapshot) return;
    const original = snapshot.messages.find((row) => row.id === message.id);
    if (original && (original.syncVersion ?? 0) >= (message.syncVersion ?? 0) && privateSnapshot(message)) return;
    const rows = snapshot.messages.filter((item) => item.id !== message.id);
    if (privateSnapshot(message)) rows.push(message);
    await saveJson(account, "history", chatId, { messages: rows.sort((a, b) => a.id - b.id).slice(-historyLimit), saved: Date.now() });
  });
}

export function forgetChat(owner: number, chatId: number) {
  return inOrder("history:" + owner + ":" + chatId, async () => {
    await remove(owner, ["history"], (record) => record.id !== chatId);
    await remove(owner, ["media"], (record) => record.chatId !== chatId);
  });
}

export function saveOfflineDraft(account: Account, chatId: number, text: string) {
  return saveJson(account, "draft", chatId, text);
}

export async function restoreOfflineDraft(account: Account, chatId: number) {
  return readJson<string>(account, "draft", chatId);
}

export async function rememberOfflineMedia(account: Account, message: Message, blob: Blob) {
  if (!cacheAllowed(account) || !privateSnapshot(message) || blob.size <= 0 || blob.size > perMediaLimit) {
    throw new Error("This attachment cannot be saved offline.");
  }
  const records = await collect(account.id, "media");
  const kept = records.filter((record) => record.id !== message.id);
  kept.sort((a, b) => b.saved - a.saved);
  let left = mediaLimit - blob.size - 32;
  const recent = new Set<number>([message.id]);
  for (const existing of kept) {
    if (existing.bytes.byteLength > left) continue;
    recent.add(existing.id);
    left -= existing.bytes.byteLength;
  }
  await remove(account.id, ["media"], (record) => recent.has(record.id));
  if (!cacheAllowed(account)) throw new Error("Offline history is no longer enabled.");
  await save(account, "media", message.id, await blob.arrayBuffer(), { mime: blob.type, chatId: message.chatId });
}

export async function restoreOfflineMedia(account: Account, messageId: number) {
  if (!cacheAllowed(account)) return;
  const row = await read(account, "media", messageId);
  return row ? new Blob([row.bytes], { type: row.mime }) : undefined;
}

export function forgetOfflineMedia(owner: number, messageId: number) {
  return transact("readwrite", (store) => store.delete([owner, "media", messageId]));
}
