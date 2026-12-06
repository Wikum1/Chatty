import { readFile } from "node:fs/promises";
import { getAttachmentFormat } from "./attachment-format.js";
import { findLegacyAttachment, resolveStoredFile, isMissingFile, storedAttachmentFields } from "./attachment-storage.js";
import { authorizeChatAction, withChatLock } from "./chat-access.js";
import { visibleMessages } from "./message.service.js";
import { ApiError } from "../utils/api-error.js";

const plainMessages = { type: "TEXT", attachmentUrl: null, attachment: null, sharedAttachmentId: null } as const;
const unavailableMessage = () => new ApiError(404, "AI_MESSAGE_UNAVAILABLE", "A selected message is unavailable. Review the selection and try again.");
export const changedMessage = () => new ApiError(409, "AI_MESSAGE_CHANGED", "A selected message changed. Reopen this tool to review it again.");

function isStructuredText(content: string) {
  if (!content.trimStart().startsWith("{")) return false;
  try {
    const value = JSON.parse(content);
    return ["contact", "poll", "event", "sticker", "video", "document", "voice"].includes(value?.kind);
  } catch { return false; }
}

export type TextSelection = { messageId: number; expectedText: string };

export function readAiMessages(chatId: number, userId: number, selected: TextSelection[]) {
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, userId);
    const rows = await tx.message.findMany({
      where: { ...visibleMessages(), ...plainMessages, chatId, id: { in: selected.map((entry) => entry.messageId) } },
      select: { id: true, content: true, senderId: true }, orderBy: { id: "asc" }
    });
    if (rows.length !== selected.length || rows.some((row) => !row.content.trim() || isStructuredText(row.content))) throw unavailableMessage();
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

export async function loadVoice(attachment: Awaited<ReturnType<typeof voiceReference>>, signal: AbortSignal) {
  if (attachment.size > audioMax) throw new ApiError(413, "AI_AUDIO_TOO_LARGE", "Voice-to-text supports recordings up to 5 MiB.");
  try {
    const file = await resolveStoredFile(attachment.storedPath);
    if (!file || file.size !== attachment.size || file.size <= 0) throw audioUnavailable();
    const bytes = await readFile(file.filename, { signal });
    if (bytes.length !== attachment.size) throw audioUnavailable();
    const format = getAttachmentFormat(bytes, attachment.mimeType, attachment.fileName);
    if (!format || !allowedAudio.has(format.mimeType)) {
      throw new ApiError(415, "AI_AUDIO_FORMAT_UNSUPPORTED", "This recording format is unsupported for transcription.");
    }
    return { bytes, ...format };
  } catch (error) {
    if (isMissingFile(error)) throw audioUnavailable();
    throw error;
  }
}
