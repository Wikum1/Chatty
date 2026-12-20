import { createHash } from "node:crypto";
import { MessageType, type Message, type Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { authorizeChatAction, ensurePublisher, ensureChatMember, lockActiveUsers, withChatLock } from "./chat-access.js";
import { ApiError } from "../utils/api-error.js";
import { readStructuredMessage, storedPollOptionCount, validateStructuredMessage } from "../utils/message-input.js";
import { nextMessageVersion } from "./message-version.js";
import { publicPresence } from "./profile-visibility.js";
import { findGroupMentions } from "./mentions.js";
import { availableUpload } from "./attachment-storage.js";
import { enqueueMessagePush } from "./web-push.js";

const mediaInfo = { select: { fileName: true, mimeType: true, size: true } } as const;
const revisionLimit = 20;
export const revisionCutoff = (now: Date) => new Date(now.getTime() - 30 * 86400000);

export function visibleMessages(now = new Date()): Prisma.MessageWhereInput {
  return { deletedForEveryone: false, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

export function isMessageGone(message: Pick<Message, "deletedForEveryone" | "expiresAt">) {
  return message.deletedForEveryone || (message.expiresAt !== null && message.expiresAt.getTime() <= Date.now());
}

export const messageInclude = {
  sender: {
    select: {
      id: true,
      name: true,
      avatarUrl: true,
      isOnline: true,
      showOnline: true
    }
  },
  reactions: true,
  mentions: { select: { userId: true, username: true } },
  receipts: { select: { id: true, messageId: true, userId: true, deliveredAt: true, seenAt: true } },
  attachment: mediaInfo,
  sharedAttachment: mediaInfo,
  replyTo: {
    omit: { requestFingerprint: true, sharedAttachmentId: true },
    include: {
      sender: { select: { id: true, name: true } }
    }
  }
} as const;

export function presentMessage(message: Prisma.MessageGetPayload<{ include: typeof messageInclude }>) {
  const { requestFingerprint: _fingerprint, sharedAttachmentId: _attachmentId, sharedAttachment, ...publicMessage } = message;
  const gone = isMessageGone(message);
  const attachment = message.attachment ?? sharedAttachment;
  const hasAttachment = !gone && (attachment || message.attachmentUrl);
  const reply = !gone && message.replyTo?.chatId === message.chatId && !isMessageGone(message.replyTo) ? message.replyTo : null;
  return {
    ...publicMessage,
    sender: publicPresence(message.sender),
    content: gone ? "" : message.content,
    deletedForEveryone: gone,
    pinnedAt: gone ? null : message.pinnedAt,
    reactions: gone ? [] : message.reactions,
    mentions: gone ? [] : message.mentions,
    replyToId: reply?.id ?? null,
    replyTo: reply ? {
      ...reply, attachmentUrl: reply.attachmentUrl && !reply.deletedForEveryone ? `/api/media/messages/${reply.id}` : null
    } : null,
    attachment: hasAttachment ? attachment : null,
    attachmentUrl: hasAttachment ? `/api/media/messages/${message.id}` : null
  };
}

export async function createMessage(input: {
  chatId: number;
  senderId: number;
  content: string;
  type?: MessageType;
  attachmentId?: string;
  clientMessageId?: string;
  replyToId?: number;
}) {
  const type = input.type || MessageType.TEXT;
  if (type === MessageType.SYSTEM) throw new ApiError(400, "INVALID_MESSAGE", "Invalid message type");
  const card = validateStructuredMessage(input.content, type);
  const content = card ? JSON.stringify(card) : input.content;
  const requestFingerprint = input.clientMessageId ? createHash("sha256")
    .update(JSON.stringify([type, content, input.attachmentId ?? null, input.replyToId ?? null])).digest("hex") : undefined;

  return withChatLock(input.chatId, async (tx) => {
    await ensureChatMember(input.chatId, input.senderId, tx);
    if (input.clientMessageId) {
      const existing = await tx.message.findUnique({
        where: { chatId_senderId_clientMessageId: {
          chatId: input.chatId, senderId: input.senderId, clientMessageId: input.clientMessageId
        } },
        include: messageInclude
      });
      if (existing) {
        if (existing.requestFingerprint !== requestFingerprint) {
          throw new ApiError(409, "MESSAGE_ID_REUSED", "This send ID already belongs to a different message");
        }
        return { message: presentMessage(existing), created: false };
      }
    }
    await authorizeChatAction(tx, input.chatId, input.senderId);
    const requiresAttachment =
      type === MessageType.IMAGE ||
      type === MessageType.AUDIO ||
      type === MessageType.FILE;

    if (requiresAttachment !== Boolean(input.attachmentId)) {
      throw new ApiError(409, "INVALID_ATTACHMENT", "Invalid attachment for message type");
    }
    const isSticker = card?.kind === "image-sticker";
    if (isSticker) {
      await lockActiveUsers(tx, [input.senderId]);
      const ownedSticker = await tx.stickerAsset.findFirst({ where: { attachmentId: input.attachmentId!, pack: { userId: input.senderId } },
        select: { id: true } });
      if (!ownedSticker) throw new ApiError(409, "INVALID_ATTACHMENT", "Choose a sticker from your own packs.");
    }

    if (input.replyToId !== undefined) {
      const reply = await tx.message.findFirst({
        where: {
          id: input.replyToId,
          chatId: input.chatId,
          ...visibleMessages()
        }
      });

      if (!reply) {
        throw new ApiError(400, "INVALID_REPLY", "Invalid reply message");
      }
    }

    const message = await writeMessage(tx, {
      chatId: input.chatId, senderId: input.senderId, content, type,
      sharedAttachmentId: isSticker ? input.attachmentId : undefined,
      replyToId: input.replyToId, clientMessageId: input.clientMessageId, requestFingerprint
    }, input.attachmentId && !isSticker ? { id: input.attachmentId, kind: card?.kind } : undefined);
    return { message, created: true };
  });
}

// Callers hold the chat lock and have already checked permission to send.
export async function writeMessage(tx: Prisma.TransactionClient, input: Pick<Prisma.MessageUncheckedCreateInput,
  "chatId" | "senderId" | "content" | "type" | "replyToId" | "clientMessageId" | "requestFingerprint" |
  "sharedAttachmentId" | "forwarded" | "expiresAt">, upload?: { id: string; kind?: string; scheduleId?: string }) {
  const { chatId, senderId } = input;
  const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId },
    select: { expirationSeconds: true, communityId: true, membersCanSend: true, type: true } });
  await ensurePublisher(tx, chatId, senderId, chat);
  const chatExpiry = chat.expirationSeconds ? Date.now() + chat.expirationSeconds * 1000 : Infinity;
  const sourceExpiry = input.expiresAt instanceof Date ? input.expiresAt.getTime() : Infinity;
  const expiry = Math.min(chatExpiry, sourceExpiry);
  if (expiry <= Date.now()) throw new ApiError(409, "MESSAGE_EXPIRED", "This message has expired");
  const syncVersion = await nextMessageVersion(tx, chatId);
  const created = await tx.message.create({
    data: { ...input, expiresAt: Number.isFinite(expiry) ? new Date(expiry) : null, syncVersion }
  });
  if (upload) {
    const linked = await tx.attachment.updateMany({
      where: {
        ...(upload.scheduleId
          ? { id: upload.id, uploaderId: senderId, messageId: null, scheduled: { id: upload.scheduleId } }
          : availableUpload(upload.id, senderId)),
        ...attachmentTypeFilter(created.type, upload.kind)
      },
      data: { messageId: created.id, expiresAt: null }
    });
    if (linked.count !== 1) throw new ApiError(409, "INVALID_ATTACHMENT", "Invalid or unavailable attachment");
  }
  if (chat.type === "GROUP" && !input.forwarded && input.type === "TEXT" && !readStructuredMessage(input.content)) {
    const mentions = await findGroupMentions(tx, chatId, senderId, input.content);
    if (mentions.length) await tx.messageMention.createMany({ data: mentions.map((mention) => ({ ...mention, messageId: created.id })) });
  }

  await tx.chat.update({ where: { id: chatId }, data: { latestMessageId: created.id } });
  const recipients = { chatId, userId: { not: senderId } };
  await tx.chatMember.updateMany({ where: recipients, data: { unreadCount: { increment: 1 } } });
  const members = await tx.chatMember.findMany({ where: recipients, select: { userId: true } });
  if (members.length) {
    await tx.messageReceipt.createMany({ data: members.map(({ userId }) => ({ messageId: created.id, userId })) });
  }
  // A committed message, including a scheduled send, always commits its push
  // outbox entry in the same transaction when push is enabled.
  await enqueueMessagePush(tx, created);
  return presentMessage(await tx.message.findUniqueOrThrow({ where: { id: created.id }, include: messageInclude }));
}

export function attachmentTypeFilter(type: MessageType, kind: string | undefined): Prisma.AttachmentWhereInput {
  if (type === MessageType.IMAGE) return { mimeType: { startsWith: "image/" } };
  if (type === MessageType.AUDIO) return { mimeType: { startsWith: "audio/" } };
  if (kind === "video") return { mimeType: { startsWith: "video/" } };
  const excluded = kind === "document" ? ["image/", "audio/", "video/"] : ["image/", "audio/"];
  return { NOT: excluded.map((prefix) => ({ mimeType: { startsWith: prefix } })) };
}

export async function findMessageChat(messageId: number, userId: number) {
  const message = await prisma.message.findFirst({
    where: { id: messageId, chat: { members: { some: { userId } } } },
    select: { chatId: true }
  });
  if (!message) throw new ApiError(404, "MESSAGE_NOT_FOUND", "Message not found");
  return message.chatId;
}

async function findOwnedMessage(tx: Prisma.TransactionClient, messageId: number, userId: number) {
  const message = await tx.message.findUnique({ where: { id: messageId } });
  if (!message || message.senderId !== userId) {
    throw new ApiError(403, "MESSAGE_OWNER_REQUIRED", "Only the sender can change this message");
  }
  return message;
}

export async function editMessage(messageId: number, userId: number, content: string) {
  return withChatLock(await findMessageChat(messageId, userId), async (tx) => {
    const message = await findOwnedMessage(tx, messageId, userId);
    await authorizeChatAction(tx, message.chatId, userId);
    await ensurePublisher(tx, message.chatId, userId);
    if (isMessageGone(message) || readStructuredMessage(message.content)?.success ||
      storedPollOptionCount(message.content) || readStructuredMessage(content)) {
      throw new ApiError(409, "MESSAGE_NOT_EDITABLE", "This message cannot be edited");
    }
    const editedAt = new Date();
    if (message.content !== content && message.type === "TEXT") {
      // Serialize with the account preference so opting out cannot leave a new revision behind.
      await lockActiveUsers(tx, [userId]);
      const { saveEditHistory } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { saveEditHistory: true } });
      if (saveEditHistory) {
        await tx.messageRevision.create({ data: { messageId, senderId: userId, content: message.content, replacedAt: editedAt } });
        const oldest = await tx.messageRevision.findFirst({ where: { messageId }, orderBy: { id: "desc" },
          skip: revisionLimit - 1, select: { id: true } });
        if (oldest) await tx.messageRevision.deleteMany({ where: { messageId, id: { lt: oldest.id } } });
      }
      if (!message.forwarded && await tx.chat.count({ where: { id: message.chatId, type: "GROUP" } })) {
        const previous = await tx.messageMention.findMany({ where: { messageId }, select: { username: true, userId: true } });
        const mentions = await findGroupMentions(tx, message.chatId, userId, content, previous);
        if (previous.length) await tx.messageMention.deleteMany({ where: { messageId } });
        if (mentions.length) await tx.messageMention.createMany({ data: mentions.map((mention) => ({ ...mention, messageId })) });
      }
    }
    const syncVersion = await nextMessageVersion(tx, message.chatId);
    return presentMessage(await tx.message.update({
      where: { id: messageId },
      data: { content, isEdited: true, editedAt, syncVersion },
      include: messageInclude
    }));
  });
}

export async function getMessageRevisions(messageId: number, userId: number) {
  return withChatLock(await findMessageChat(messageId, userId), async (tx) => {
    const message = await tx.message.findFirst({ where: { id: messageId, senderId: userId, ...visibleMessages() }, select: { chatId: true } });
    if (!message) throw new ApiError(404, "MESSAGE_NOT_FOUND", "Message not found");
    await ensureChatMember(message.chatId, userId, tx);
    const entries = await tx.messageRevision.findMany({
      where: { messageId, senderId: userId, replacedAt: { gte: revisionCutoff(new Date()) }, sender: { saveEditHistory: true } },
      orderBy: { id: "desc" }, take: revisionLimit, select: { id: true, content: true, replacedAt: true }
    });
    return { entries };
  });
}

export async function deleteMessageForEveryone(messageId: number, userId: number) {
  return withChatLock(await findMessageChat(messageId, userId), async (tx) => {
    const message = await findOwnedMessage(tx, messageId, userId);
    await ensureChatMember(message.chatId, userId, tx);
    return removeMessage(tx, message);
  });
}

export async function removeMessage(tx: Prisma.TransactionClient, message: Message) {
  const { id, chatId, senderId, createdAt } = message;
  if (message.deletedForEveryone) {
    return presentMessage(await tx.message.findUniqueOrThrow({ where: { id }, include: messageInclude }));
  }
  const seen = await tx.messageReceipt.findMany({ where: { messageId: id, seenAt: { not: null } }, select: { userId: true } });
  await tx.chatMember.updateMany({
    where: { chatId, joinedAt: { lte: createdAt }, unreadCount: { gt: 0 },
      userId: { notIn: [senderId, ...seen.map((receipt) => receipt.userId)] } },
    data: { unreadCount: { decrement: 1 } }
  });
  const syncVersion = await nextMessageVersion(tx, chatId);
  await tx.messageRevision.deleteMany({ where: { messageId: id } });
  await tx.messageMention.deleteMany({ where: { messageId: id } });
  return presentMessage(await tx.message.update({
    where: { id },
    data: { content: "", attachmentUrl: null, pinnedAt: null, deletedForEveryone: true, syncVersion },
    include: messageInclude
  }));
}
