import type { Prisma } from "@prisma/client";
import { ensureChatMember, withChatLock } from "./chat-access.js";
import { messageInclude, presentMessage, visibleMessages } from "./message.service.js";
import { ApiError } from "../utils/api-error.js";

const lastId = 2147483647;

export async function getChatMessages(chatId: number, userId: number, options: {
  beforeId?: number; limit: number; query?: string; since?: Date; until?: Date;
}) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, userId, tx);
    const where: Prisma.MessageWhereInput = { chatId, id: { lt: options.beforeId },
      ...(options.since || options.until ? { createdAt: { gte: options.since, lt: options.until } } : {}) };
    if (options.query) {
      const term = options.query.replace(/[\\%_]/g, "\\$&");
      where.AND = [visibleMessages(), { OR: [
        { content: { contains: term } }, { attachment: { fileName: { contains: term } } },
        { sharedAttachment: { fileName: { contains: term } } }
      ] }];
    }
    const rows = await tx.message.findMany({
      where,
      include: messageInclude,
      orderBy: { id: "desc" },
      take: options.limit + 1
    });
    const page = rows.slice(0, options.limit).reverse();
    const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId }, select: { syncVersion: true } });
    return {
      messages: page.map(presentMessage),
      beforeId: rows.length > options.limit ? page[0].id : null,
      syncCursor: { version: chat.syncVersion, id: lastId }
    };
  });
}

export async function syncChatMessages(chatId: number, userId: number, cursor: { version: number; id?: number }, limit: number) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, userId, tx);
    const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId }, select: { syncVersion: true } });
    if (cursor.version > chat.syncVersion) throw new ApiError(409, "SYNC_CURSOR_EXPIRED", "Reload this conversation");
    const rows = await tx.message.findMany({
      where: {
        chatId,
        OR: [{ syncVersion: { gt: cursor.version } }, { syncVersion: cursor.version, id: { gt: cursor.id ?? lastId } }]
      },
      include: messageInclude,
      orderBy: [{ syncVersion: "asc" }, { id: "asc" }],
      take: limit + 1
    });
    const more = rows.length > limit;
    const messages = rows.slice(0, limit);
    const last = messages.at(-1);
    return {
      messages: messages.map(presentMessage),
      more,
      syncCursor: more && last ? { version: last.syncVersion, id: last.id } : { version: chat.syncVersion, id: lastId }
    };
  });
}
