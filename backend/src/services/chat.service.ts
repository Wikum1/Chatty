import { ChatType, MemberRole } from "@prisma/client";
import { prisma } from "../prisma.js";

export const chatInclude = {
  members: {
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          avatarUrl: true,
          about: true,
          isOnline: true,
          lastSeen: true
        }
      }
    }
  },
  latestMessage: {
    include: {
      sender: {
        select: { id: true, name: true, avatarUrl: true }
      }
    }
  }
};

export async function ensureChatMember(chatId: number, userId: number) {
  const member = await prisma.chatMember.findUnique({
    where: { chatId_userId: { chatId, userId } }
  });

  if (!member) {
    throw new Error("You are not a member of this chat");
  }

  return member;
}

export async function getMyChats(userId: number) {
  return prisma.chat.findMany({
    where: {
      members: { some: { userId } }
    },
    include: chatInclude,
    orderBy: { updatedAt: "desc" }
  });
}

export async function createOrGetDirectChat(myUserId: number, otherUserId: number) {
  if (myUserId === otherUserId) {
    throw new Error("You cannot chat with yourself");
  }

  const existing = await prisma.chat.findFirst({
    where: {
      type: ChatType.DIRECT,
      AND: [
        { members: { some: { userId: myUserId } } },
        { members: { some: { userId: otherUserId } } }
      ]
    },
    include: chatInclude
  });

  if (existing) {
    return prisma.chat.update({
      where: { id: existing.id },
      data: { updatedAt: new Date() },
      include: chatInclude
    });
  }

  return prisma.chat.create({
    data: {
      type: ChatType.DIRECT,
      createdById: myUserId,
      members: {
        create: [
          { userId: myUserId, role: MemberRole.ADMIN },
          { userId: otherUserId, role: MemberRole.MEMBER }
        ]
      }
    },
    include: chatInclude
  });
}

export async function createGroupChat(ownerId: number, title: string, memberIds: number[], imageUrl?: string) {
  const uniqueMemberIds = Array.from(new Set([ownerId, ...memberIds]));

  if (uniqueMemberIds.length < 2) {
    throw new Error("A group needs at least 2 members");
  }

  return prisma.chat.create({
    data: {
      type: ChatType.GROUP,
      title,
      imageUrl,
      createdById: ownerId,
      members: {
        create: uniqueMemberIds.map((userId) => ({
          userId,
          role: userId === ownerId ? MemberRole.ADMIN : MemberRole.MEMBER
        }))
      }
    },
    include: chatInclude
  });
}
