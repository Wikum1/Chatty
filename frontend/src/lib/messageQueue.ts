import { getToken, type UploadKind } from "./api";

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
    const request = indexedDB.open("chatty-outbox", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName, { keyPath: "id" }).createIndex("userId", "userId");
    };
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

export async function listQueuedMessages(userId: number): Promise<QueuedMessage[]> {
  const rows = await runQueueRequest("readonly", (store) => store.index("userId").getAll(userId)) as QueuedMessage[];
  return rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function saveQueuedMessage(message: QueuedMessage, token: string) {
  return runQueueRequest("readwrite", (store) => {
    if (getToken() !== token) {
      store.transaction.abort();
      throw new DOMException("The account changed", "AbortError");
    }
    return store.put(message);
  });
}

export function removeQueuedMessage(id: string) {
  return runQueueRequest("readwrite", (store) => store.delete(id));
}

export async function clearQueuedMessages(userId: number) {
  const db = await openQueue();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    const cursor = transaction.objectStore(storeName).index("userId").openCursor(IDBKeyRange.only(userId));
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (row) { row.delete(); row.continue(); }
    };
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear the message queue"));
  });
}
