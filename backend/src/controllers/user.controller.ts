import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { lockActiveUsers, lockUserPair } from "../services/chat-access.js";
import { ApiError } from "../utils/api-error.js";
import { pathId, webUrl } from "../utils/request-input.js";
import { emitToUser, publishChat, stopBlockedCall, stopBlockedGroupCall } from "../socket/realtime.js";
import { publicProfile, publicUserFields } from "../services/profile-visibility.js";
import { contactPair } from "../services/contacts.js";

export async function searchUsers(req: Request, res: Response) {
  const q = z.string().trim().max(191).optional().parse(req.query.q);

  if (!q) {
    return res.json({ users: [] });
  }

  const users = await prisma.user.findMany({
    where: {
      id: { not: req.user!.userId },
      deletedAt: null,
      discoverable: true,
      blockedBy: { none: { blockerId: req.user!.userId } },
      blockedUsers: { none: { blockedId: req.user!.userId } },
      OR: q.startsWith("@") ? [{ username: q.slice(1).toLowerCase() }] : [
        { name: { contains: q } },
        { username: q.toLowerCase() },
        { email: q }
      ]
    },
    select: publicUserFields,
    take: 15,
    orderBy: { name: "asc" }
  });

  return res.json({ users: users.map(publicProfile) });
}

export async function updateProfile(req: Request, res: Response) {
  const schema = z.object({
    name: z.string().trim().min(2).max(191).optional(),
    username: z.string().trim().toLowerCase().regex(/^(?:[a-z][a-z0-9_]{2,23})?$/, "Use 3–24 letters, digits, or underscores, starting with a letter")
      .transform((value) => value || null).optional(),
    about: z.string().max(160).optional(),
    avatarUrl: webUrl.optional().or(z.literal(""))
  });

  const data = schema.parse(req.body);

  const user = await prisma.user.update({
    where: { id: req.user!.userId, deletedAt: null },
    data,
    select: { ...publicUserFields, email: true, emailVerifiedAt: true }
  });

  return res.json({ user: publicProfile(user) });
}

export async function updateCover(req: Request, res: Response) {
  const { attachmentId } = z.strictObject({ attachmentId: z.uuid().nullable() }).parse(req.body);
  const userId = req.user!.userId;
  await prisma.$transaction(async (tx) => {
    await lockActiveUsers(tx, [userId]);
    const current = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { coverAttachmentId: true } });
    if (attachmentId === current.coverAttachmentId) return;
    if (attachmentId) {
      const changed = await tx.attachment.updateMany({ where: { id: attachmentId, uploaderId: userId, messageId: null, story: null,
        coverFor: null, expiresAt: { gt: new Date() }, size: { lte: 8 * 1024 * 1024 }, mimeType: { startsWith: "image/" } },
      data: { expiresAt: null } });
      if (!changed.count) throw new ApiError(409, "INVALID_ATTACHMENT", "Choose an available image up to 8 MiB.");
    }
    await tx.user.update({ where: { id: userId }, data: { coverAttachmentId: attachmentId } });
    if (current.coverAttachmentId) await tx.attachment.updateMany({ where: { id: current.coverAttachmentId }, data: { expiresAt: new Date() } });
  });
  return res.json({ coverUrl: attachmentId ? `/api/media/covers/${userId}` : null });
}

export async function blockUser(req: Request, res: Response) {
  const blockedId = pathId.parse(req.params.userId);
  const blockerId = req.user!.userId;
  if (blockedId === blockerId) throw new ApiError(400, "INVALID_INPUT", "You cannot block yourself");
  const chats = await prisma.$transaction(async (tx) => {
    await lockUserPair(tx, blockerId, blockedId);
    await tx.block.upsert({
      where: { blockerId_blockedId: { blockerId, blockedId } },
      update: {},
      create: { blockerId, blockedId }
    });
    await tx.contactLink.deleteMany({ where: contactPair(blockerId, blockedId) });
    await tx.communityMember.deleteMany({ where: {
      joinedAt: null, bannedAt: null, OR: [
        { invitedById: blockerId, userId: blockedId }, { invitedById: blockedId, userId: blockerId }
      ]
    } });
    return tx.chat.findMany({
      where: { type: "DIRECT", AND: [
        { members: { some: { userId: blockerId } } }, { members: { some: { userId: blockedId } } }
      ] },
      select: { id: true }
    });
  });
  emitToUser(blockerId, "contacts:changed", {});
  emitToUser(blockedId, "contacts:changed", {});
  emitToUser(blockerId, "communities:changed", {});
  emitToUser(blockedId, "communities:changed", {});
  stopBlockedGroupCall(blockerId, blockedId);
  await Promise.all(chats.map(({ id: chatId }) => {
    stopBlockedCall(chatId, blockerId);
    return publishChat(chatId, [
      { event: "stop_typing", payload: { chatId, userId: blockerId } },
      { event: "stop_typing", payload: { chatId, userId: blockedId } }
    ]);
  }));

  return res.json({ message: "User blocked" });
}

export async function unblockUser(req: Request, res: Response) {
  const blockedId = pathId.parse(req.params.userId);
  const blockerId = req.user!.userId;
  if (blockedId === blockerId) throw new ApiError(400, "INVALID_INPUT", "You cannot unblock yourself");
  await prisma.$transaction(async (tx) => {
    await lockUserPair(tx, blockerId, blockedId);
    await tx.block.deleteMany({ where: { blockerId, blockedId } });
  });

  return res.json({ message: "User unblocked" });
}
