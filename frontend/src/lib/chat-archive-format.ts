export const archiveMaxBytes = 32 * 1024 * 1024;
export const archiveMaxMessages = 3000;
const magic = new TextEncoder().encode("CHATTY-ARCHIVE\u0001");
const saltBytes = 16;
const nonceBytes = 12;
const headerBytes = magic.length + saltBytes + nonceBytes;
const maxFileData = 24 * 1024 * 1024;
const iterations = 600000;

export type ArchiveAttachment = { fileName: string; mimeType: string; size: number; data?: string };
export type ArchiveMessage = { id: number; sender: string; createdAt: string; content: string; attachment?: ArchiveAttachment };
export type ChatArchive = { title: string; createdAt: string; messages: ArchiveMessage[] };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const text = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit;
const date = (value: unknown): value is string => typeof value === "string" && value.length <= 30 && Number.isFinite(Date.parse(value));

function validAttachment(value: unknown): value is ArchiveAttachment {
  if (!object(value) || !text(value.fileName, 191) || !text(value.mimeType, 120) ||
    typeof value.size !== "number" || !Number.isSafeInteger(value.size) || value.size <= 0 || value.size > 50 * 1024 * 1024) return false;
  if (value.data === undefined) return true;
  return typeof value.data === "string" && value.data.length <= maxFileData &&
    value.data.length === Math.ceil(value.size / 3) * 4 && /^[A-Za-z0-9+/]*={0,2}$/.test(value.data);
}

export function parseArchive(value: unknown): ChatArchive {
  if (!object(value) || !text(value.title, 191) || !date(value.createdAt) || !Array.isArray(value.messages) ||
    value.messages.length > archiveMaxMessages) throw Error("The backup uses an invalid archive format.");
  let previousId = 0;
  for (const entry of value.messages) {
    if (!object(entry) || typeof entry.id !== "number" || !Number.isSafeInteger(entry.id) ||
      entry.id <= previousId || !text(entry.sender, 191) || !date(entry.createdAt) || !text(entry.content, 60000) ||
      (entry.attachment !== undefined && !validAttachment(entry.attachment))) throw Error("The backup contains an invalid message.");
    previousId = entry.id;
  }
  return { title: value.title, createdAt: value.createdAt, messages: value.messages as ArchiveMessage[] };
}

async function getKey(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  const secret = new TextEncoder().encode(passphrase);
  if (passphrase.length < 12 || secret.byteLength > 1024) {
    secret.fill(0);
    throw Error("Use a backup passphrase of at least 12 characters and at most 1024 UTF-8 bytes.");
  }
  if (!crypto.subtle) throw Error("Chat backup requires a secure browser connection.");
  try {
    const material = await crypto.subtle.importKey("raw", secret, "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally { secret.fill(0); }
}

function parameters(nonce: Uint8Array<ArrayBuffer>, identity: string) {
  return { name: "AES-GCM", iv: nonce, additionalData: new TextEncoder().encode("Chatty archive v1\u0000" + identity), tagLength: 128 };
}

export async function sealArchive(archive: ChatArchive, passphrase: string, identity: string) {
  const plaintext = new TextEncoder().encode(JSON.stringify(parseArchive(archive)));
  try {
    if (plaintext.length + headerBytes + 16 > archiveMaxBytes) throw Error("Choose a shorter date range or exclude file contents to create this backup.");
    const salt = crypto.getRandomValues(new Uint8Array(saltBytes));
    const nonce = crypto.getRandomValues(new Uint8Array(nonceBytes));
    const key = await getKey(passphrase, salt);
    const encrypted = await crypto.subtle.encrypt(parameters(nonce, identity), key, plaintext);
    return new Blob([magic, salt, nonce, encrypted], { type: "application/octet-stream" });
  } finally { plaintext.fill(0); }
}

export async function openArchive(file: Blob, passphrase: string, identity: string) {
  if (file.size > archiveMaxBytes || file.size <= headerBytes + 16) throw Error("This backup file is empty or too large.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!magic.every((byte, index) => bytes[index] === byte)) throw Error("This Chatty backup format is unsupported.");
  const salt = bytes.slice(magic.length, magic.length + saltBytes);
  const nonce = bytes.slice(magic.length + saltBytes, headerBytes);
  const key = await getKey(passphrase, salt);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(parameters(nonce, identity), key, bytes.subarray(headerBytes));
  } catch { throw Error("The backup could not be unlocked. Check your passphrase and the account used to create it."); }
  try { return parseArchive(JSON.parse(new TextDecoder().decode(plaintext))); }
  finally { new Uint8Array(plaintext).fill(0); }
}
