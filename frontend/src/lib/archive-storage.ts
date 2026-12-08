export type SavedArchive = { id: string; account: string; storedAt: number; ciphertext: Blob };
const storeName = "archives";

function openArchives() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("chatty-encrypted-chat-archives", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "id" }).createIndex("account", "account");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error("Close other tabs and retry opening archives."));
  });
}

async function archivesRequest<T>(mode: IDBTransactionMode, useStore: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await openArchives();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = useStore(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? Error("Archive storage was interrupted."));
      transaction.onerror = () => reject(transaction.error ?? Error("Unable to read or update archives."));
    });
  } finally { database.close(); }
}

export function getSavedArchives(account: string) {
  return archivesRequest<SavedArchive[]>("readonly", (store) => store.index("account").getAll(account));
}

export async function saveRestoredArchive(account: string, ciphertext: Blob) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await ciphertext.arrayBuffer()));
  const id = account + ":" + Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  await archivesRequest("readwrite", (store) => store.put({ id, account, storedAt: Date.now(), ciphertext }));
  return id;
}

export async function deleteSavedArchive(account: string, id: string) {
  const saved = await getSavedArchives(account);
  if (saved.some((entry) => entry.id === id)) await archivesRequest("readwrite", (store) => store.delete(id));
}
