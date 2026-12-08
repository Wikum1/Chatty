import type { Request, Response } from "express";
import { z } from "zod";
import { listScheduled, scheduleMessage, changeSchedule } from "../services/scheduled-messages.service.js";
import { pathId } from "../utils/request-input.js";
import { messageContent } from "../utils/message-input.js";
import { emitToUser } from "../socket/realtime.js";

const scheduleInput = z.object({
  content: messageContent,
  type: z.enum(["TEXT", "IMAGE", "AUDIO", "FILE"]).optional(),
  attachmentId: z.uuid().nullable().optional(),
  sendAt: z.iso.datetime().transform((value) => new Date(value))
});
const idInput = z.uuid().transform((value) => value.toLowerCase());
const versionInput = z.object({ version: z.number().int().min(0).max(2147483647) });
const chatId = (req: Request) => pathId.parse(req.params.chatId);

export async function listScheduledHttp(req: Request, res: Response) {
  const { after } = z.object({ after: idInput.optional() }).parse(req.query);
  return res.json(await listScheduled(chatId(req), req.user!.userId, after));
}

export async function scheduleHttp(req: Request, res: Response) {
  const { id, ...change } = scheduleInput.extend({ id: idInput }).parse(req.body);
  const item = await scheduleMessage(chatId(req), req.user!.userId, id, change);
  emitToUser(item.senderId, "scheduled_changed", { chatId: item.chatId });
  return res.status(201).json({ item });
}

export async function editScheduleHttp(req: Request, res: Response) {
  const { version, ...change } = scheduleInput.extend(versionInput.shape).parse(req.body);
  const item = await changeSchedule(chatId(req), req.user!.userId, idInput.parse(req.params.id), version, change);
  emitToUser(item.senderId, "scheduled_changed", { chatId: item.chatId });
  return res.json({ item });
}

export async function cancelScheduleHttp(req: Request, res: Response) {
  const { version } = versionInput.parse(req.body);
  const item = await changeSchedule(chatId(req), req.user!.userId, idInput.parse(req.params.id), version);
  emitToUser(item.senderId, "scheduled_changed", { chatId: item.chatId });
  return res.json({ item });
}
