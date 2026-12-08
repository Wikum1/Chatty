import type { Request, Response } from "express";
import { z } from "zod";
import { createMessage, deleteMessageForEveryone, editMessage, getMessageRevisions } from "../services/message.service.js";
import { getChatMessages, syncChatMessages } from "../services/message-history.service.js";
import { recordReceipts } from "../services/message-receipts.service.js";
import { addReaction } from "../services/reaction.service.js";
import { editMessageInput, receiptInput, sendMessageInput } from "../utils/message-input.js";
import { pathId } from "../utils/request-input.js";
import { publishMessage, publishReceipts } from "../socket/realtime.js";

const pageInput = z.object({ before: pathId.optional(), limit: pathId.pipe(z.number().max(100)).optional() });

export async function listMessages(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const date = z.iso.datetime().transform((value) => new Date(value)).optional();
  const query = pageInput.extend({ since: date, until: date }).refine(({ since, until }) => !since || !until || since < until).parse(req.query);
  return res.json(await getChatMessages(chatId, req.user!.userId, {
    beforeId: query.before, limit: query.limit ?? 100, since: query.since, until: query.until
  }));
}

export async function searchMessages(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const query = pageInput.extend({ q: z.string().trim().min(1).max(200) }).parse(req.query);
  return res.json(await getChatMessages(chatId, req.user!.userId, {
    beforeId: query.before, limit: query.limit ?? 30, query: query.q
  }));
}

export async function syncMessages(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const query = z.object({
    version: z.union([z.literal("0").transform(() => 0), pathId]),
    afterId: pathId.optional(),
    limit: pathId.pipe(z.number().max(100)).optional()
  }).parse(req.query);
  return res.json(await syncChatMessages(chatId, req.user!.userId,
    { version: query.version, id: query.afterId }, query.limit ?? 100));
}

export async function sendMessageHttp(req: Request, res: Response) {
  const data = sendMessageInput.parse(req.body);
  const actorId = req.user!.userId;
  const { message, created } = await createMessage({ ...data, senderId: actorId });
  if (created) await publishMessage(message, "receive_message", actorId);
  return res.status(created ? 201 : 200).json({ message });
}

export async function markSeenHttp(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const actorId = req.user!.userId;
  const { messageIds } = receiptInput.partial().parse(req.body ?? {});
  const seen = await recordReceipts(chatId, actorId, messageIds ?? [], true);
  await publishReceipts(seen);
  return res.json({ seen });
}

export async function markDeliveredHttp(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const { messageIds } = receiptInput.parse(req.body);
  const delivered = await recordReceipts(chatId, req.user!.userId, messageIds, false);
  await publishReceipts(delivered);
  return res.json({ delivered });
}

export async function editMessageHttp(req: Request, res: Response) {
  const { content } = editMessageInput.parse(req.body);
  const actorId = req.user!.userId;
  const message = await editMessage(pathId.parse(req.params.messageId), actorId, content);
  await publishMessage(message, "message_edited", actorId);
  return res.json({ message });
}

export async function listRevisionsHttp(req: Request, res: Response) {
  return res.json(await getMessageRevisions(pathId.parse(req.params.messageId), req.user!.userId));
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
  return res.status(201).json({ reaction, message });
}
