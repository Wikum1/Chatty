import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { createAccountMailer, type AccountMailer } from "../services/account-mail.js";
import { accountRecovery } from "../services/account-recovery.js";
import { rateLimit } from "../utils/rate-limit.js";

const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const email = z.string().trim().max(191).email().transform((value) => value.toLowerCase());
const password = z.string().min(12).refine((value) => Buffer.byteLength(value) <= 72, "Password exceeds 72 UTF-8 bytes");

export function createRecoveryRouter(mailer: AccountMailer = createAccountMailer()) {
  const router = Router();
  const service = accountRecovery(mailer);
  const requestLimit = rateLimit(8, 15 * 60 * 1000);
  const redeemLimit = rateLimit(20, 15 * 60 * 1000);
  router.get("/email/status", requireAuth, rateLimit(40, 60_000), (_req, res) => res.json({ available: service.mailAvailable }));
  router.post("/email/request", requestLimit, requireAuth, rateLimit(4, 15 * 60 * 1000, (req) => String(req.user!.userId)), async (req, res) => {
    await service.verifyRequest(req.user!.userId);
    return res.status(202).json({ accepted: true });
  });
  router.post("/email/verify", redeemLimit, async (req, res) => {
    await service.verify(z.strictObject({ token }).parse(req.body).token);
    return res.status(204).end();
  });
  router.post("/password/request", requestLimit, (req, res) => {
    service.resetRequest(z.strictObject({ email }).parse(req.body).email);
    return res.status(202).json({ accepted: true });
  });
  router.post("/password/reset", redeemLimit, async (req, res) => {
    const input = z.strictObject({ token, password }).parse(req.body);
    await service.reset(input.token, input.password);
    return res.status(204).end();
  });
  return router;
}
