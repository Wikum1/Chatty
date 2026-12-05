import type { Request, Response } from "express";
import { z } from "zod";
import { createMessage, deleteMessageForEveryone, editMessage, getChatMessages, markChatSeen } from "../services/message.service.js";
import { addReaction } from "../services/reaction.service.js";
import { editMessageInput, sendMessageInput } from "../utils/message-input.js";
import { pathId } from "../utils/request-input.js";
import { publishChat, publishMessage } from "../socket/realtime.js";

export async function listMessages(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const messages = await getChatMessages(chatId, req.user!.userId);
  return res.json({ messages });
}

export async function sendMessageHttp(req: Request, res: Response) {
  const data = sendMessageInput.parse(req.body);
  const actorId = req.user!.userId;
  const message = await createMessage({ ...data, senderId: actorId });
  await publishMessage(message, "receive_message", actorId);
  return res.status(201).json({ message });
}

export async function markSeenHttp(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const actorId = req.user!.userId;
  const seen = await markChatSeen(chatId, actorId);
  await publishChat(chatId, [{ event: "message_seen", payload: seen }], { actorId });
  return res.json({ seen });
}

export async function editMessageHttp(req: Request, res: Response) {
  const { content } = editMessageInput.parse(req.body);
  const actorId = req.user!.userId;
  const message = await editMessage(pathId.parse(req.params.messageId), actorId, content);
  await publishMessage(message, "message_edited", actorId);
  return res.json({ message });
}

export async function deleteEveryoneHttp(req: Request, res: Response) {
  const message = await deleteMessageForEveryone(pathId.parse(req.params.messageId), req.user!.userId);
  await publishMessage(message, "message_deleted");
  return res.json({ message });
}

export async function reactToMessage(req: Request, res: Response) {
  const schema = z.object({ emoji: z.string().trim().min(1).max(64) });
  const { emoji } = schema.parse(req.body);
  const actorId = req.user!.userId;
  const { reaction, message } = await addReaction(pathId.parse(req.params.messageId), actorId, emoji);
  await publishMessage(message, "message_reacted", actorId);
  return res.status(201).json({ reaction });
}
