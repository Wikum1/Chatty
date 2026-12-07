import { Router } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { requireAuth } from "../middleware/auth.js";
import { disconnectSession, publishChat, stopBlockedCall } from "../socket/realtime.js";
import { rateLimit } from "../utils/rate-limit.js";
import { beginMfa, disableMfa, enableMfa, requireCurrentAccount } from "../services/account-mfa.js";
import { totpKeyReady } from "../services/account-totp.js";
import { deleteAccount, exportAccount } from "../services/account-data.js";

const password = z.string().min(1).max(72).refine((value) => Buffer.byteLength(value) <= 72);
const proof = z.string().trim().min(1).max(30);
const credentials = z.strictObject({ password, code: proof.optional() });
export const accountSecurityRouter = Router();
accountSecurityRouter.use(requireAuth, rateLimit(45, 60_000, (req) => String(req.user!.userId)));

accountSecurityRouter.get("/mfa", async (req, res) => {
  const { mfaSecret, emailVerifiedAt, securityAlerts } = await prisma.user.findUniqueOrThrow({
    where: { id: req.user!.userId }, select: { mfaSecret: true, emailVerifiedAt: true, securityAlerts: true }
  });
  res.json({ enabled: !!mfaSecret, emailVerified: !!emailVerifiedAt, available: totpKeyReady(), securityAlerts });
});

accountSecurityRouter.post("/mfa/setup", async (req, res) => {
  const input = z.strictObject({ password }).parse(req.body);
  res.json(await beginMfa(req.user!, input.password));
});

accountSecurityRouter.post("/mfa/enable", async (req, res) => {
  const { code } = z.strictObject({ code: z.string().trim().regex(/^\d{6}$/) }).parse(req.body);
  const sessions = await enableMfa(req.user!, code);
  res.status(204).end();
  for (const { tokenHash } of sessions) disconnectSession(tokenHash);
});

accountSecurityRouter.post("/mfa/disable", async (req, res) => {
  const input = z.strictObject({ password, code: proof }).parse(req.body);
  const sessions = await disableMfa(req.user!, input.password, input.code);
  res.status(204).end();
  for (const { tokenHash } of sessions) disconnectSession(tokenHash);
});

accountSecurityRouter.get("/logins", async (req, res) => {
  const events = await prisma.loginEvent.findMany({
    where: { userId: req.user!.userId, createdAt: { gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50,
    select: { id: true, userAgent: true, newBrowser: true, createdAt: true }
  });
  res.json({ events });
});

accountSecurityRouter.patch("/alerts", async (req, res) => {
  const data = z.strictObject({ securityAlerts: z.boolean() }).parse(req.body);
  const session = req.user!;
  await prisma.$transaction(async (tx) => {
    await requireCurrentAccount(tx, session);
    await tx.user.update({ where: { id: session.userId }, data });
  });
  res.json(data);
});

const sensitiveLimit = rateLimit(6, 15 * 60_000, (req) => String(req.user!.userId));
accountSecurityRouter.post("/export", sensitiveLimit, async (req, res) => {
  await exportAccount(req.user!, credentials.parse(req.body), res);
});

accountSecurityRouter.post("/delete", sensitiveLimit, async (req, res) => {
  const input = credentials.extend({ confirm: z.literal("DELETE") }).parse(req.body);
  const userId = req.user!.userId;
  const outcome = await deleteAccount(req.user!, input);
  res.status(204).end();
  for (const { tokenHash } of outcome.sessions) disconnectSession(tokenHash);
  for (const chatId of outcome.chatIds) {
    stopBlockedCall(chatId, userId);
    void publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }], { removedUserId: userId });
  }
});
