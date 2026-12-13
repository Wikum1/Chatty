import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { prisma } from "../prisma.js";
import { browserPushEndpoint, browserPushKeys, hashPushValue, pushConfiguration } from "../services/web-push.js";
import { assertSessionActive } from "../utils/jwt.js";
import { ApiError } from "../utils/api-error.js";
import { rateLimit } from "../utils/rate-limit.js";

const settings = z.strictObject({ messages: z.boolean(), calls: z.boolean(), previews: z.boolean() });
const registration = z.strictObject({
  endpoint: z.string().max(2048),
  keys: z.strictObject({ p256dh: z.string().max(90), auth: z.string().max(24) }),
  preferences: settings,
  replaceId: z.uuid().optional()
});
const publicFields = { id: true, endpointHash: true, messages: true, calls: true, previews: true, updatedAt: true } as const;
const missing = () => new ApiError(404, "PUSH_SUBSCRIPTION_NOT_FOUND", "The push subscription is unavailable.");

export const pushRouter = Router();
pushRouter.use(requireAuth, rateLimit(30, 60_000, (req) => String(req.user!.userId)));

pushRouter.get("/config", (_req, res) => {
  const config = pushConfiguration();
  return res.json({ publicKey: config?.publicKey ?? null });
});

pushRouter.get("/subscriptions", async (req, res) => {
  const session = req.user!;
  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId: session.userId, sessionHash: session.sessionHash, sessionExpires: { gt: new Date() } },
    orderBy: { updatedAt: "desc" }, take: 8, select: publicFields
  });
  return res.json({ subscriptions });
});

pushRouter.post("/subscriptions", async (req, res) => {
  const input = registration.parse(req.body);
  const config = pushConfiguration();
  if (!config) throw new ApiError(503, "PUSH_UNAVAILABLE", "Web Push is unavailable until it is configured on the server.");
  const endpoint = browserPushEndpoint(input.endpoint);
  if (!endpoint || !browserPushKeys(input.keys.p256dh, input.keys.auth)) {
    throw new ApiError(400, "INVALID_PUSH_SUBSCRIPTION", "This push subscription is unsupported or invalid.");
  }
  const session = req.user!;
  const endpointHash = hashPushValue(endpoint);
  const subscription = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM User WHERE id = ${session.userId} FOR UPDATE`;
    await assertSessionActive(session, tx);
    await tx.pushSubscription.deleteMany({ where: { userId: session.userId, OR: [
      { sessionExpires: { lte: new Date() } }, { sessionVersion: { not: session.version } }, { vapidKeyHash: { not: config.keyHash } }
    ] } });
    const existing = await tx.pushSubscription.findUnique({ where: { endpointHash }, select: { id: true, userId: true } });
    if (existing && existing.userId !== session.userId) {
      throw new ApiError(409, "PUSH_DEVICE_ASSOCIATED", "Reset this browser’s subscription before using it with this account.");
    }
    const replacement = input.replaceId ? await tx.pushSubscription.findFirst({
      where: { id: input.replaceId, userId: session.userId, sessionHash: session.sessionHash }, select: { id: true }
    }) : null;
    if (!existing && !replacement && await tx.pushSubscription.count({ where: { userId: session.userId } }) >= 8) {
      throw new ApiError(409, "PUSH_DEVICE_LIMIT", "This account already has eight notification devices.");
    }
    const data = { endpoint, ...input.keys, ...input.preferences, vapidKeyHash: config.keyHash, sessionHash: session.sessionHash,
      sessionVersion: session.version, sessionExpires: new Date(session.exp * 1000) };
    // The owner is part of the write filter, including when another account registers concurrently.
    if (existing) {
      if (replacement && replacement.id !== existing.id) {
        await tx.pushSubscription.deleteMany({ where: { id: replacement.id, userId: session.userId, sessionHash: session.sessionHash } });
      }
      return tx.pushSubscription.update({
        where: { endpointHash, userId: session.userId }, data, select: publicFields
      });
    }
    if (replacement) {
      return tx.pushSubscription.update({
        where: { id: replacement.id, userId: session.userId }, data: { ...data, endpointHash }, select: publicFields
      });
    }
    return tx.pushSubscription.create({ data: { ...data, endpointHash, userId: session.userId }, select: publicFields });
  }, { isolationLevel: "ReadCommitted" });
  return res.status(201).json({ subscription });
});

pushRouter.patch("/subscriptions/:id", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const session = req.user!;
  const data = settings.parse(req.body);
  const where = { id, userId: session.userId, sessionHash: session.sessionHash };
  const subscription = await prisma.$transaction(async (tx) => {
    const changed = await tx.pushSubscription.updateMany({ where, data });
    if (!changed.count) throw missing();
    return tx.pushSubscription.findUniqueOrThrow({ where, select: publicFields });
  });
  return res.json({ subscription });
});

pushRouter.delete("/subscriptions/:id", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const removed = await prisma.pushSubscription.deleteMany({ where: { id, userId: req.user!.userId, sessionHash: req.user!.sessionHash } });
  if (!removed.count) throw missing();
  return res.status(204).end();
});
