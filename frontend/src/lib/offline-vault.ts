import { getSessionId } from "./api";

export type OfflineAccount = { id: number; token: string };
type Vault = { owner: number; salt: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer>; wrapped: ArrayBuffer };
export type Ciphertext = { iv: Uint8Array<ArrayBuffer>; bytes: ArrayBuffer };
const encoder = new TextEncoder();
const iterations = 600_000;
const algorithm = { name: "AES-GCM", length: 256 };
const keyUses: KeyUsage[] = ["encrypt", "decrypt"];
let database: Promise<IDBDatabase> | undefined;
let unlocked: { owner: number; key: CryptoKey } | undefined;

async function open() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("chatty-offline-vault", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("keys", { keyPath: "owner" });
      request.result.createObjectStore("queue", { keyPath: ["owner", "id"] }).createIndex("owner", "owner");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => { database = undefined; throw error; });
}

export async function vaultRequest<T>(name: "keys" | "queue", mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(name, mode);
    const request = action(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error ?? new Error("Could not access offline storage."));
  });
}

function readVault(owner: number): Promise<Vault | undefined> {
  return vaultRequest("keys", "readonly", (store) => store.get(owner));
}

export async function hasVault(owner: number) {
  return Boolean(await readVault(owner));
}

async function wrappingKey(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, algorithm, false,
    ["wrapKey", "unwrapKey"]);
}

function wrappingParameters(owner: number, iv: Uint8Array<ArrayBuffer>) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(`chatty/offline-key/v1:${owner}`) };
}

export async function unlockVault(owner: number, passphrase: string, create: boolean, canCreate = () => true) {
  const existing = await readVault(owner);
  if (existing) {
    try {
      return await crypto.subtle.unwrapKey("raw", existing.wrapped, await wrappingKey(passphrase, existing.salt),
        wrappingParameters(owner, existing.iv), algorithm, false, keyUses);
    } catch {
      throw new Error("Could not unlock offline storage. Check your offline passphrase.");
    }
  }
  if (!create) throw new Error("This account has no offline storage on this device.");
  if (passphrase.length < 12 || passphrase.length > 256) {
    throw new Error("Choose an offline passphrase between 12 and 256 characters.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapping = await wrappingKey(passphrase, salt);
  const key = await crypto.subtle.generateKey(algorithm, true, keyUses);
  const parameters = wrappingParameters(owner, iv);
  const wrapped = await crypto.subtle.wrapKey("raw", key, wrapping, parameters);
  await vaultRequest("keys", "readwrite", (store) => {
    if (!canCreate()) throw new DOMException("The account changed", "AbortError");
    return store.add({ owner, salt, iv, wrapped } satisfies Vault);
  });
  return crypto.subtle.unwrapKey("raw", wrapped, wrapping, parameters, algorithm, false, keyUses);
}

export function useVaultKey(owner: number, key: CryptoKey) {
  unlocked = { owner, key };
}

export function lockVault() {
  unlocked = undefined;
}

export function offlineKey(account: OfflineAccount) {
  if (getSessionId() === account.token && unlocked?.owner === account.id) return unlocked.key;
}

function recordParameters(iv: Uint8Array<ArrayBuffer>, scope: string) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode("chatty/offline-record/v1:" + scope) };
}

export async function sealOffline(key: CryptoKey, scope: string, payload: BufferSource): Promise<Ciphertext> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, bytes: await crypto.subtle.encrypt(recordParameters(iv, scope), key, payload) };
}

export function openOffline(key: CryptoKey, scope: string, { iv, bytes }: Ciphertext) {
  return crypto.subtle.decrypt(recordParameters(iv, scope), key, bytes);
}
