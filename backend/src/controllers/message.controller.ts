import type { Request, Response } from "express";
import { MessageType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { AttachmentUnavailableError, createMessage, deleteMessageForEveryone, editMessage, getChatMessages, markChatSeen } from "../services/message.service.js";

export async function listMessages(req: Request, res: Response) {
  const chatId = Number(req.params.chatId);
  const messages = await getChatMessages(chatId, req.user!.userId);
  return res.json({ messages });
}

export async function sendMessageHttp(req: Request, res: Response) {
  const schema = z.object({
    chatId: z.number(),
    content: z.string().min(1),
    type: z.nativeEnum(MessageType).optional(),
    attachmentId: z.string().uuid().optional(),
    replyToId: z.number().optional()
  });

  const data = schema.parse(req.body);
  try {
    const message = await createMessage({ ...data, senderId: req.user!.userId });
    return res.status(201).json({ message });
  } catch (error) {
    if (error instanceof AttachmentUnavailableError) return res.status(409).json({ message: error.message });
    throw error;
  }
}

export async function markSeenHttp(req: Request, res: Response) {
  const chatId = Number(req.params.chatId);
  const seen = await markChatSeen(chatId, req.user!.userId);
  return res.json({ seen });
}

export async function editMessageHttp(req: Request, res: Response) {
  const schema = z.object({ content: z.string().min(1) });
  const { content } = schema.parse(req.body);

  const message = await editMessage(Number(req.params.messageId), req.user!.userId, content);
  return res.json({ message });
}

export async function deleteEveryoneHttp(req: Request, res: Response) {
  const message = await deleteMessageForEveryone(Number(req.params.messageId), req.user!.userId);
  return res.json({ message });
}

export async function reactToMessage(req: Request, res: Response) {
  const schema = z.object({ emoji: z.string().min(1).max(10) });
  const { emoji } = schema.parse(req.body);
  const messageId = Number(req.params.messageId);
  const userId = req.user!.userId;

  if (emoji.startsWith("poll:")) {
    await prisma.reaction.deleteMany({
      where: {
        messageId,
        userId,
        emoji: { startsWith: "poll:" }
      }
    });
  }

  const reaction = await prisma.reaction.upsert({
    where: { messageId_userId_emoji: { messageId, userId, emoji } },
    update: {},
    create: { messageId, userId, emoji }
  });

  return res.status(201).json({ reaction });
}
