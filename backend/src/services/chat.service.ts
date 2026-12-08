import { ChatType, MemberRole, type Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { ApiError } from "../utils/api-error.js";
import { ensureChatMember, ensurePairCanInteract, lockActiveUsers, lockUserPair, withChatLock } from "./chat-access.js";
import { isMessageGone } from "./message.service.js";
import { publicProfile, publicUserFields } from "./profile-visibility.js";
export { ensureChatMember } from "./chat-access.js";

export const chatInclude = {
  members: {
    omit: { wallpaperUrl: true, bubbleTheme: true },
    include: {
      user: { select: publicUserFields }
    }
  },
  latestMessage: {
    omit: { requestFingerprint: true, sharedAttachmentId: true },
    include: {
      attachment: { select: { fileName: true, mimeType: true, size: true } },
      sharedAttachment: { select: { fileName: true, mimeType: true, size: true } },
      sender: {
        select: { id: true, name: true, avatarUrl: true }
      }
    }
  }
} as const;

function presentChat(chat: Prisma.ChatGetPayload<{ include: typeof chatInclude }>, viewerId: number) {
  const { latestMessage, ...fields } = chat;
  const members = chat.members.map((member) => ({
    ...member, isMuted: member.userId === viewerId && member.isMuted, user: publicProfile(member.user)
  }));
  if (!latestMessage) return { ...fields, members, latestMessage: null };
  const { sharedAttachment, ...message } = latestMessage;
  if (isMessageGone(message)) {
    return { ...fields, members, latestMessage: { ...message, content: "", attachment: null, attachmentUrl: null, deletedForEveryone: true } };
  }
  return { ...fields, members, latestMessage: {
    ...message, attachment: message.attachment ?? sharedAttachment, attachmentUrl: null
  } };
}

export async function getMyChats(userId: number) {
  const chats = await prisma.chat.findMany({
    where: {
      members: { some: { userId } }
    },
    include: chatInclude,
    orderBy: { updatedAt: "desc" }
  });
  return chats.map((chat) => presentChat(chat, userId));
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
    if (existing) return presentChat(existing, myUserId);

    await ensurePairCanInteract(tx, myUserId, otherUserId);
    const chat = await tx.chat.create({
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
    return presentChat(chat, myUserId);
  });
}

export async function createGroupChat(ownerId: number, title: string, memberIds: number[], imageUrl?: string) {
  const uniqueMemberIds = Array.from(new Set([ownerId, ...memberIds]));

  if (uniqueMemberIds.length < 2) {
    throw new ApiError(400, "INVALID_INPUT", "A group needs at least 2 members");
  }

  const chat = await prisma.$transaction(async (tx) => {
    await lockActiveUsers(tx, uniqueMemberIds);
    return tx.chat.create({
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
  });
  return presentChat(chat, ownerId);
}

export async function addMemberToGroup(chatId: number, requesterId: number, userId: number) {
  return withChatLock(chatId, async (tx) => {
    const requester = await ensureChatMember(chatId, requesterId, tx);
    const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId }, select: { type: true, communityId: true, membersCanInvite: true } });
    if (chat.type !== "GROUP") throw new ApiError(403, "GROUP_REQUIRED", "Membership changes require a group chat");
    if (chat.communityId) throw new ApiError(403, "COMMUNITY_CHANNEL", "Manage channel membership from Communities.");
    if (requester.role !== "ADMIN" && !chat.membersCanInvite) throw new ApiError(403, "GROUP_ADMIN_REQUIRED", "Only group admins can add members");
    await ensurePairCanInteract(tx, requesterId, userId);
    return tx.chatMember.create({ data: { chatId, userId } });
  });
}

async function requireGroupAdmin(tx: Prisma.TransactionClient, chatId: number, userId: number) {
  const actor = await ensureChatMember(chatId, userId, tx);
  const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId }, select: { type: true, communityId: true } });
  if (chat.type !== "GROUP" || chat.communityId) throw new ApiError(403, "GROUP_REQUIRED", "This action requires a group chat.");
  if (actor.role !== "ADMIN") throw new ApiError(403, "GROUP_ADMIN_REQUIRED", "Only group admins can change permissions.");
}

export async function updateGroupRules(chatId: number, userId: number,
  changes: Partial<{ membersCanSend: boolean; membersCanInvite: boolean; membersCanPin: boolean }>) {
  return withChatLock(chatId, async (tx) => {
    await requireGroupAdmin(tx, chatId, userId);
    return tx.chat.update({ where: { id: chatId }, data: changes,
      select: { membersCanSend: true, membersCanInvite: true, membersCanPin: true } });
  });
}

export async function updateGroupMemberRole(chatId: number, userId: number, targetId: number, role: MemberRole) {
  return withChatLock(chatId, async (tx) => {
    await requireGroupAdmin(tx, chatId, userId);
    const target = await ensureChatMember(chatId, targetId, tx);
    if (role === target.role) return;
    if (role === "MEMBER" && await tx.chatMember.count({ where: { chatId, role: "ADMIN" } }) <= 1) {
      throw new ApiError(409, "LAST_GROUP_ADMIN", "Choose another admin before removing this role.");
    }
    await tx.chatMember.update({ where: { chatId_userId: { chatId, userId: targetId } }, data: { role } });
  });
}

export async function removeMemberFromGroup(chatId: number, requesterId: number, userId: number) {
  return withChatLock(chatId, async (tx) => {
    const requester = await ensureChatMember(chatId, requesterId, tx);
    const chat = await tx.chat.findUniqueOrThrow({ where: { id: chatId }, select: { type: true, communityId: true } });
    if (chat.type !== "GROUP") throw new ApiError(403, "GROUP_REQUIRED", "Membership changes require a group chat");
    if (chat.communityId) throw new ApiError(403, "COMMUNITY_CHANNEL", "Manage channel membership from Communities.");
    if (requester.role !== "ADMIN" && requesterId !== userId) {
      throw new ApiError(403, "GROUP_ADMIN_REQUIRED", "Only group admins can remove another member");
    }
    await removeGroupMembership(tx, chatId, userId);
  });
}

export async function removeGroupMembership(tx: Prisma.TransactionClient, chatId: number, userId: number) {
  const removed = await tx.chatMember.delete({ where: { chatId_userId: { chatId, userId } } });
  if (removed.role !== "ADMIN" || await tx.chatMember.count({ where: { chatId, role: "ADMIN" } })) return;
  const successor = await tx.chatMember.findFirst({ where: { chatId }, orderBy: [{ joinedAt: "asc" }, { userId: "asc" }] });
  if (successor?.role === "MEMBER") {
    await tx.chatMember.update({ where: { chatId_userId: { chatId, userId: successor.userId } }, data: { role: "ADMIN" } });
  }
}
