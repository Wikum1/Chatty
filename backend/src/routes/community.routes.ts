import { Router } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { requireAuth } from "../middleware/auth.js";
import { emitToUser, publishChat } from "../socket/realtime.js";
import { ensureChatMember, lockActiveUsers, withChatLock } from "../services/chat-access.js";
import { removeGroupMembership } from "../services/chat.service.js";
import { ApiError } from "../utils/api-error.js";
import { inviteToCommunity, joinChannel, joinCommunity, leaveCommunity, membership, missingCommunity, withCommunity } from "../services/community.js";
import { entityId, pathId } from "../utils/request-input.js";
import { rateLimit } from "../utils/rate-limit.js";

const title = z.string().trim().min(2).max(100);
const publicCommunity = { id: true, title: true, description: true, public: true } as const;
const channel = { id: true, title: true, privateChannel: true } as const;
const owner = (req: Express.Request) => String(req.user!.userId);
const changeLimit = rateLimit(25, 60_000, owner);
export const communityRouter = Router();
communityRouter.use(requireAuth, rateLimit(90, 60_000, owner));

communityRouter.get("/", async (req, res) => {
  const userId = req.user!.userId;
  const { q, before } = z.object({ q: z.string().trim().max(100).optional(), before: pathId.optional() }).parse(req.query);
  const rows = await prisma.community.findMany({
    where: { id: { gt: before }, title: { contains: q },
      AND: [{ members: { none: { userId, bannedAt: { not: null } } } }, { OR: [{ public: true }, { members: { some: { userId } } }] }] },
    orderBy: { id: "asc" }, take: 51,
    select: { ...publicCommunity, members: { where: { userId }, select: { role: true, joinedAt: true } } }
  });
  return res.json({ entries: rows.slice(0, 50).map(({ members, ...community }) => ({
    ...community, member: members[0] ?? null
  })), before: rows.length > 50 ? rows[49].id : null });
});

communityRouter.post("/", changeLimit, async (req, res) => {
  const userId = req.user!.userId;
  const data = z.strictObject({ title, description: z.string().trim().max(400).default(""), public: z.boolean().default(false) }).parse(req.body);
  const created = await prisma.$transaction(async (tx) => {
    await lockActiveUsers(tx, [userId]);
    return tx.community.create({ data: { ...data, members: { create: { userId, role: "ADMIN", joinedAt: new Date() } } }, select: publicCommunity });
  });
  res.status(201).json({ community: created });
});

communityRouter.post("/:id/join", changeLimit, async (req, res) => {
  await joinCommunity(pathId.parse(req.params.id), req.user!.userId);
  res.status(204).end();
});

communityRouter.post("/:id/invite", changeLimit, async (req, res) => {
  const { userId } = z.strictObject({ userId: entityId }).parse(req.body);
  await inviteToCommunity(pathId.parse(req.params.id), req.user!.userId, userId);
  emitToUser(userId, "communities:changed", {});
  res.status(204).end();
});

communityRouter.delete("/:id/members/:userId", changeLimit, async (req, res) => {
  const id = pathId.parse(req.params.id);
  const userId = pathId.parse(req.params.userId);
  const channels = await leaveCommunity(id, req.user!.userId, userId);
  for (const { id: chatId } of channels) void publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }], { removedUserId: userId });
  emitToUser(userId, "communities:changed", {});
  res.status(204).end();
});

communityRouter.get("/:id/channels", async (req, res) => {
  const id = pathId.parse(req.params.id);
  const userId = req.user!.userId;
  const before = pathId.optional().parse(req.query.before);
  const result = await withCommunity(id, async (tx) => {
    const member = await membership(tx, id, userId);
    const channels = await tx.chat.findMany({ where: { communityId: id, id: { gt: before },
      OR: [{ privateChannel: false }, { members: { some: { userId } } }] }, orderBy: { id: "asc" }, take: 51,
    select: { ...channel, members: { where: { userId }, select: { role: true } } } });
    return { role: member.role, entries: channels.slice(0, 50).map(({ members, ...item }) => ({ ...item, role: members[0]?.role ?? null })),
      before: channels.length > 50 ? channels[49].id : null };
  });
  res.json(result);
});

communityRouter.post("/:id/channels", changeLimit, async (req, res) => {
  const communityId = pathId.parse(req.params.id);
  const userId = req.user!.userId;
  const data = z.strictObject({ title, privateChannel: z.boolean().default(true) }).parse(req.body);
  const created = await withCommunity(communityId, async (tx) => {
    await membership(tx, communityId, userId, true);
    await lockActiveUsers(tx, [userId]);
    return tx.chat.create({ data: { ...data, communityId, type: "GROUP", createdById: userId,
      members: { create: { userId, role: "ADMIN" } } }, select: channel });
  });
  res.status(201).json({ channel: created });
});

communityRouter.post("/:id/channels/:chatId/join", changeLimit, async (req, res) => {
  const chatId = pathId.parse(req.params.chatId);
  await joinChannel(pathId.parse(req.params.id), chatId, req.user!.userId);
  void publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }]);
  res.status(204).end();
});

communityRouter.post("/:id/channels/:chatId/invite", changeLimit, async (req, res) => {
  const chatId = pathId.parse(req.params.chatId);
  const { userId } = z.strictObject({ userId: entityId }).parse(req.body);
  await joinChannel(pathId.parse(req.params.id), chatId, req.user!.userId, userId);
  emitToUser(userId, "communities:changed", {});
  void publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }]);
  res.status(204).end();
});

communityRouter.delete("/:id/channels/:chatId/members/:userId", changeLimit, async (req, res) => {
  const id = pathId.parse(req.params.id);
  const chatId = pathId.parse(req.params.chatId);
  const target = pathId.parse(req.params.userId);
  const userId = req.user!.userId;
  await withChatLock(chatId, async (tx) => {
    if (!await tx.chat.findFirst({ where: { id: chatId, communityId: id }, select: { id: true } })) throw missingCommunity();
    await membership(tx, id, userId);
    const actor = await ensureChatMember(chatId, userId, tx);
    const member = userId === target ? actor : await ensureChatMember(chatId, target, tx);
    if (userId !== target && actor.role !== "ADMIN") throw new ApiError(403, "CHANNEL_ADMIN_REQUIRED", "Only channel admins can remove members.");
    if (member.role === "ADMIN" && !await tx.chatMember.count({ where: { chatId, role: "ADMIN", userId: { not: target } } })) {
      throw new ApiError(409, "LAST_CHANNEL_ADMIN", "The last channel admin can leave by leaving the community.");
    }
    await removeGroupMembership(tx, chatId, target);
  });
  await publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }], { removedUserId: target });
  res.status(204).end();
});

communityRouter.get("/:id/members", async (req, res) => {
  const id = pathId.parse(req.params.id);
  const before = pathId.optional().parse(req.query.before);
  const userId = req.user!.userId;
  const result = await withCommunity(id, async (tx) => {
    await membership(tx, id, userId, true);
    const rows = await tx.communityMember.findMany({ where: { communityId: id, userId: { gt: before },
      OR: [{ joinedAt: { not: null } }, { bannedAt: { not: null } }] },
      orderBy: { userId: "asc" }, take: 51, select: { userId: true, role: true, bannedAt: true, user: { select: { id: true, name: true, username: true } } } });
    return { entries: rows.slice(0, 50), before: rows.length > 50 ? rows[49].userId : null };
  });
  res.json(result);
});

communityRouter.delete("/:id/bans/:userId", changeLimit, async (req, res) => {
  const id = pathId.parse(req.params.id);
  const userId = pathId.parse(req.params.userId);
  await withCommunity(id, async (tx) => {
    await membership(tx, id, req.user!.userId, true);
    await tx.communityMember.deleteMany({ where: { communityId: id, userId, bannedAt: { not: null } } });
  });
  emitToUser(userId, "communities:changed", {});
  res.status(204).end();
});

communityRouter.use((_req, _res, next) => next(missingCommunity()));
