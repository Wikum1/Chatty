import { createHmac } from "node:crypto";
import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";
import { emitToUser } from "../socket/realtime.js";

const urls = (value: string | undefined, allowed: RegExp) =>
  (value ?? "").split(",").map((url) => url.trim()).filter((url) => allowed.test(url));

const stun = urls(process.env.CHATTY_STUN_URLS ?? "stun:stun.l.google.com:19302",
  /^stuns?:[a-z0-9.:\[\]-]+$/i);
const turn = urls(process.env.CHATTY_TURN_URLS, /^turns?:[a-z0-9.:\[\]-]+(?:\?transport=(?:udp|tcp))?$/i);
const turnSecret = process.env.CHATTY_TURN_SECRET;
const relayOnly = process.env.CHATTY_TURN_RELAY_ONLY === "true";
if (relayOnly && (!turn.length || !turnSecret)) throw Error("Relay-only calling requires TURN URLs and a TURN REST secret");

const historyView = {
  id: true, chatId: true, callerId: true, calleeId: true, mode: true, outcome: true,
  startedAt: true, connectedAt: true, endedAt: true, missedSeenAt: true,
  caller: { select: { id: true, name: true, avatarUrl: true } },
  callee: { select: { id: true, name: true, avatarUrl: true } }
} as const;

function scope(userId: number): Prisma.CallRecordWhereInput {
  return {
    OR: [{ callerId: userId }, { calleeId: userId }],
    chat: { members: { some: { userId } } }
  };
}

const cursor = z.object({ at: z.iso.datetime().transform((value) => new Date(value)), id: z.uuid() });

export const callRouter = Router();

callRouter.use(requireAuth, rateLimit(90, 60000, (req) => String(req.user!.userId)));
callRouter.get("/ice", rateLimit(12, 60000, (req) => String(req.user!.userId)), (req, res) => {
  const iceServers: { urls: string[]; username?: string; credential?: string }[] = [];
  if (stun.length) iceServers.push({ urls: stun });
  if (turn.length && turnSecret) {
    const username = String(Math.floor(Date.now() / 1000) + 3600) + ":" + req.user!.userId;
    iceServers.push({ urls: turn, username, credential: createHmac("sha1", turnSecret).update(username).digest("base64") });
  }
  res.json({ iceServers, ...(relayOnly ? { iceTransportPolicy: "relay" } : {}) });
});

callRouter.get("/history", async (req, res) => {
  const userId = req.user!.userId;
  const input = z.object({ at: z.string().optional(), id: z.string().optional(), countOnly: z.literal("1").optional() }).parse(req.query);
  const base = scope(userId);
  const unread = await prisma.callRecord.count({
    where: { ...base, calleeId: userId, outcome: "missed", missedSeenAt: null }
  });
  if (input.countOnly) return res.json({ unread });
  const before = input.at || input.id ? cursor.parse(input) : undefined;
  const entries = await prisma.callRecord.findMany({
    where: { ...base, ...(before && { AND: [{ OR: [
      { endedAt: { lt: before.at } }, { endedAt: before.at, id: { lt: before.id } }
    ] }] }) },
    orderBy: [{ endedAt: "desc" }, { id: "desc" }], select: historyView, take: 31
  });
  const page = entries.slice(0, 30).map((entry) => ({
    ...entry, missedSeenAt: entry.calleeId === userId ? entry.missedSeenAt : null
  }));
  const last = page.at(-1);
  return res.json({ entries: page, unread, before: entries.length > 30 && last ? { at: last.endedAt, id: last.id } : null });
});

callRouter.patch("/history/missed", async (req, res) => {
  const userId = req.user!.userId;
  await prisma.callRecord.updateMany({
    where: { ...scope(userId), calleeId: userId, outcome: "missed", missedSeenAt: null },
    data: { missedSeenAt: new Date() }
  });
  emitToUser(userId, "call:history-changed", {});
  return res.status(204).end();
});
