import { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { ApiError } from "../utils/api-error.js";

export async function ensureChatMember(chatId: number, userId: number, db: Prisma.TransactionClient = prisma) {
  const member = await db.chatMember.findUnique({ where: { chatId_userId: { chatId, userId } } });
  if (!member) throw new ApiError(404, "CHAT_NOT_FOUND", "Chat not found");
  return member;
}

export async function withChatLock<T>(chatId: number, action: (tx: Prisma.TransactionClient) => Promise<T>) {
  return withChatLocks([chatId], action);
}

export async function withChatLocks<T>(chatIds: number[], action: (tx: Prisma.TransactionClient) => Promise<T>) {
  const ids = [...new Set(chatIds)].sort((a, b) => a - b);
  return prisma.$transaction(async (tx) => {
    // Every membership change, message mutation, and chat publication takes this lock.
    const rows = await tx.$queryRaw<{ id: number }[]>`
      SELECT id FROM Chat WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE
    `;
    if (rows.length !== ids.length) throw new ApiError(404, "CHAT_NOT_FOUND", "Chat not found");
    return action(tx);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function lockUserPair(tx: Prisma.TransactionClient, first: number, second: number) {
  await lockActiveUsers(tx, [first, second]);
}

export async function lockActiveUsers(tx: Prisma.TransactionClient, ids: number[]) {
  const users = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM User WHERE id IN (${Prisma.join(ids)}) AND deletedAt IS NULL ORDER BY id FOR UPDATE
  `;
  if (users.length !== new Set(ids).size) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
}

export async function ensurePairCanInteract(tx: Prisma.TransactionClient, userId: number, peerId: number) {
  await lockUserPair(tx, userId, peerId);
  // A locking read observes a block committed while this transaction waited for the pair lock.
  const blocks = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM Block
    WHERE (blockerId = ${userId} AND blockedId = ${peerId})
       OR (blockerId = ${peerId} AND blockedId = ${userId})
    LIMIT 1 FOR UPDATE
  `;
  if (blocks.length) throw new ApiError(403, "INTERACTION_BLOCKED", "Interaction is blocked for this chat");
}

export async function authorizeChatAction(tx: Prisma.TransactionClient, chatId: number, userId: number, directOnly = false) {
  await ensureChatMember(chatId, userId, tx);
  const chat = await tx.chat.findUniqueOrThrow({
    where: { id: chatId },
    select: { type: true, members: { select: { userId: true } } }
  });
  if (chat.type === "DIRECT") {
    if (chat.members.length !== 2) throw new ApiError(409, "INVALID_DIRECT_CHAT", "Direct chat membership is unavailable");
    const peerId = chat.members.find((member) => member.userId !== userId)!.userId;
    await ensurePairCanInteract(tx, userId, peerId);
    return peerId;
  }
  if (directOnly) throw new ApiError(403, "DIRECT_CHAT_REQUIRED", "Calls require a direct chat");
  return undefined;
}

export async function ensurePublisher(tx: Prisma.TransactionClient, chatId: number, userId: number,
  group?: { communityId: number | null; membersCanSend: boolean; type: "DIRECT" | "GROUP" }) {
  const { communityId, membersCanSend, type } = group ?? await tx.chat.findUniqueOrThrow({
    where: { id: chatId }, select: { communityId: true, membersCanSend: true, type: true }
  });
  if (!communityId && (type !== "GROUP" || membersCanSend)) return;
  if ((await ensureChatMember(chatId, userId, tx)).role === "ADMIN") return;
  throw communityId
    ? new ApiError(403, "CHANNEL_READ_ONLY", "Only channel admins can publish messages.")
    : new ApiError(403, "GROUP_READ_ONLY", "Only group admins can publish messages.");
}
