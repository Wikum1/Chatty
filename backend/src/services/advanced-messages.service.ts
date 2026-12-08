import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { ApiError } from "../utils/api-error.js";
import { authorizeChatAction, ensureChatMember, withChatLock, withChatLocks } from "./chat-access.js";
import { messageInclude, presentMessage, removeMessage, visibleMessages, writeMessage } from "./message.service.js";
import { nextMessageVersion } from "./message-version.js";

const pageSize = 32;

function forwardKey(operation: string, position: number) {
  const hex = createHash("sha256").update(JSON.stringify(["forward", operation, position])).digest("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}

export async function forwardMessages(userId: number, fromChatId: number, toChatId: number, ids: number[], operation: string) {
  const messageIds = [...new Set(ids)];
  return withChatLocks([fromChatId, toChatId], async (tx) => {
    await ensureChatMember(fromChatId, userId, tx);
    await authorizeChatAction(tx, toChatId, userId);
    const keys = messageIds.map((_, position) => forwardKey(operation, position));
    const copies = await tx.message.findMany({
      where: { chatId: toChatId, senderId: userId, clientMessageId: { in: keys } },
      include: messageInclude
    });
    const fingerprint = createHash("sha256").update(JSON.stringify(["forward", fromChatId, messageIds])).digest("hex");
    if (copies.length) {
      if (copies.length !== keys.length || copies.some((copy) => copy.requestFingerprint !== fingerprint)) {
        throw new ApiError(409, "FORWARD_ID_REUSED", "This forwarding request already refers to other messages");
      }
      return { messages: keys.map((key) => presentMessage(copies.find((copy) => copy.clientMessageId === key)!)), created: false };
    }

    const originals = await tx.message.findMany({
      where: { chatId: fromChatId, id: { in: messageIds }, type: { not: "SYSTEM" }, ...visibleMessages() },
      include: { attachment: { select: { id: true } } }
    });
    if (originals.length !== messageIds.length) throw new ApiError(404, "MESSAGE_NOT_FOUND", "A selected message is unavailable");
    const ordered = messageIds.map((id) => originals.find((message) => message.id === id)!);
    const attachments = [...new Set(ordered.flatMap((message) => {
      const id = message.attachment?.id ?? message.sharedAttachmentId;
      if (!id && message.type !== "TEXT") throw new ApiError(409, "ATTACHMENT_UNAVAILABLE", "A selected attachment cannot be forwarded");
      return id ? [id] : [];
    }))].sort();
    if (attachments.length) {
      // The cleanup job takes the same row lock before unlinking a stored file.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM Attachment WHERE id IN (${Prisma.join(attachments)}) ORDER BY id FOR UPDATE`;
      if (locked.length !== attachments.length) {
        throw new ApiError(409, "ATTACHMENT_UNAVAILABLE", "A selected attachment is no longer available");
      }
    }

    const messages = [];
    for (const [index, original] of ordered.entries()) {
      messages.push(await writeMessage(tx, {
        chatId: toChatId, senderId: userId, type: original.type, content: original.content,
        sharedAttachmentId: original.attachment?.id ?? original.sharedAttachmentId,
        clientMessageId: keys[index], requestFingerprint: fingerprint, forwarded: true, expiresAt: original.expiresAt
      }));
    }
    return { messages, created: true };
  });
}

export async function setStars(chatId: number, userId: number, ids: number[], starred: boolean) {
  const messageIds = [...new Set(ids)];
  await withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, userId, tx);
    const found = await tx.message.count({
      where: { id: { in: messageIds }, chatId, ...(starred ? visibleMessages() : {}) }
    });
    if (found !== messageIds.length) throw new ApiError(404, "MESSAGE_NOT_FOUND", "A selected message is unavailable");
    if (starred) {
      await tx.messageStar.createMany({ data: messageIds.map((messageId) => ({ userId, messageId })), skipDuplicates: true });
    } else {
      await tx.messageStar.deleteMany({ where: { userId, messageId: { in: messageIds } } });
    }
  });
}

export async function listStars(userId: number, before?: number) {
  const rows = await prisma.messageStar.findMany({
    where: { userId, messageId: { lt: before }, message: { ...visibleMessages(), chat: { members: { some: { userId } } } } },
    include: { message: { include: messageInclude } },
    orderBy: { messageId: "desc" }, take: pageSize + 1
  });
  const messages = rows.slice(0, pageSize).map(({ message }) => presentMessage(message));
  return { entries: messages, before: rows.length > pageSize ? messages.at(-1)?.id : undefined };
}

export async function starIds(chatId: number, userId: number, ids: number[]) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, userId, tx);
    const rows = await tx.messageStar.findMany({
      where: { userId, messageId: { in: ids }, message: { chatId, ...visibleMessages() } },
      select: { messageId: true }
    });
    return rows.map(({ messageId }) => messageId);
  });
}

export async function requireChatManager(tx: Prisma.TransactionClient, chatId: number, userId: number, pinning = false) {
  const membership = await ensureChatMember(chatId, userId, tx);
  await authorizeChatAction(tx, chatId, userId);
  const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId }, select: { type: true, communityId: true, membersCanPin: true } });
  if (chat.type === "GROUP" && membership.role !== "ADMIN" && !(pinning && !chat.communityId && chat.membersCanPin)) {
    throw new ApiError(403, "GROUP_ADMIN_REQUIRED", "Only group admins can change this setting");
  }
}

export async function pinMessage(chatId: number, userId: number, messageId: number, pinned: boolean) {
  return withChatLock(chatId, async (tx) => {
    await requireChatManager(tx, chatId, userId, true);
    const message = await tx.message.findFirst({ where: { id: messageId, chatId, ...visibleMessages() }, include: messageInclude });
    if (!message) throw new ApiError(404, "MESSAGE_NOT_FOUND", "Message not found");
    if (Boolean(message.pinnedAt) === pinned) return presentMessage(message);
    const syncVersion = await nextMessageVersion(tx, chatId);
    const updated = await tx.message.update({
      where: { id: messageId }, data: { pinnedAt: pinned ? new Date() : null, syncVersion }, include: messageInclude
    });
    return presentMessage(updated);
  });
}

export async function bulkDelete(chatId: number, userId: number, ids: number[]) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, userId, tx);
    const messageIds = [...new Set(ids)];
    const rows = await tx.message.findMany({ where: { chatId, id: { in: messageIds }, senderId: userId } });
    if (rows.length !== messageIds.length) throw new ApiError(403, "MESSAGE_OWNER_REQUIRED", "Only your own messages can be deleted");
    const messages = [];
    for (const row of rows) messages.push(await removeMessage(tx, row));
    return messages;
  });
}

const inlineTypes = ["image/", "audio/", "video/"];

export function readWebLinks(content: string) {
  const links = new Set<string>();
  for (const candidate of content.match(/https?:\/\/[^\s<>"']+/gi) ?? []) {
    if (links.size >= 15) break;
    try {
      const link = new URL(candidate.replace(/[),.;!?]+$/, ""));
      if (!link.username && !link.password && link.href.length <= 2048) links.add(link.href);
    } catch {}
  }
  return [...links];
}

export async function listConversationContent(chatId: number, userId: number,
  kind: "pins" | "media" | "documents" | "links", before?: number) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, userId, tx);
    const filter: Prisma.MessageWhereInput = kind === "pins" ? { pinnedAt: { not: null } }
      : kind === "links" ? { type: "TEXT", OR: [{ content: { contains: "http://" } }, { content: { contains: "https://" } }] }
      : attachmentFilter(kind);
    const rows = await tx.message.findMany({
      where: { chatId, id: { lt: before }, AND: [visibleMessages(), filter] },
      include: messageInclude, orderBy: { id: "desc" }, take: pageSize + 1
    });
    const page = rows.slice(0, pageSize);
    return {
      entries: page.flatMap((row) => {
        const links = kind === "links" ? readWebLinks(row.content) : [];
        if (kind === "links" && !links.length) return [];
        return [{ message: presentMessage(row), links }];
      }),
      before: rows.length > pageSize ? page.at(-1)?.id : undefined
    };
  });
}

function attachmentFilter(kind: "media" | "documents"): Prisma.MessageWhereInput {
  const prefixes = inlineTypes.map((prefix) => ({ mimeType: { startsWith: prefix } }));
  const match: Prisma.AttachmentWhereInput = kind === "media" ? { OR: prefixes } : { NOT: prefixes };
  return { OR: [{ attachment: { is: match } }, { sharedAttachment: { is: match } }] };
}
