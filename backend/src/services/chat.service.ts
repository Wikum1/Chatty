import { ChatType, MemberRole } from "@prisma/client";
import { prisma } from "../prisma.js";
import { ApiError } from "../utils/api-error.js";
import { ensureChatMember, ensurePairCanInteract, lockUserPair, withChatLock } from "./chat-access.js";
export { ensureChatMember } from "./chat-access.js";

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
    omit: { requestFingerprint: true },
    include: {
      sender: {
        select: { id: true, name: true, avatarUrl: true }
      }
    }
  }
};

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
    throw new ApiError(400, "INVALID_INPUT", "You cannot chat with yourself");
  }

  return prisma.$transaction(async (tx) => {
    await lockUserPair(tx, myUserId, otherUserId);
    const existing = await tx.chat.findFirst({
      where: {
        type: ChatType.DIRECT,
        AND: [
          { members: { some: { userId: myUserId } } },
          { members: { some: { userId: otherUserId } } }
        ]
      },
      include: chatInclude
    });
    if (existing) return existing;

    await ensurePairCanInteract(tx, myUserId, otherUserId);
    return tx.chat.create({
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
  });
}

export async function createGroupChat(ownerId: number, title: string, memberIds: number[], imageUrl?: string) {
  const uniqueMemberIds = Array.from(new Set([ownerId, ...memberIds]));

  if (uniqueMemberIds.length < 2) {
    throw new ApiError(400, "INVALID_INPUT", "A group needs at least 2 members");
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

export async function addMemberToGroup(chatId: number, requesterId: number, userId: number) {
  return withChatLock(chatId, async (tx) => {
    const requester = await ensureChatMember(chatId, requesterId, tx);
    const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId }, select: { type: true } });
    if (chat.type !== "GROUP") throw new ApiError(403, "GROUP_REQUIRED", "Membership changes require a group chat");
    if (requester.role !== "ADMIN") throw new ApiError(403, "GROUP_ADMIN_REQUIRED", "Only group admins can add members");
    return tx.chatMember.create({ data: { chatId, userId } });
  });
}

export async function removeMemberFromGroup(chatId: number, requesterId: number, userId: number) {
  return withChatLock(chatId, async (tx) => {
    const requester = await ensureChatMember(chatId, requesterId, tx);
    const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId }, select: { type: true } });
    if (chat.type !== "GROUP") throw new ApiError(403, "GROUP_REQUIRED", "Membership changes require a group chat");
    if (requester.role !== "ADMIN" && requesterId !== userId) {
      throw new ApiError(403, "GROUP_ADMIN_REQUIRED", "Only group admins can remove another member");
    }
    const removed = await tx.chatMember.delete({ where: { chatId_userId: { chatId, userId } } });
    if (removed.role !== "ADMIN") return;
    if (await tx.chatMember.count({ where: { chatId, role: "ADMIN" } })) return;
    const successor = await tx.chatMember.findFirst({
      where: { chatId },
      orderBy: [{ joinedAt: "asc" }, { userId: "asc" }]
    });
    if (successor?.role === "MEMBER") {
      await tx.chatMember.update({
        where: { chatId_userId: { chatId, userId: successor.userId } }, data: { role: "ADMIN" }
      });
    }
  });
}
