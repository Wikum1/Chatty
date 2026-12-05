import { MessageType, type Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { authorizeChatAction, ensureChatMember, withChatLock } from "./chat-access.js";
import { ApiError } from "../utils/api-error.js";
import { readStructuredMessage, storedPollOptionCount, validateStructuredMessage } from "../utils/message-input.js";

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
    include: {
      sender: { select: { id: true, name: true } }
    }
  }
} as const;

export function presentMessage(message: Prisma.MessageGetPayload<{ include: typeof messageInclude }>) {
  const hasAttachment = !message.deletedForEveryone && (message.attachment || message.attachmentUrl);
  const reply = message.replyTo?.chatId === message.chatId ? message.replyTo : null;
  return {
    ...message,
    replyToId: reply?.id ?? null,
    replyTo: reply ? {
      ...reply, attachmentUrl: reply.attachmentUrl && !reply.deletedForEveryone ? `/api/media/messages/${reply.id}` : null
    } : null,
    attachment: hasAttachment ? message.attachment : null,
    attachmentUrl: hasAttachment ? `/api/media/messages/${message.id}` : null
  };
}

export async function getChatMessages(chatId: number, userId: number) {
  return withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, userId, tx);
    const messages = await tx.message.findMany({
      where: { chatId },
      include: messageInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 100
    });
    return messages.reverse().map(presentMessage);
  });
}


export async function createMessage(input: {
  chatId: number;
  senderId: number;
  content: string;
  type?: MessageType;
  attachmentId?: string;
  replyToId?: number;
}) {
  const type = input.type || MessageType.TEXT;
  if (type === MessageType.SYSTEM) throw new ApiError(400, "INVALID_MESSAGE", "Invalid message type");
  const card = validateStructuredMessage(input.content, type);

  return withChatLock(input.chatId, async (tx) => {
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

    const created = await tx.message.create({
      data: {
        chatId: input.chatId,
        senderId: input.senderId,
        content: card ? JSON.stringify(card) : input.content,
        type,
        replyToId: input.replyToId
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

    await tx.messageReceipt.create({
      data: {
        messageId: created.id,
        userId: input.senderId,
        deliveredAt: new Date(),
        seenAt: new Date()
      }
    });

    return presentMessage(await tx.message.findUniqueOrThrow({
      where: { id: created.id },
      include: messageInclude
    }));
  });
}

function attachmentTypeFilter(type: MessageType, kind: string | undefined): Prisma.AttachmentWhereInput {
  if (type === MessageType.IMAGE) return { mimeType: { startsWith: "image/" } };
  if (type === MessageType.AUDIO) return { mimeType: { startsWith: "audio/" } };
  if (kind === "video") return { mimeType: { startsWith: "video/" } };
  const excluded = kind === "document" ? ["image/", "audio/", "video/"] : ["image/", "audio/"];
  return { NOT: excluded.map((prefix) => ({ mimeType: { startsWith: prefix } })) };
}

export async function markChatSeen(chatId: number, userId: number) {
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, userId);
    const messages = await tx.message.findMany({
      where: { chatId, senderId: { not: userId } },
      select: { id: true },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    await tx.chatMember.update({
      where: { chatId_userId: { chatId, userId } },
      data: { unreadCount: 0 }
    });
    await Promise.all(messages.map((message) =>
      tx.messageReceipt.upsert({
        where: { messageId_userId: { messageId: message.id, userId } },
        update: { seenAt: new Date(), deliveredAt: new Date() },
        create: { messageId: message.id, userId, seenAt: new Date(), deliveredAt: new Date() }
      })
    ));
    return { chatId, userId };
  });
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
    return presentMessage(await tx.message.update({
      where: { id: messageId },
      data: { content, isEdited: true, editedAt: new Date() },
      include: messageInclude
    }));
  });
}

export async function deleteMessageForEveryone(messageId: number, userId: number) {
  return withChatLock(await findMessageChat(messageId, userId), async (tx) => {
    const message = await findOwnedMessage(tx, messageId, userId);
    await ensureChatMember(message.chatId, userId, tx);
    return presentMessage(await tx.message.update({
      where: { id: messageId },
      data: { content: "", attachmentUrl: null, deletedForEveryone: true },
      include: messageInclude
    }));
  });
}
