import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { createGroupChat, createOrGetDirectChat, ensureChatMember, getMyChats } from "../services/chat.service.js";

export async function listChats(req: Request, res: Response) {
  const chats = await getMyChats(req.user!.userId);
  return res.json({ chats });
}

export async function startDirectChat(req: Request, res: Response) {
  const schema = z.object({ userId: z.number() });
  const { userId } = schema.parse(req.body);

  const chat = await createOrGetDirectChat(req.user!.userId, userId);
  return res.status(201).json({ chat });
}

export async function startGroupChat(req: Request, res: Response) {
  const schema = z.object({
    title: z.string().min(2),
    memberIds: z.array(z.number()).min(1),
    imageUrl: z.string().url().optional().or(z.literal(""))
  });

  const data = schema.parse(req.body);
  const chat = await createGroupChat(req.user!.userId, data.title, data.memberIds, data.imageUrl || undefined);

  return res.status(201).json({ chat });
}

export async function pinChat(req: Request, res: Response) {
  const chatId = Number(req.params.chatId);
  const schema = z.object({ isPinned: z.boolean().optional() });
  const data = schema.parse(req.body || {});

  const current = await ensureChatMember(chatId, req.user!.userId);
  const member = await prisma.chatMember.update({
    where: { chatId_userId: { chatId, userId: req.user!.userId } },
    data: { isPinned: data.isPinned ?? !current.isPinned }
  });

  return res.json({ member });
}

export async function archiveChat(req: Request, res: Response) {
  const chatId = Number(req.params.chatId);
  const schema = z.object({ isArchived: z.boolean().optional() });
  const data = schema.parse(req.body || {});

  const current = await ensureChatMember(chatId, req.user!.userId);
  const member = await prisma.chatMember.update({
    where: { chatId_userId: { chatId, userId: req.user!.userId } },
    data: { isArchived: data.isArchived ?? !current.isArchived }
  });

  return res.json({ member });
}

export async function addGroupMember(req: Request, res: Response) {
  const chatId = Number(req.params.chatId);
  const schema = z.object({ userId: z.number() });
  const { userId } = schema.parse(req.body);

  const requester = await ensureChatMember(chatId, req.user!.userId);
  if (requester.role !== "ADMIN") {
    return res.status(403).json({ message: "Only group admins can add members" });
  }

  const member = await prisma.chatMember.create({
    data: { chatId, userId }
  });

  return res.status(201).json({ member });
}

export async function removeGroupMember(req: Request, res: Response) {
  const chatId = Number(req.params.chatId);
  const userId = Number(req.params.userId);

  const requester = await ensureChatMember(chatId, req.user!.userId);
  if (requester.role !== "ADMIN" && req.user!.userId !== userId) {
    return res.status(403).json({ message: "Not allowed" });
  }

  await prisma.chatMember.delete({
    where: { chatId_userId: { chatId, userId } }
  });

  return res.json({ message: "Member removed" });
}
