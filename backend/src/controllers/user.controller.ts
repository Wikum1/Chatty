import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";

const publicUserSelect = {
  id: true,
  name: true,
  email: true,
  avatarUrl: true,
  about: true,
  isOnline: true,
  lastSeen: true,
  createdAt: true
};

export async function searchUsers(req: Request, res: Response) {
  const q = String(req.query.q || "").trim();

  if (!q) {
    return res.json({ users: [] });
  }

  const users = await prisma.user.findMany({
    where: {
      id: { not: req.user!.userId },
      OR: [
        { name: { contains: q } },
        { email: { contains: q } }
      ]
    },
    select: publicUserSelect,
    take: 15,
    orderBy: { name: "asc" }
  });

  return res.json({ users });
}

export async function updateProfile(req: Request, res: Response) {
  const schema = z.object({
    name: z.string().min(2).optional(),
    about: z.string().max(160).optional(),
    avatarUrl: z.string().url().optional().or(z.literal(""))
  });

  const data = schema.parse(req.body);

  const user = await prisma.user.update({
    where: { id: req.user!.userId },
    data,
    select: publicUserSelect
  });

  return res.json({ user });
}

export async function blockUser(req: Request, res: Response) {
  const blockedId = Number(req.params.userId);

  if (blockedId === req.user!.userId) {
    return res.status(400).json({ message: "You cannot block yourself" });
  }

  await prisma.block.upsert({
    where: { blockerId_blockedId: { blockerId: req.user!.userId, blockedId } },
    update: {},
    create: { blockerId: req.user!.userId, blockedId }
  });

  return res.json({ message: "User blocked" });
}

export async function unblockUser(req: Request, res: Response) {
  const blockedId = Number(req.params.userId);

  await prisma.block.deleteMany({
    where: { blockerId: req.user!.userId, blockedId }
  });

  return res.json({ message: "User unblocked" });
}
