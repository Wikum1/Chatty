import { type UploadKind } from "./api";
import { offlineKey, openOffline, sealOffline, vaultRequest, type Ciphertext, type OfflineAccount } from "./offline-vault";

export type QueuedMessage = {
  id: string;
  userId: number;
  chatId: number;
  createdAt: number;
  content: string;
  type: "TEXT" | "IMAGE" | "AUDIO" | "FILE";
  file?: File;
  kind?: UploadKind;
  attachmentId?: string;
  failure?: string;
};

const storeName = "messages";
let connection: Promise<IDBDatabase> | undefined;

function openQueue() {
  if (connection) return connection;
  connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("chatty-outbox", 2);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) request.result.createObjectStore(storeName, { keyPath: "id" }).createIndex("userId", "userId");
    };
    request.onblocked = () => reject(new Error("Close older Chatty tabs to upgrade the message queue."));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
  }).catch((error: unknown) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

async function runQueueRequest<T>(mode: IDBTransactionMode, callback: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openQueue();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = callback(transaction.objectStore(storeName));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? request.error ?? new Error("Message storage was interrupted"));
    transaction.onerror = () => reject(transaction.error ?? request.error ?? new Error("Message storage failed"));
  });
}

type SealedMessage = Ciphertext & { owner: number; id: string };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function scope(owner: number, id: string) {
  return `outbox:${owner}:${id}`;
}

async function encode({ file, ...message }: QueuedMessage) {
  const metadata = encoder.encode(JSON.stringify({
    ...message, file: file && { name: file.name, type: file.type, lastModified: file.lastModified }
  }));
  const payload = new Uint8Array(4 + metadata.byteLength + (file?.size ?? 0));
  new DataView(payload.buffer).setUint32(0, metadata.byteLength);
  payload.set(metadata, 4);
  if (file) payload.set(new Uint8Array(await file.arrayBuffer()), 4 + metadata.byteLength);
  return payload;
}

function decode(bytes: ArrayBuffer): QueuedMessage {
  const length = new DataView(bytes).getUint32(0);
  const { file, ...message } = JSON.parse(decoder.decode(new Uint8Array(bytes, 4, length)));
  return { ...message, file: file && new File([new Uint8Array(bytes, 4 + length)], file.name, file) };
}

export async function listQueuedMessages(account: OfflineAccount): Promise<QueuedMessage[]> {
  const key = offlineKey(account);
  if (!key) return [];
  const rows = await vaultRequest("queue", "readonly", (store) => store.index("owner").getAll(account.id)) as SealedMessage[];
  const messages: QueuedMessage[] = [];
  for (const row of rows) {
    if (offlineKey(account) !== key) return [];
    const message = decode(await openOffline(key, scope(account.id, row.id), row));
    if (message.userId !== account.id || message.id !== row.id) throw new Error("Invalid offline message.");
    messages.push(message);
  }
  return offlineKey(account) === key ? messages.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)) : [];
}

export async function saveQueuedMessage(message: QueuedMessage, token: string, migrate = false) {
  const account = { id: message.userId, token };
  const key = offlineKey(account);
  if (!key) throw new Error("Unlock offline storage to queue a message.");
  const sealed = { owner: account.id, id: message.id,
    ...await sealOffline(key, scope(account.id, message.id), await encode(message)) } satisfies SealedMessage;
  return vaultRequest("queue", "readwrite", (store) => {
    if (offlineKey(account) !== key) throw new DOMException("The account changed", "AbortError");
    return migrate ? store.add(sealed) : store.put(sealed);
  });
}

export function removeQueuedMessage(account: OfflineAccount, id: string) {
  return vaultRequest("queue", "readwrite", (store) => {
    if (!offlineKey(account)) throw new DOMException("The offline vault locked", "AbortError");
    return store.delete([account.id, id]);
  });
}

export function countLegacyQueue(owner: number) {
  return runQueueRequest("readonly", (store) => store.index("userId").count(owner));
}

export async function protectLegacyQueue() {
  await openQueue();
}

export async function migrateLegacyQueue(account: OfflineAccount) {
  const rows = await runQueueRequest("readonly", (store) => store.index("userId").getAll(account.id)) as QueuedMessage[];
  for (const row of rows) {
    if (row.userId !== account.id || !offlineKey(account)) throw new DOMException("The account changed", "AbortError");
    try {
      await saveQueuedMessage({ ...row, failure: "Recovered from this browser. Review before retrying." }, account.token, true);
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== "ConstraintError") throw error;
      const key = offlineKey(account);
      if (!key) throw new DOMException("The account changed", "AbortError");
      const existing: SealedMessage | undefined = await vaultRequest("queue", "readonly", (store) => store.get([account.id, row.id]));
      if (!existing) throw error;
      const migrated = decode(await openOffline(key, scope(account.id, row.id), existing));
      if (migrated.id !== row.id || migrated.userId !== account.id) throw error;
    }
    await runQueueRequest("readwrite", (store) => {
      if (!offlineKey(account)) throw new DOMException("The account changed", "AbortError");
      return store.delete(row.id);
    });
  }
}
