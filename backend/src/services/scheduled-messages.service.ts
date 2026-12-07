import { prisma } from "../prisma.js";
import { emitToUser, publishChat, publishMessage } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import { authorizeChatAction, ensureChannelPublisher, ensureChatMember, withChatLock } from "./chat-access.js";
import { removeMessage, writeMessage } from "./message.service.js";
import { validateStructuredMessage } from "../utils/message-input.js";

function validateSchedule(content: string, sendAt: Date) {
  if (sendAt.getTime() <= Date.now()) throw new ApiError(400, "SCHEDULE_IN_PAST", "Choose a time in the future");
  const card = validateStructuredMessage(content, "TEXT");
  return card ? JSON.stringify(card) : content;
}

export async function listScheduled(chatId: number, senderId: number, after?: string) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, senderId, tx);
    const rows = await tx.scheduledMessage.findMany({
      where: { chatId, senderId, state: { in: ["PENDING", "FAILED"] }, id: { gt: after } },
      orderBy: { id: "asc" }, take: 51
    });
    return { entries: rows.slice(0, 50), after: rows.length > 50 ? rows[49].id : undefined };
  });
}

export async function scheduleMessage(chatId: number, senderId: number, id: string, value: string, sendAt: Date) {
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, senderId);
    await ensureChannelPublisher(tx, chatId, senderId);
    const existing = await tx.scheduledMessage.findFirst({ where: { id, chatId, senderId } });
    if (existing) {
      const card = validateStructuredMessage(value, "TEXT");
      const content = card ? JSON.stringify(card) : value;
      if (existing.content !== content || existing.sendAt.getTime() !== sendAt.getTime()) {
        throw new ApiError(409, "SCHEDULE_ID_REUSED", "This send ID already refers to another schedule");
      }
      return existing;
    }
    const content = validateSchedule(value, sendAt);
    return tx.scheduledMessage.create({ data: { id, chatId, senderId, content, sendAt } });
  });
}

export async function changeSchedule(chatId: number, senderId: number, id: string, version: number,
  change?: { content: string; sendAt: Date }) {
  const patch = change ? { ...change, content: validateSchedule(change.content, change.sendAt), state: "PENDING" as const }
    : { state: "CANCELLED" as const };
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, senderId, tx);
    if (change) await authorizeChatAction(tx, chatId, senderId);
    const current = await tx.scheduledMessage.findFirst({ where: { id, chatId, senderId } });
    if (!current) throw new ApiError(404, "SCHEDULE_NOT_FOUND", "Scheduled message not found");
    if (!change && current.state === "CANCELLED") return current;
    if (current.version !== version || (current.state !== "PENDING" && current.state !== "FAILED")) {
      throw new ApiError(409, "SCHEDULE_CHANGED", "This schedule changed. Refresh the list and try again.");
    }
    return tx.scheduledMessage.update({ where: { id }, data: { ...patch, version: { increment: 1 } } });
  });
}

async function processSchedule(chatId: number, id: string, now: Date) {
  const result = await withChatLock(chatId, async (tx) => {
    const schedule = await tx.scheduledMessage.findFirst({ where: { id, chatId, state: "PENDING", sendAt: { lte: now } } });
    if (!schedule) return;
    try {
      await authorizeChatAction(tx, chatId, schedule.senderId);
    } catch (error) {
      if (!(error instanceof ApiError) || ![403, 404, 409].includes(error.status)) throw error;
      await tx.scheduledMessage.update({ where: { id }, data: { state: "FAILED", version: { increment: 1 } } });
      return { userId: schedule.senderId, message: null };
    }
    // The durable state and the message share one transaction under the chat lock.
    const message = await writeMessage(tx, { chatId, senderId: schedule.senderId, content: schedule.content, type: "TEXT" });
    await tx.scheduledMessage.update({ where: { id }, data: { state: "SENT", version: { increment: 1 } } });
    return { userId: schedule.senderId, message };
  });
  if (!result) return;
  if (result.message) await publishMessage(result.message, "receive_message", result.userId);
  emitToUser(result.userId, "scheduled_changed", { chatId });
}

export async function maintainMessages(now = new Date()) {
  const schedules = await prisma.scheduledMessage.findMany({
    where: { state: "PENDING", sendAt: { lte: now } }, orderBy: [{ sendAt: "asc" }, { id: "asc" }],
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
