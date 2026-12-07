import { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { ApiError } from "../utils/api-error.js";
import { ensurePairCanInteract, lockActiveUsers, withChatLock } from "./chat-access.js";
import { contactPair } from "./contacts.js";
import { removeGroupMembership } from "./chat.service.js";

export const missingCommunity = () => new ApiError(404, "COMMUNITY_NOT_FOUND", "Community not found");
const denied = () => new ApiError(403, "COMMUNITY_ADMIN_REQUIRED", "Only a community admin can do that.");
const missingChannel = () => new ApiError(404, "CHANNEL_NOT_FOUND", "Channel not found");

export async function membership(tx: Prisma.TransactionClient, communityId: number, userId: number, admin = false) {
  const row = await tx.communityMember.findUnique({ where: { communityId_userId: { communityId, userId } } });
  if (!row?.joinedAt || row.bannedAt) throw missingCommunity();
  if (admin && row.role !== "ADMIN") throw denied();
  return row;
}

export async function withCommunity<T>(id: number, action: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM Community WHERE id = ${id} FOR UPDATE`;
    if (!rows.length) throw missingCommunity();
    return action(tx);
  }, { isolationLevel: "ReadCommitted" });
}

export async function joinCommunity(communityId: number, userId: number) {
  return withCommunity(communityId, async (tx) => {
    await lockActiveUsers(tx, [userId]);
    const community = await tx.community.findUniqueOrThrow({ where: { id: communityId }, select: { public: true } });
    const key = { communityId_userId: { communityId, userId } };
    const row = await tx.communityMember.findUnique({ where: key });
    if (row?.bannedAt || (!row?.joinedAt && !row?.invitedById && !community.public)) throw missingCommunity();
    if (!row?.joinedAt) await tx.communityMember.upsert({ where: key, update: { joinedAt: new Date(), invitedById: null },
      create: { communityId, userId, joinedAt: new Date() } });
  });
}

export async function inviteToCommunity(communityId: number, userId: number, target: number) {
  if (userId === target) throw new ApiError(400, "INVALID_INPUT", "Choose another contact.");
  return withCommunity(communityId, async (tx) => {
    await membership(tx, communityId, userId, true);
    await ensurePairCanInteract(tx, userId, target);
    if (!await tx.contactLink.findFirst({ where: { ...contactPair(userId, target), state: "ACCEPTED" }, select: { lowerUserId: true } })) {
      throw new ApiError(403, "CONTACT_REQUIRED", "Invite someone from your contacts.");
    }
    const key = { communityId_userId: { communityId, userId: target } };
    const previous = await tx.communityMember.findUnique({ where: key });
    if (previous?.bannedAt) throw new ApiError(409, "COMMUNITY_BANNED", "Remove the community ban before inviting this contact.");
    if (!previous?.joinedAt) {
      await tx.communityMember.upsert({ where: key, create: { communityId, userId: target, invitedById: userId },
        update: { invitedById: userId } });
    }
  });
}

export async function joinChannel(communityId: number, chatId: number, userId: number, invitee?: number) {
  return withChatLock(chatId, async (tx) => {
    await membership(tx, communityId, userId);
    const channel = await tx.chat.findFirst({ where: { id: chatId, communityId },
      select: { privateChannel: true, members: { where: { userId }, select: { role: true } } } });
    if (!channel || channel.privateChannel && !channel.members.length) throw missingChannel();
    if (invitee !== undefined) {
      if (channel.members[0]?.role !== "ADMIN") throw denied();
      await membership(tx, communityId, invitee);
      if (invitee !== userId) {
        await ensurePairCanInteract(tx, userId, invitee);
        if (!await tx.contactLink.findFirst({ where: { ...contactPair(userId, invitee), state: "ACCEPTED" }, select: { lowerUserId: true } })) {
          throw new ApiError(403, "CONTACT_REQUIRED", "Choose a contact who already joined this community.");
        }
      }
    }
    const target = invitee ?? userId;
    await lockActiveUsers(tx, [target]);
    // Recheck community membership after taking the account lock used by removal.
    await membership(tx, communityId, target);
    await tx.chatMember.upsert({ where: { chatId_userId: { chatId, userId: target } },
      create: { chatId, userId: target }, update: {} });
  });
}

export async function leaveCommunity(communityId: number, userId: number, target: number) {
  const channels = await prisma.chat.findMany({ where: { communityId, members: { some: { userId: target } } }, select: { id: true } });
  const ids = channels.map(({ id }) => id);
  // Channel locks precede account locks throughout chat publication and membership changes.
  const action = async (tx: Prisma.TransactionClient) => {
    if (userId !== target) await membership(tx, communityId, userId, true);
    await lockActiveUsers(tx, [target]);
    const key = { communityId_userId: { communityId, userId: target } };
    const row = await tx.communityMember.findUnique({ where: key });
    if (!row || row.bannedAt) throw missingCommunity();
    const current = await tx.chat.findMany({ where: { communityId, members: { some: { userId: target } } }, select: { id: true } });
    if (current.some(({ id }) => !ids.includes(id))) throw new ApiError(409, "RETRY_REQUEST", "Channel membership changed. Try again.");
    for (const { id } of current) await removeGroupMembership(tx, id, target);
    await removeCommunityMembership(tx, communityId, target);
    if (userId !== target) await tx.communityMember.create({ data: { communityId, userId: target, bannedAt: new Date() } });
    return current;
  };
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM Community WHERE id = ${communityId} FOR UPDATE`;
    if (!locked.length) throw missingCommunity();
    if (ids.length) {
      await tx.$queryRaw`SELECT id FROM Chat WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    }
    return action(tx);
  }, { isolationLevel: "ReadCommitted" });
}

export async function removeCommunityMembership(tx: Prisma.TransactionClient, communityId: number, userId: number) {
  const removed = await tx.communityMember.delete({ where: { communityId_userId: { communityId, userId } } });
  if (removed.role !== "ADMIN") return;
  if (await tx.communityMember.count({ where: { communityId, role: "ADMIN", joinedAt: { not: null } } })) return;
  const next = await tx.communityMember.findFirst({ where: { communityId, joinedAt: { not: null } },
    orderBy: [{ joinedAt: "asc" }, { userId: "asc" }], select: { userId: true } });
  if (next) {
    await tx.communityMember.update({ where: { communityId_userId: { communityId, userId: next.userId } }, data: { role: "ADMIN" } });
  } else {
    await tx.community.update({ where: { id: communityId }, data: { public: false } });
    await tx.communityMember.deleteMany({ where: { communityId, joinedAt: null } });
  }
}
