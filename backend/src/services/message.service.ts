import { ChatType, MessageType } from "@prisma/client";
import { prisma } from "../prisma.js";
import { ensureChatMember } from "./chat.service.js";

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
  replyTo: {
    include: {
      sender: { select: { id: true, name: true } }
    }
  }
};


export async function getChatMessages(chatId: number, userId: number) {
  await ensureChatMember(chatId, userId);

  const messages = await prisma.message.findMany({
    where: { chatId },
    include: messageInclude,
    orderBy: [
      { createdAt: "desc" },
      { id: "desc" }
    ],
    take: 100
  });

  return messages.reverse();
}


async function ensureNotBlocked(chatId: number, senderId: number) {
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: { members: true }
  });

  if (!chat || chat.type !== ChatType.DIRECT) return;

  const receiver = chat.members.find((member) => member.userId !== senderId);
  if (!receiver) return;

  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: senderId, blockedId: receiver.userId },
        { blockerId: receiver.userId, blockedId: senderId }
      ]
    }
  });

  if (block) {
    throw new Error("Messaging is blocked for this chat");
  }
}

export async function createMessage(input: {
  chatId: number;
  senderId: number;
  content: string;
  type?: MessageType;
  attachmentUrl?: string;
  replyToId?: number;
}) {
  await ensureChatMember(input.chatId, input.senderId);
  await ensureNotBlocked(input.chatId, input.senderId);

  const message = await prisma.$transaction(async (tx) => {
    const created = await tx.message.create({
      data: {
        chatId: input.chatId,
        senderId: input.senderId,
        content: input.content,
        type: input.type || MessageType.TEXT,
        attachmentUrl: input.attachmentUrl,
        replyToId: input.replyToId
      },
      include: messageInclude
    });

    await tx.chat.update({
      where: { id: input.chatId },
      data: { latestMessageId: created.id }
    });

    await tx.chatMember.updateMany({
      where: { chatId: input.chatId, userId: { not: input.senderId } },
      data: { unreadCount: { increment: 1 } }
    });

    await tx.messageReceipt.create({
      data: {
        messageId: created.id,
        userId: input.senderId,
        deliveredAt: new Date(),
        seenAt: new Date()
      }
    });

    return created;
  });

  return message;
}

export async function markChatSeen(chatId: number, userId: number) {
  await ensureChatMember(chatId, userId);

  const messages = await prisma.message.findMany({
    where: { chatId, senderId: { not: userId } },
    select: { id: true },
    orderBy: { createdAt: "desc" },
    take: 100
  });

  await prisma.$transaction([
    prisma.chatMember.update({
      where: { chatId_userId: { chatId, userId } },
      data: { unreadCount: 0 }
    }),
    ...messages.map((message) =>
      prisma.messageReceipt.upsert({
        where: { messageId_userId: { messageId: message.id, userId } },
        update: { seenAt: new Date(), deliveredAt: new Date() },
        create: { messageId: message.id, userId, seenAt: new Date(), deliveredAt: new Date() }
      })
    )
  ]);

  return { chatId, userId };
}

export async function editMessage(messageId: number, userId: number, content: string) {
  const message = await prisma.message.findUnique({ where: { id: messageId } });

  if (!message || message.senderId !== userId) {
    throw new Error("Message not found or not owned by you");
  }

  return prisma.message.update({
    where: { id: messageId },
    data: { content, isEdited: true, editedAt: new Date() },
    include: messageInclude
  });
}

export async function deleteMessageForEveryone(messageId: number, userId: number) {
  const message = await prisma.message.findUnique({ where: { id: messageId } });

  if (!message || message.senderId !== userId) {
    throw new Error("Message not found or not owned by you");
  }

  return prisma.message.update({
    where: { id: messageId },
    data: { content: "", attachmentUrl: null, deletedForEveryone: true },
    include: messageInclude
  });
}
