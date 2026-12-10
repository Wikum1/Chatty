import { createHash } from "node:crypto";
import type { MessageType, Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { emitToUser, publishChat, publishMessage } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import { authorizeChatAction, ensurePublisher, ensureChatMember, withChatLock } from "./chat-access.js";
import { attachmentTypeFilter, removeMessage, revisionCutoff, writeMessage } from "./message.service.js";
import { validateStructuredMessage } from "../utils/message-input.js";
import { availableUpload } from "./attachment-storage.js";
import { readServiceStatus } from "./service-status.js";

type ScheduleInput = { content: string; sendAt: Date; type?: Exclude<MessageType, "SYSTEM">; attachmentId?: string | null };
const scheduleMedia = { attachment: { select: { fileName: true, mimeType: true, size: true } } } as const;

function normalizeSchedule(content: string, type: MessageType, attachmentId: string | null) {
  if (type === "SYSTEM" || (type !== "TEXT") !== !!attachmentId) {
    throw new ApiError(409, "INVALID_ATTACHMENT", "Choose an attachment matching the scheduled message type.");
  }
  const card = validateStructuredMessage(content, type);
  if (card?.kind === "image-sticker") throw new ApiError(400, "INVALID_MESSAGE", "Schedules can include an uploaded photo, video, audio or document.");
  return { content: card ? JSON.stringify(card) : content, kind: card?.kind };
}

function validateSendTime(sendAt: Date) {
  if (sendAt.getTime() <= Date.now()) throw new ApiError(400, "SCHEDULE_IN_PAST", "Choose a time in the future");
}

async function reserveUpload(tx: Prisma.TransactionClient, attachmentId: string, senderId: number, type: MessageType, kind?: string) {
  const reserved = await tx.attachment.updateMany({
    where: { ...availableUpload(attachmentId, senderId), ...attachmentTypeFilter(type, kind) }, data: { expiresAt: null }
  });
  if (!reserved.count) throw new ApiError(409, "INVALID_ATTACHMENT", "This attachment is unavailable for scheduling.");
}

function publicSchedule<T extends { requestHash: string | null }>(item: T) {
  const { requestHash: _hash, ...safe } = item;
  return safe;
}

export async function listScheduled(chatId: number, senderId: number, after?: string) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, senderId, tx);
    const rows = await tx.scheduledMessage.findMany({
      where: { chatId, senderId, state: { in: ["PENDING", "FAILED"] }, id: { gt: after } },
      orderBy: { id: "asc" }, take: 51, include: scheduleMedia
    });
    return { entries: rows.slice(0, 50).map(publicSchedule), after: rows.length > 50 ? rows[49].id : undefined };
  });
}

export async function scheduleMessage(chatId: number, senderId: number, id: string, change: ScheduleInput) {
  const { sendAt, type = "TEXT", attachmentId = null } = change;
  const { content, kind } = normalizeSchedule(change.content, type, attachmentId);
  const requestHash = createHash("sha256").update(JSON.stringify([type, content, sendAt, attachmentId])).digest("hex");
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, senderId);
    await ensurePublisher(tx, chatId, senderId);
    const existing = await tx.scheduledMessage.findFirst({ where: { id, chatId, senderId }, include: scheduleMedia });
    if (existing) {
      const matches = existing.requestHash ? existing.requestHash === requestHash
        : existing.content === content && existing.sendAt.getTime() === sendAt.getTime() && existing.type === type;
      if (!matches) {
        throw new ApiError(409, "SCHEDULE_ID_REUSED", "This send ID already refers to another schedule");
      }
      return publicSchedule(existing);
    }
    validateSendTime(sendAt);
    if (attachmentId) await reserveUpload(tx, attachmentId, senderId, type, kind);
    return publicSchedule(await tx.scheduledMessage.create({
      data: { id, chatId, senderId, content, sendAt, type, attachmentId, requestHash }, include: scheduleMedia
    }));
  });
}

export async function changeSchedule(chatId: number, senderId: number, id: string, version: number, change?: ScheduleInput) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, senderId, tx);
    if (change) {
      await authorizeChatAction(tx, chatId, senderId);
      await ensurePublisher(tx, chatId, senderId);
    }
    const current = await tx.scheduledMessage.findFirst({ where: { id, chatId, senderId }, include: scheduleMedia });
    if (!current) throw new ApiError(404, "SCHEDULE_NOT_FOUND", "Scheduled message not found");
    if (!change && current.state === "CANCELLED") return publicSchedule(current);
    if (current.version !== version || (current.state !== "PENDING" && current.state !== "FAILED")) {
      throw new ApiError(409, "SCHEDULE_CHANGED", "This schedule changed. Refresh the list and try again.");
    }
    let data: Prisma.ScheduledMessageUncheckedUpdateInput = { state: "CANCELLED", attachmentId: null, version: { increment: 1 } };
    if (change) {
      validateSendTime(change.sendAt);
      const type = change.type ?? current.type;
      const attachmentId = change.attachmentId === undefined ? current.attachmentId : change.attachmentId;
      const { content, kind } = normalizeSchedule(change.content, type, attachmentId);
      if (attachmentId && attachmentId !== current.attachmentId) {
        await reserveUpload(tx, attachmentId, senderId, type, kind);
      } else if (attachmentId && !await tx.attachment.count({ where: { id: attachmentId, ...attachmentTypeFilter(type, kind) } })) {
        throw new ApiError(409, "INVALID_ATTACHMENT", "This attachment does not match the new message type.");
      }
      data = { ...data, state: "PENDING", attachmentId, type, content, sendAt: change.sendAt };
    }
    const updated = await tx.scheduledMessage.update({ where: { id }, data, include: scheduleMedia });
    if (current.attachmentId && current.attachmentId !== updated.attachmentId) {
      await tx.attachment.update({ where: { id: current.attachmentId }, data: { expiresAt: new Date() } });
    }
    return publicSchedule(updated);
  });
}

async function processSchedule(chatId: number, id: string, now: Date) {
  const result = await withChatLock(chatId, async (tx) => {
    const schedule = await tx.scheduledMessage.findFirst({ where: { id, chatId, state: "PENDING", sendAt: { lte: now } } });
    if (!schedule) return;
    try {
      await authorizeChatAction(tx, chatId, schedule.senderId);
      const [account] = await tx.$queryRaw<{ suspendedAt: Date | null }[]>`
        SELECT suspendedAt FROM User WHERE id = ${schedule.senderId} FOR UPDATE
      `;
      if (account?.suspendedAt) return;
      await ensurePublisher(tx, chatId, schedule.senderId);
      if (schedule.type !== "TEXT" && !schedule.attachmentId) throw new ApiError(409, "INVALID_ATTACHMENT", "Scheduled attachment unavailable.");
    } catch (error) {
      if (!(error instanceof ApiError) || ![403, 404, 409].includes(error.status)) throw error;
      const release = error.status === 404 && schedule.attachmentId;
      await tx.scheduledMessage.update({ where: { id }, data: { state: "FAILED", version: { increment: 1 },
        ...(release ? { attachmentId: null } : {}) } });
      if (release) await tx.attachment.update({ where: { id: release }, data: { expiresAt: now } });
      return { userId: schedule.senderId, message: null };
    }
    // The durable state and the message share one transaction under the chat lock.
    const kind = validateStructuredMessage(schedule.content, schedule.type)?.kind;
    const upload = schedule.attachmentId ? { id: schedule.attachmentId, scheduleId: id, kind } : undefined;
    const message = await writeMessage(tx, { chatId, senderId: schedule.senderId, content: schedule.content, type: schedule.type }, upload);
    await tx.scheduledMessage.update({ where: { id }, data: { state: "SENT", version: { increment: 1 } } });
    return { userId: schedule.senderId, message };
  });
  if (!result) return;
  if (result.message) await publishMessage(result.message, "receive_message", result.userId);
  emitToUser(result.userId, "scheduled_changed", { chatId });
}

export async function maintainMessages(now = new Date()) {
  const schedules = (await readServiceStatus()).maintenance ? [] : await prisma.scheduledMessage.findMany({
    where: { state: "PENDING", sendAt: { lte: now }, sender: { suspendedAt: null } }, orderBy: [{ sendAt: "asc" }, { id: "asc" }],
    take: 40, select: { id: true, chatId: true }
  });
  for (const { id, chatId } of schedules) {
    try { await processSchedule(chatId, id, now); }
    catch (error) { console.error("Scheduled delivery will retry", error instanceof Error ? error.name : typeof error); }
  }

  const expired = await prisma.message.findMany({
    where: { deletedForEveryone: false, expiresAt: { lte: now } },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }], take: 70, select: { id: true, chatId: true }
  });
  for (const { id, chatId } of expired) {
    try {
      const message = await withChatLock(chatId, async (tx) => {
        const row = await tx.message.findFirst({ where: { id, chatId, deletedForEveryone: false, expiresAt: { lte: now } } });
        if (row) return removeMessage(tx, row);
      });
      if (message) {
        await publishMessage(message, "message_deleted");
        await publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }]);
      }
    } catch (error) {
      console.error("Message expiration will retry", error instanceof Error ? error.name : typeof error);
    }
  }
  await prisma.story.deleteMany({ where: { expiresAt: { lte: now } } });
  await prisma.messageRevision.deleteMany({ where: { replacedAt: { lt: revisionCutoff(now) } }, limit: 500 });
}

export function startMessageMaintenance() {
  let running: Promise<void> | undefined;
  function tick() {
    if (running) return;
    running = maintainMessages().catch((error: unknown) => {
      console.error("Message maintenance will retry", error instanceof Error ? error.name : typeof error);
    }).finally(() => { running = undefined; });
  }
  const timer = setInterval(tick, 3000);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
