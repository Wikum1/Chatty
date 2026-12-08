import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { entityId, pathId } from "../utils/request-input.js";
import { messageInclude, presentMessage, visibleMessages } from "../services/message.service.js";
import { emitToUser, publishPresence } from "../socket/realtime.js";
import { lockActiveUsers } from "../services/chat-access.js";

const preferences = {
  browserNotifications: true,
  notificationSounds: true,
  showOnline: true,
  showLastSeen: true,
  discoverable: true,
  saveEditHistory: true
} as const;

const preferencesInput = z.object({
  browserNotifications: z.boolean().optional(),
  notificationSounds: z.boolean().optional(),
  showOnline: z.boolean().optional(),
  showLastSeen: z.boolean().optional(),
  discoverable: z.boolean().optional(),
  saveEditHistory: z.boolean().optional()
}).strict();

export async function accountPreferences(req: Request, res: Response) {
  const id = req.user!.userId;
  if (req.method === "GET") return res.json(await prisma.user.findUniqueOrThrow({ where: { id }, select: preferences }));
  const changes = preferencesInput.parse(req.body);
  const value = await prisma.$transaction(async (tx) => {
    await lockActiveUsers(tx, [id]);
    const value = await tx.user.update({ where: { id }, data: changes, select: preferences });
    if (changes.saveEditHistory === false) await tx.messageRevision.deleteMany({ where: { senderId: id } });
    return value;
  });
  if (changes.showOnline !== undefined || changes.showLastSeen !== undefined) await publishPresence(id);
  emitToUser(id, "account_preferences", value);
  return res.json(value);
}

function accessibleNotifications(userId: number): Prisma.MessageReceiptWhereInput {
  return { userId, message: { ...visibleMessages(), chat: { members: { some: { userId } } } } };
}

export async function listNotifications(req: Request, res: Response) {
  const { before, countOnly } = z.object({ before: pathId.optional(), countOnly: z.literal("1").optional() }).parse(req.query);
  const where = accessibleNotifications(req.user!.userId);
  const unread = await prisma.messageReceipt.count({ where: { ...where, notificationReadAt: null } });
  if (countOnly) return res.json({ unread });
  const rows = await prisma.messageReceipt.findMany({
    where: { ...where, id: { lt: before } }, orderBy: { id: "desc" }, take: 41,
    select: { id: true, notificationReadAt: true, message: { include: messageInclude } }
  });
  const entries = rows.slice(0, 40).map(({ id, notificationReadAt, message }) => ({
    id, readAt: notificationReadAt, message: presentMessage(message)
  }));
  return res.json({ entries, unread, before: rows.length > 40 ? entries.at(-1)?.id : undefined });
}

export async function readNotifications(req: Request, res: Response) {
  const input = z.union([
    z.object({ all: z.literal(true) }).strict(),
    z.object({ ids: z.array(entityId).min(1).max(100) }).strict()
  ]).parse(req.body);
  const userId = req.user!.userId;
  const scope = accessibleNotifications(userId);
  await prisma.messageReceipt.updateMany({
    where: { ...scope, notificationReadAt: null, ...("ids" in input ? { id: { in: input.ids } } : {}) },
    data: { notificationReadAt: new Date() }
  });
  emitToUser(userId, "notifications_changed", {});
  return res.status(204).end();
}

export async function listBlockedUsers(req: Request, res: Response) {
  const rows = await prisma.block.findMany({
    where: { blockerId: req.user!.userId },
    orderBy: { id: "desc" },
    select: { blocked: { select: { id: true, name: true, avatarUrl: true } } }
  });
  return res.json({ users: rows.map(({ blocked }) => blocked) });
}
