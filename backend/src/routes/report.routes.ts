import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { ensureChatMember, withChatLock } from "../services/chat-access.js";
import { visibleMessages } from "../services/message.service.js";
import { rateLimit } from "../utils/rate-limit.js";
import { ApiError } from "../utils/api-error.js";
import { entityId } from "../utils/request-input.js";

const input = z.strictObject({
  chatId: entityId, targetUserId: entityId, messageId: entityId.optional(),
  reason: z.enum(["SPAM", "ABUSE", "IMPERSONATION", "OTHER"]), note: z.string().trim().max(500).default("")
});

export const reportRouter = Router();
reportRouter.post("/", requireAuth, rateLimit(8, 60 * 60_000, (req) => String(req.user!.userId)), async (req, res) => {
  const data = input.parse(req.body);
  const reporterId = req.user!.userId;
  if (data.targetUserId === reporterId) throw new ApiError(400, "INVALID_INPUT", "Choose another participant to report.");
  const report = await withChatLock(data.chatId, async (tx) => {
    await ensureChatMember(data.chatId, reporterId, tx);
    if (data.messageId) {
      const message = await tx.message.findFirst({
        where: { ...visibleMessages(), id: data.messageId, chatId: data.chatId, senderId: data.targetUserId }, select: { id: true }
      });
      if (!message) throw new ApiError(404, "MESSAGE_NOT_FOUND", "Message not found");
    } else await ensureChatMember(data.chatId, data.targetUserId, tx);
    const previous = await tx.abuseReport.findFirst({ where: {
      reporterId, chatId: data.chatId, targetUserId: data.targetUserId, messageId: data.messageId ?? null,
      createdAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) }
    }, select: { id: true } });
    return previous ?? tx.abuseReport.create({ data: { reporterId, ...data }, select: { id: true } });
  });
  res.status(202).json({ reportId: report.id });
});
