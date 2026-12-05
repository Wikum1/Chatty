import { createHash } from "node:crypto";
import { MessageType, type Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { authorizeChatAction, ensureChatMember, withChatLock } from "./chat-access.js";
import { ApiError } from "../utils/api-error.js";
import { readStructuredMessage, storedPollOptionCount, validateStructuredMessage } from "../utils/message-input.js";
import { nextMessageVersion } from "./message-version.js";

export const messageInclude = {
  sender: {
    select: {
      id: true,
      name: true,
      avatarUrl: true,
      isOnline: true
    }
  },
  reactions: true,
  receipts: true,
  attachment: { select: { fileName: true, mimeType: true, size: true } },
  replyTo: {
    omit: { requestFingerprint: true },
    include: {
      sender: { select: { id: true, name: true } }
    }
  }
} as const;

export function presentMessage(message: Prisma.MessageGetPayload<{ include: typeof messageInclude }>) {
  const { requestFingerprint: _fingerprint, ...publicMessage } = message;
  const hasAttachment = !message.deletedForEveryone && (message.attachment || message.attachmentUrl);
  const reply = message.replyTo?.chatId === message.chatId ? message.replyTo : null;
  return {
    ...publicMessage,
    replyToId: reply?.id ?? null,
    replyTo: reply ? {
      ...reply, attachmentUrl: reply.attachmentUrl && !reply.deletedForEveryone ? `/api/media/messages/${reply.id}` : null
    } : null,
    attachment: hasAttachment ? message.attachment : null,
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

    if (input.replyToId !== undefined) {
      const reply = await tx.message.findFirst({
        where: {
          id: input.replyToId,
          chatId: input.chatId,
          deletedForEveryone: false
        }
      });

      if (!reply) {
        throw new ApiError(400, "INVALID_REPLY", "Invalid reply message");
      }
    }

    const syncVersion = await nextMessageVersion(tx, input.chatId);
    const created = await tx.message.create({
      data: {
        chatId: input.chatId,
        senderId: input.senderId,
        content,
        type,
        replyToId: input.replyToId,
        clientMessageId: input.clientMessageId,
        requestFingerprint,
        syncVersion
      }
    });

    if (input.attachmentId) {
      const result = await tx.attachment.updateMany({
        where: {
          id: input.attachmentId,
          uploaderId: input.senderId,
          messageId: null,
          expiresAt: { gt: new Date() },
          ...attachmentTypeFilter(type, card?.kind)
        },
        data: {
          messageId: created.id,
          expiresAt: null
        }
      });

      if (result.count !== 1) {
        throw new ApiError(409, "INVALID_ATTACHMENT", "Invalid or unavailable attachment");
      }
    }

    await tx.chat.update({
      where: { id: input.chatId },
      data: { latestMessageId: created.id }
    });

    await tx.chatMember.updateMany({
      where: {
        chatId: input.chatId,
        userId: { not: input.senderId }
      },
      data: {
        unreadCount: { increment: 1 }
      }
    });

    const recipients = await tx.chatMember.findMany({
      where: { chatId: input.chatId, userId: { not: input.senderId } }, select: { userId: true }
    });
    if (recipients.length) {
      await tx.messageReceipt.createMany({ data: recipients.map(({ userId }) => ({ messageId: created.id, userId })) });
    }

    const message = presentMessage(await tx.message.findUniqueOrThrow({
      where: { id: created.id },
      include: messageInclude
    }));
    return { message, created: true };
  });
}

function attachmentTypeFilter(type: MessageType, kind: string | undefined): Prisma.AttachmentWhereInput {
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
    if (message.deletedForEveryone || readStructuredMessage(message.content)?.success ||
      storedPollOptionCount(message.content) || readStructuredMessage(content)) {
      throw new ApiError(409, "MESSAGE_NOT_EDITABLE", "This message cannot be edited");
    }
    const syncVersion = await nextMessageVersion(tx, message.chatId);
    return presentMessage(await tx.message.update({
      where: { id: messageId },
      data: { content, isEdited: true, editedAt: new Date(), syncVersion },
      include: messageInclude
    }));
  });
}

export async function deleteMessageForEveryone(messageId: number, userId: number) {
  return withChatLock(await findMessageChat(messageId, userId), async (tx) => {
    const message = await findOwnedMessage(tx, messageId, userId);
    await ensureChatMember(message.chatId, userId, tx);
    if (message.deletedForEveryone) {
      return presentMessage(await tx.message.findUniqueOrThrow({ where: { id: messageId }, include: messageInclude }));
    }
    const seen = await tx.messageReceipt.findMany({ where: { messageId, seenAt: { not: null } }, select: { userId: true } });
    await tx.chatMember.updateMany({
      where: { chatId: message.chatId, joinedAt: { lte: message.createdAt }, unreadCount: { gt: 0 },
        userId: { notIn: [userId, ...seen.map((receipt) => receipt.userId)] } },
      data: { unreadCount: { decrement: 1 } }
    });
    const syncVersion = await nextMessageVersion(tx, message.chatId);
    return presentMessage(await tx.message.update({
      where: { id: messageId },
      data: { content: "", attachmentUrl: null, deletedForEveryone: true, syncVersion },
      include: messageInclude
    }));
  });
}
