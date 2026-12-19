import { apiFetch, getSessionId } from "./api";
import { getChatDisplay } from "./chat";
import { archiveMaxBytes, archiveMaxMessages, type ArchiveAttachment, type ArchiveMessage, type ChatArchive } from "./chat-archive-format";
import type { Chat, Message, User } from "./types";

const maxEmbeddedBytes = 16 * 1024 * 1024;
const encoder = new TextEncoder();

export function archiveIdentity(user: User) {
  if (!user.createdAt) throw Error("Reload Chatty to verify your account before using backups.");
  return JSON.stringify([window.location.origin, user.id, user.createdAt]);
}

function readBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("Could not read backup media."));
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.readAsDataURL(blob);
  });
}

async function copyAttachment(message: Message, signal: AbortSignal) {
  const path = "/api/media/messages/" + message.id;
  if (message.attachmentUrl !== path || !message.attachment) throw Error("An attachment could not be included. Try the backup without file contents.");
  const reply = await fetch(path, { signal, credentials: "same-origin", cache: "no-store", redirect: "error" });
  if (!reply.ok) throw Error("An attachment is unavailable. Try the backup without file contents.");
  const blob = await reply.blob();
  if (blob.size !== message.attachment.size) throw Error("An attachment changed while backing up. Try again.");
  return readBase64(blob);
}

export async function collectArchive(chat: Chat, user: User, options: { media: boolean; since?: string; until?: string }, signal: AbortSignal): Promise<ChatArchive> {
  const token = getSessionId();
  function checkSession() {
    signal.throwIfAborted();
    if (!token || getSessionId() !== token) throw Error("Your session changed.");
  }

  const archive: ChatArchive = { title: getChatDisplay(chat, user.id).title, createdAt: new Date().toISOString(), messages: [] };
  let before: number | null = null;
  let copied = 0;
  let bytes = 0;
  do {
    checkSession();
    const query = new URLSearchParams({ limit: "100", until: options.until ?? archive.createdAt });
    if (before !== null) query.set("before", String(before));
    if (options.since) query.set("since", options.since);
    const page: { messages: Message[]; beforeId: number | null } = await apiFetch("/messages/" + chat.id + "?" + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
    });
    for (const message of page.messages) {
      if (message.deletedForEveryone || message.expiresAt) continue;
      checkSession();
      if (archive.messages.length >= archiveMaxMessages) throw Error("Choose a shorter date range for more than 3,000 messages.");
      let attachment: ArchiveAttachment | undefined;
      if (message.attachment) {
        attachment = { ...message.attachment };
        if (options.media) {
          copied += attachment.size;
          if (copied > maxEmbeddedBytes) throw Error("Choose a shorter date range or exclude file contents to keep the backup under 16 MiB of files.");
          attachment.data = await copyAttachment(message, AbortSignal.any([signal, AbortSignal.timeout(25000)]));
        }
      } else if (options.media && message.attachmentUrl) {
        throw Error("An older attachment has no backup metadata. Try the backup without file contents.");
      }
      const entry = { id: message.id, sender: message.sender.name, createdAt: message.createdAt, content: message.content, attachment };
      bytes += encoder.encode(JSON.stringify(entry)).byteLength + 1;
      if (bytes > archiveMaxBytes - 4096) throw Error("Choose a shorter date range or exclude file contents.");
      archive.messages.push(entry);
    }
    if (page.beforeId !== null && (before !== null && page.beforeId >= before)) throw Error("Chat history changed while backing up. Try again.");
    before = page.beforeId;
  } while (before !== null);
  checkSession();
  archive.messages.sort((left: ArchiveMessage, right: ArchiveMessage) => left.id - right.id);
  return archive;
}

export function downloadBackup(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 180);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function recoverArchiveFile(attachment: ArchiveAttachment) {
  if (!attachment.data) return;
  const decoded = atob(attachment.data);
  if (decoded.length !== attachment.size) throw Error("The attachment in this backup is incomplete.");
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  downloadBackup(new Blob([bytes], { type: "application/octet-stream" }), attachment.fileName);
}
