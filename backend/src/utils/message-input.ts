import { z } from "zod";
import { ApiError } from "./api-error.js";
import { entityId } from "./request-input.js";

const label = z.string().trim().min(1).max(300);
const optionalText = z.string().max(1000).optional();
const fileCard = {
  title: label,
  fileName: z.string().trim().min(1).max(180),
  mimeType: z.string().max(120).optional(),
  size: z.number().int().positive().max(50 * 1024 * 1024).optional()
};
const schema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("contact"), name: label, phone: z.string().trim().min(1).max(80),
    email: z.string().max(191).email().optional() }),
  z.object({ kind: z.literal("poll"), question: label, options: z.array(label).min(2).max(20) })
    .refine(({ options }) => new Set(options.map((option) => option.toLowerCase())).size === options.length),
  z.object({ kind: z.literal("event"), title: label, date: z.iso.date(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(), location: optionalText, notes: optionalText }),
  z.object({ kind: z.literal("sticker"), sticker: z.string().trim().min(1).max(120), label: optionalText }),
  z.object({ kind: z.literal("image-sticker"), label: z.string().trim().min(1).max(80) }),
  z.object({ kind: z.literal("document"), ...fileCard }),
  z.object({ kind: z.literal("video"), ...fileCard })
]);

const structuredKinds = new Set(["contact", "poll", "event", "sticker", "image-sticker", "document", "video"]);

function readStructuredObject(content: string): Record<string, unknown> | null {
  if (!content.trimStart().startsWith("{")) return null;
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || !("kind" in value) ||
    typeof value.kind !== "string" || !structuredKinds.has(value.kind)) return null;
  return value as Record<string, unknown>;
}

export function readStructuredMessage(content: string) {
  const object = readStructuredObject(content);
  return object ? schema.safeParse(object) : null;
}

export function storedPollOptionCount(content: string) {
  const object = readStructuredObject(content);
  if (object?.kind !== "poll" || typeof object.question !== "string" ||
    !Array.isArray(object.options) || object.options.length < 2 ||
    !object.options.every((option) => typeof option === "string" && Boolean(option.trim()))) return 0;
  return object.options.length;
}

export const messageContent = z.string().min(1).max(60000)
  .refine((value) => Boolean(value.trim()) && Buffer.byteLength(value) <= 60000, "Invalid message content");

export const sendMessageInput = z.object({
  chatId: entityId,
  content: messageContent,
  type: z.enum(["TEXT", "IMAGE", "AUDIO", "FILE"]).optional(),
  attachmentId: z.string().uuid().optional(),
  clientMessageId: z.string().uuid().transform((id) => id.toLowerCase()).optional(),
  replyToId: entityId.optional()
});

export const editMessageInput = z.object({ content: messageContent });

export const receiptInput = z.object({
  messageIds: z.array(entityId).min(1).max(100)
});

export function validateStructuredMessage(content: string, type: string) {
  const parsed = readStructuredMessage(content);
  if (!parsed) return null;
  if (!parsed.success) throw new ApiError(400, "INVALID_MESSAGE", "Invalid structured message");
  const card = parsed.data;
  const requiredType = card.kind === "image-sticker" ? "IMAGE" : card.kind === "document" || card.kind === "video" ? "FILE" : "TEXT";
  if (type !== requiredType) throw new ApiError(400, "INVALID_MESSAGE", "Structured content does not match the message type");
  return card;
}
