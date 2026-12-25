import { setSessionId } from "../src/lib/api";
import { countLegacyQueue, listQueuedMessages, migrateLegacyQueue, removeQueuedMessage, saveQueuedMessage } from "../src/lib/messageQueue";
import { migrateLegacyDrafts, rememberHistory, rememberIdentity, rememberOfflineMedia, restoreHistory, restoreIdentity,
  restoreOfflineDraft, restoreOfflineMedia, retireLegacySession, setOfflineEnabled } from "../src/lib/offline-store";
import { lockVault, openOffline, sealOffline, setVaultKey, unlockVault, vaultRequest } from "../src/lib/offline-vault";
import type { Message } from "../src/lib/types";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function rejected(run: () => Promise<unknown>, message: string) {
  try { await run(); } catch { return; }
  throw new Error(message);
}

function oldRecord(dbName: string, version: number, storeName: string, config: IDBObjectStoreParameters, row: object) {
  return new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(dbName, version);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore(storeName, config);
      if (dbName === "chatty-outbox") store.createIndex("userId", "userId");
      else store.createIndex("ownerAndKind", ["owner", "kind"]);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(row);
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  });
}

async function runOfflineVaultScenario() {
  const account = { id: 17, token: "a".repeat(64) };
  const other = { id: 19, token: "b".repeat(64) };
  const phrase = "test offline passphrase";
  const encoder = new TextEncoder();
  const draft = "Legacy draft contents";
  const body = "Unsent text and file";
  const queueId = crypto.randomUUID();
  const legacyToken = "fixture." + btoa(JSON.stringify({ userId: account.id, exp: 1 })) + ".retired";
  const legacyDigest = await crypto.subtle.digest("SHA-256", encoder.encode("chatty-local-offline-v1:" + legacyToken));
  const legacyKey = await crypto.subtle.importKey("raw", legacyDigest, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode("17:draft:42::") },
    legacyKey, encoder.encode(JSON.stringify(draft)));
  localStorage.setItem("chatty_token", legacyToken);
  localStorage.setItem("chatty:draft:17:42", "Newer plaintext fallback draft");
  await oldRecord("chatty-offline", 2, "records", { keyPath: ["owner", "kind", "id"] },
    { owner: account.id, kind: "draft", id: 42, saved: 1, iv, bytes });
  await oldRecord("chatty-outbox", 1, "messages", { keyPath: "id" },
    { userId: account.id, id: queueId, chatId: 42, createdAt: 1, content: body,
      type: "FILE", file: new File(["Offline attachment bytes"], "fixture.txt", { type: "text/plain" }), kind: "document" });
  await retireLegacySession();
  check(localStorage.getItem("chatty_token") === legacyToken, "Migration must remain recoverable before unlock");
  setSessionId(account.token);
  const key = await unlockVault(account.id, phrase, true);
  check(!key.extractable, "Unlocked data key must be nonextractable");
  setVaultKey(account.id, key);
  check((await listQueuedMessages(account)).length === 0, "Legacy queue must never be read by automatic sync");
  check(await countLegacyQueue(account.id) === 1, "Legacy source must remain before migration");
  await migrateLegacyQueue(account);
  await migrateLegacyQueue(account);
  check(await migrateLegacyDrafts(account) === 0, "Valid legacy draft should migrate");
  check(await countLegacyQueue(account.id) === 0, "Migrated plaintext queue must be cleared");
  check(!localStorage.getItem("chatty_token") && !localStorage.getItem("chatty:draft:17:42"), "Migration must remove old credentials and plaintext drafts");
  const restoredDraft = await restoreOfflineDraft(account, 42);
  check(restoredDraft?.includes(draft) && restoredDraft.includes("Newer plaintext fallback"), "Both versions of a legacy draft must survive");
  const entries = await listQueuedMessages(account);
  check(entries.length === 1 && entries[0].failure && entries[0].content === body, "Migrated messages must wait for explicit review");
  check(await entries[0].file?.text() === "Offline attachment bytes", "The original unsent file must survive");
  const raw = await vaultRequest("queue", "readonly", (store) => store.get([account.id, queueId]));
  check(Object.keys(raw).sort().join(",") === "bytes,id,iv,owner", "Queue must contain ciphertext and its index only");
  const samePlaintext = encoder.encode(body);
  const first = await sealOffline(key, "test", samePlaintext);
  const second = await sealOffline(key, "test", samePlaintext);
  check(first.iv.some((value, index) => value !== second.iv[index]), "AES-GCM must use fresh IVs");
  await rejected(() => openOffline(key, "another scope", first), "Ciphertext must be bound to its record scope");
  new Uint8Array(first.bytes)[0] ^= 1;
  await rejected(() => openOffline(key, "test", first), "Ciphertext modification must be rejected");

  await setOfflineEnabled(account, true);
  await rememberIdentity(account, { id: account.id, name: "Offline fixture", email: "", isOnline: false });
  const message = { id: 123, chatId: 42, content: "Cached history", attachmentUrl: "/api/media/messages/123" } as Message;
  await rememberHistory(account, 42, [message]);
  await rememberOfflineMedia(account, message, new Blob(["Cached attachment"], { type: "text/plain" }));
  lockVault();
  check(!(await restoreHistory(account, 42)) && !(await restoreOfflineMedia(account, 123)), "A locked vault must not return data");
  await rejected(() => unlockVault(account.id, "incorrect passphrase", false), "Wrong passphrases must fail");

  setSessionId(other.token);
  setVaultKey(other.id, await unlockVault(other.id, phrase, true));
  check(!await restoreOfflineDraft(account, 42), "Changing accounts must lock the first owner's draft");
  check((await listQueuedMessages(other)).length === 0, "The second account must not see the first account queue");
  await rejected(() => removeQueuedMessage({ id: account.id, token: other.token }, queueId), "The second account must not delete the first account queue");
  await rejected(() => saveQueuedMessage(entries[0], other.token), "The second account must not update the first account queue");
  const recovered = { id: account.id, token: crypto.randomUUID() };
  setSessionId(recovered.token);
  setVaultKey(recovered.id, await unlockVault(recovered.id, phrase, false));
  check((await restoreIdentity(recovered))?.id === account.id, "Offline identity must survive reauthentication independently of the cookie");
  check((await restoreHistory(recovered, 42))?.messages[0].content === message.content, "Encrypted history must reopen offline");
  check(await (await restoreOfflineMedia(recovered, 123))?.text() === "Cached attachment", "Cached attachment must reopen offline");
  check((await listQueuedMessages(recovered))[0]?.id === queueId, "Offline unlock must preserve the original idempotency key");
  return "verified";
}

Object.assign(window, { runOfflineVaultScenario });
