import { readFile } from "node:fs/promises";
import type { Prisma } from "@prisma/client";
import { getAttachmentFormat } from "./attachment-format.js";
import { availableUpload, findLegacyAttachment, resolveStoredFile, isMissingFile, storedAttachmentFields } from "./attachment-storage.js";
import { authorizeChatAction, withChatLock } from "./chat-access.js";
import { visibleMessages } from "./message.service.js";
import { ApiError } from "../utils/api-error.js";
import { prisma } from "../prisma.js";
import { readStructuredMessage } from "../utils/message-input.js";

const plainMessages = { type: "TEXT", attachmentUrl: null, attachment: null, sharedAttachmentId: null } as const;
const unavailableMessage = () => new ApiError(404, "AI_MESSAGE_UNAVAILABLE", "A selected message is unavailable. Review the selection and try again.");
export const changedMessage = () => new ApiError(409, "AI_MESSAGE_CHANGED", "A selected message changed. Reopen this tool to review it again.");

function isStructuredText(content: string) {
  if (readStructuredMessage(content)) return true;
  if (!content.trimStart().startsWith("{")) return false;
  try { return JSON.parse(content)?.kind === "voice"; }
  catch { return false; }
}

export type TextSelection = { messageId: number; expectedText: string };

export async function loadAiMessages(tx: Prisma.TransactionClient, chatId: number, ids: number[], permanentOnly = false) {
  const rows = await tx.message.findMany({
    where: { ...visibleMessages(), ...plainMessages, chatId, id: { in: ids }, ...(permanentOnly && { expiresAt: null }) },
    select: { id: true, content: true, senderId: true, editedAt: true }, orderBy: { id: "asc" }
  });
  if (rows.length !== ids.length || rows.some((row) => !row.content.trim() || isStructuredText(row.content))) throw unavailableMessage();
  return rows;
}

export function readAiMessages(chatId: number, userId: number, selected: TextSelection[], permanentOnly = false) {
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, userId);
    const rows = await loadAiMessages(tx, chatId, selected.map((entry) => entry.messageId), permanentOnly);
    const reviewed = new Map(selected.map((entry) => [entry.messageId, entry.expectedText]));
    if (rows.some((row) => row.content !== reviewed.get(row.id))) throw changedMessage();
    return rows;
  });
}

const audioMax = 5 * 1024 * 1024;
const audioUnavailable = () => new ApiError(404, "AI_AUDIO_UNAVAILABLE", "The selected voice message is unavailable.");
const allowedAudio = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/mpeg", "audio/flac"]);

export async function voiceReference(chatId: number, userId: number, messageId: number) {
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, userId);
    const message = await tx.message.findFirst({
      where: { ...visibleMessages(), id: messageId, chatId, type: "AUDIO" },
      select: { senderId: true, attachmentUrl: true, attachment: { select: storedAttachmentFields }, sharedAttachment: { select: storedAttachmentFields } }
    });
    if (!message) throw audioUnavailable();
    const attachment = message.attachment ?? message.sharedAttachment ?? (message.attachmentUrl
      ? await findLegacyAttachment(tx, message.attachmentUrl, message.senderId, messageId) : null);
    if (!attachment) throw audioUnavailable();
    return attachment;
  });
}

type StoredMedia = Awaited<ReturnType<typeof voiceReference>>;

export function ownAiUpload(id: string, userId: number) {
  return prisma.attachment.findFirst({ where: availableUpload(id, userId), select: storedAttachmentFields });
}

export function fileReference(chatId: number, userId: number, messageId: number, task: "image" | "document") {
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, userId);
    const message = await tx.message.findFirst({
      where: { ...visibleMessages(), chatId, id: messageId, type: task === "image" ? "IMAGE" : "FILE" },
      select: { senderId: true, attachmentUrl: true, attachment: { select: storedAttachmentFields }, sharedAttachment: { select: storedAttachmentFields } }
    });
    if (!message) throw unavailableMessage();
    const attachment = message.attachment ?? message.sharedAttachment ?? (message.attachmentUrl
      ? await findLegacyAttachment(tx, message.attachmentUrl, message.senderId, messageId) : null);
    if (!attachment) throw unavailableMessage();
    return attachment;
  });
}

async function loadMedia(attachment: StoredMedia, signal: AbortSignal, options: {
  max: number; allowed: Set<string>; missing: () => ApiError; tooLarge: () => ApiError; unsupported: () => ApiError;
}) {
  if (attachment.size > options.max) throw options.tooLarge();
  try {
    const file = await resolveStoredFile(attachment.storedPath);
    if (!file || file.size !== attachment.size || file.size <= 0) throw options.missing();
    const bytes = await readFile(file.filename, { signal });
    if (bytes.length !== attachment.size) throw options.missing();
    const format = getAttachmentFormat(bytes, attachment.mimeType, attachment.fileName);
    if (!format || !options.allowed.has(format.mimeType)) throw options.unsupported();
    return { bytes, ...format };
  } catch (error) {
    if (isMissingFile(error)) throw options.missing();
    throw error;
  }
}

export function loadVoice(attachment: StoredMedia, signal: AbortSignal) {
  return loadMedia(attachment, signal, { max: audioMax, allowed: allowedAudio, missing: audioUnavailable,
    tooLarge: () => new ApiError(413, "AI_AUDIO_TOO_LARGE", "Voice-to-text supports recordings up to 5 MiB."),
    unsupported: () => new ApiError(415, "AI_AUDIO_FORMAT_UNSUPPORTED", "This recording format is unsupported for transcription.") });
}

const images = new Set(["image/jpeg", "image/png", "image/webp"]);
const documents = new Set(["application/pdf", "text/plain"]);

export function loadAiFile(attachment: StoredMedia, task: "image" | "document", signal: AbortSignal) {
  return loadMedia(attachment, signal, { max: 8 * 1024 * 1024, allowed: task === "image" ? images : documents, missing: unavailableMessage,
    tooLarge: () => new ApiError(413, "AI_FILE_TOO_LARGE", "AI file tools support files up to 8 MiB."),
    unsupported: () => new ApiError(415, "AI_FILE_FORMAT_UNSUPPORTED", task === "image"
      ? "Choose a JPEG, PNG, or WebP image." : "Choose a PDF or plain-text document.") });
}
