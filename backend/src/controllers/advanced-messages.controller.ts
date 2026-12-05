import type { Request, Response } from "express";
import { z } from "zod";
import { entityId, pathId } from "../utils/request-input.js";
import { ensureChatMember, withChatLock } from "../services/chat-access.js";
import {
  bulkDelete, forwardMessages, listConversationContent, listStars, pinMessage,
  requireChatManager, setStars, starIds
} from "../services/advanced-messages.service.js";
import { emitToUser, publishChat, publishMessage } from "../socket/realtime.js";

const selection = z.array(entityId).min(1).max(24);
const chatIdOf = (req: Request) => pathId.parse(req.params.chatId);
const userIdOf = (req: Request) => req.user!.userId;

export async function forwardHttp(req: Request, res: Response) {
  const { destination, messageIds, operationId } = z.object({
    destination: entityId, messageIds: selection, operationId: z.uuid().transform((value) => value.toLowerCase())
  }).parse(req.body);
  const userId = userIdOf(req);
  const { messages, created } = await forwardMessages(userId, chatIdOf(req), destination, messageIds, operationId);
  if (created) for (const message of messages) await publishMessage(message, "receive_message", userId);
  return res.status(created ? 201 : 200).json({ messages });
}

export async function starsHttp(req: Request, res: Response) {
  const { messageIds, starred } = z.object({ messageIds: selection, starred: z.boolean() }).parse(req.body);
  const chatId = chatIdOf(req);
  const userId = userIdOf(req);
  await setStars(chatId, userId, messageIds, starred);
  emitToUser(userId, "stars_changed", { chatId });
  return res.status(204).end();
}

export async function starIdsHttp(req: Request, res: Response) {
  const { messageIds } = z.object({ messageIds: z.array(entityId).max(100) }).parse(req.body);
  return res.json({ ids: await starIds(chatIdOf(req), userIdOf(req), messageIds) });
}

export async function listStarsHttp(req: Request, res: Response) {
  const { before } = z.object({ before: pathId.optional() }).parse(req.query);
  return res.json(await listStars(userIdOf(req), before));
}

export async function pinMessageHttp(req: Request, res: Response) {
  const { pinned } = z.object({ pinned: z.boolean() }).parse(req.body);
  const message = await pinMessage(chatIdOf(req), userIdOf(req), pathId.parse(req.params.messageId), pinned);
  await publishMessage(message, "message_edited");
  await publishChat(message.chatId, [{ event: "conversation_content_changed", payload: { chatId: message.chatId } }]);
  return res.json({ message });
}

export async function bulkDeleteHttp(req: Request, res: Response) {
  const { messageIds } = z.object({ messageIds: selection }).parse(req.body);
  const messages = await bulkDelete(chatIdOf(req), userIdOf(req), messageIds);
  for (const message of messages) await publishMessage(message, "message_deleted");
  return res.json({ messages });
}

export async function listConversationContentHttp(req: Request, res: Response) {
  const kind = z.enum(["pins", "media", "documents", "links"]).parse(req.params.kind);
  const { before } = z.object({ before: pathId.optional() }).parse(req.query);
  return res.json(await listConversationContent(chatIdOf(req), userIdOf(req), kind, before));
}

const wallpaper = z.url({ protocol: /^https$/ }).max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
});
const preferenceFields = { isMuted: true, wallpaperUrl: true, bubbleTheme: true } as const;
const preferenceInput = z.object({
  isMuted: z.boolean().optional(),
  wallpaperUrl: wallpaper.nullable().optional(),
  bubbleTheme: z.enum(["violet", "teal", "rose", "slate"]).nullable().optional()
}).strict();

export async function chatPreferencesHttp(req: Request, res: Response) {
  const chatId = chatIdOf(req);
  const userId = userIdOf(req);
  if (req.method === "GET") {
    const { isMuted, wallpaperUrl, bubbleTheme } = await ensureChatMember(chatId, userId);
    return res.json({ isMuted, wallpaperUrl, bubbleTheme });
  }
  const preferences = preferenceInput.parse(req.body);
  const result = await withChatLock(chatId, async (tx) => {
    await ensureChatMember(chatId, userId, tx);
    return tx.chatMember.update({
      where: { chatId_userId: { chatId, userId } }, data: preferences, select: preferenceFields
    });
  });
  return res.json(result);
}

export async function expirationHttp(req: Request, res: Response) {
  const { seconds } = z.object({ seconds: z.union([
    z.literal(3600), z.literal(86400), z.literal(604800), z.literal(2592000), z.null()
  ]) }).parse(req.body);
  const chatId = chatIdOf(req);
  await withChatLock(chatId, async (tx) => {
    await requireChatManager(tx, chatId, userIdOf(req));
    await tx.chat.update({ where: { id: chatId }, data: { expirationSeconds: seconds } });
  });
  await publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }]);
  return res.json({ expirationSeconds: seconds });
}
