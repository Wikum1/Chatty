import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { prisma } from "../prisma.js";
import { operationsMetrics } from "../services/operations-metrics.js";
import { removePushSubscriptions } from "../services/push-subscriptions.js";
import { publishServiceStatus, readServiceStatus } from "../services/service-status.js";
import { disconnectUser, publishOperationalStatus, publishPresence } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import { assertSessionActive, type JwtPayload } from "../utils/jwt.js";
import { rateLimit } from "../utils/rate-limit.js";
import { entityId, pathId } from "../utils/request-input.js";

export const adminRouter = Router();
const listSize = 25;
const userFields = { id: true, name: true, username: true, emailVerifiedAt: true, createdAt: true, suspendedAt: true } as const;
const reportFields = { id: true, reporterId: true, targetUserId: true, reason: true, note: true, status: true, createdAt: true, reviewedAt: true, messageId: true } as const;
const moderationStatus = z.enum(["OPEN", "REVIEWED", "DISMISSED"]);
const userSearch = z.object({ query: z.string().trim().max(100).default(""), before: z.coerce.number().int().positive().max(2147483647).optional() });
const reportSearch = z.object({ status: moderationStatus.default("OPEN"), offset: z.coerce.number().int().min(0).max(10_000).default(0) });
const moderate = z.strictObject({ status: moderationStatus });
const suspend = z.strictObject({ suspended: z.boolean() });
const settings = z.strictObject({ maintenance: z.boolean(), announcement: z.string().trim().max(500) });
const denied = () => new ApiError(403, "ADMIN_ACCESS_REQUIRED", "Access to this administration feature is restricted.");

function presentReport({ messageId, ...report }: Prisma.AbuseReportGetPayload<{ select: typeof reportFields }>) {
  return { ...report, source: messageId === null ? "account" as const : "message" as const };
}

async function readRole(userId: number, tx: Prisma.TransactionClient = prisma) {
  return (await tx.adminAccess.findUnique({ where: { userId }, select: { role: true } }))?.role ?? null;
}

async function assertRole(session: JwtPayload, adminOnly: boolean, tx: Prisma.TransactionClient = prisma) {
  await assertSessionActive(session, tx);
  const role = await readRole(session.userId, tx);
  if (!role || (adminOnly && role !== "ADMIN")) throw denied();
}

function mutate<T>(session: JwtPayload, adminOnly: boolean, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    // The role row serializes privileged mutations with out-of-band role changes.
    const authorized = await tx.$queryRaw<{ userId: number }[]>`
      SELECT userId FROM AdminAccess WHERE userId = ${session.userId} FOR UPDATE
    `;
    if (!authorized.length) throw denied();
    await assertRole(session, adminOnly, tx);
    return work(tx);
  }, { isolationLevel: "ReadCommitted" });
}

adminRouter.use(requireAuth, rateLimit(90, 60_000, (req) => String(req.user!.userId)));
adminRouter.get("/access", async (req, res) => res.json({ role: await readRole(req.user!.userId) }));

adminRouter.get("/overview", async (req, res) => {
  await assertRole(req.user!, true);
  const recent = new Date(Date.now() - 7 * 86_400_000);
  const [users, registeredRecently, messagesRecently, openReports, storage, status] = await Promise.all([
    prisma.user.count({ where: { deletedAt: null } }),
    prisma.user.count({ where: { deletedAt: null, createdAt: { gte: recent } } }),
    prisma.message.count({ where: { createdAt: { gte: recent }, deletedForEveryone: false } }),
    prisma.abuseReport.count({ where: { status: "OPEN" } }),
    prisma.attachment.aggregate({ _count: { _all: true }, _sum: { size: true } }),
    readServiceStatus()
  ]);
  await assertRole(req.user!, true);
  return res.json({
    analytics: { users, registeredRecently, messagesRecently, openReports, days: 7 },
    storage: { files: storage._count._all, bytes: storage._sum.size ?? 0 },
    health: { database: "reachable", uptimeSeconds: Math.trunc(process.uptime()), memoryBytes: process.memoryUsage.rss() },
    status, metrics: operationsMetrics()
  });
});

adminRouter.get("/users", async (req, res) => {
  await assertRole(req.user!, true);
  const { query, before } = userSearch.parse(req.query);
  const numeric = /^\d{1,10}$/.test(query) ? entityId.safeParse(Number(query)) : null;
  const users = await prisma.user.findMany({
    where: { deletedAt: null, ...(before && { id: { lt: before } }), ...(query && { OR: [
      { name: { contains: query } }, { username: { contains: query } }, ...(numeric?.success ? [{ id: numeric.data }] : [])
    ] }) },
    orderBy: { id: "desc" }, take: listSize + 1, select: userFields
  });
  await assertRole(req.user!, true);
  return res.json({ users: users.slice(0, listSize), next: users.length > listSize ? users[listSize - 1].id : null });
});

adminRouter.put("/users/:id/suspension", async (req, res) => {
  const session = req.user!;
  const userId = pathId.parse(req.params.id);
  const { suspended } = suspend.parse(req.body);
  if (session.userId === userId) throw denied();
  const user = await mutate(session, true, async (tx) => {
    const targets = await tx.$queryRaw<{ id: number }[]>`
      SELECT id FROM User WHERE id = ${userId} AND deletedAt IS NULL FOR UPDATE
    `;
    if (!targets.length) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
    if (await readRole(userId, tx)) throw new ApiError(409, "ADMIN_ACCOUNT_PROTECTED", "Change administration access through the server operator.");
    const current = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: userFields });
    if (!!current.suspendedAt === suspended) return current;
    const updated = await tx.user.update({ where: { id: userId }, select: userFields, data: {
      suspendedAt: suspended ? new Date() : null, sessionVersion: { increment: 1 }, ...(suspended && { isOnline: false, lastSeen: new Date() })
    } });
    if (suspended) {
      await tx.activeSession.deleteMany({ where: { userId } });
      await removePushSubscriptions(tx, userId);
    }
    await tx.adminAudit.create({ data: { actorId: session.userId, action: suspended ? "SUSPEND_USER" : "RESTORE_USER", target: String(userId) } });
    return updated;
  });
  if (suspended) {
    disconnectUser(userId);
    await publishPresence(userId, false, user.suspendedAt ?? undefined).catch(() => {});
  }
  return res.json({ user });
});

adminRouter.get("/reports", async (req, res) => {
  await assertRole(req.user!, false);
  const { status, offset } = reportSearch.parse(req.query);
  const rows = await prisma.abuseReport.findMany({
    where: { status }, take: listSize + 1, skip: offset, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: reportFields
  });
  await assertRole(req.user!, false);
  return res.json({ reports: rows.slice(0, listSize).map(presentReport), next: rows.length > listSize ? offset + listSize : null });
});

adminRouter.put("/reports/:id", async (req, res) => {
  const reportId = z.uuid().parse(req.params.id);
  const { status } = moderate.parse(req.body);
  const session = req.user!;
  const report = await mutate(session, false, async (tx) => {
    const matched = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM AbuseReport WHERE id = ${reportId} FOR UPDATE`;
    if (!matched.length) throw new ApiError(404, "REPORT_NOT_FOUND", "Report not found");
    const where = { id: reportId };
    const current = await tx.abuseReport.findUniqueOrThrow({ where, select: reportFields });
    if (current.status === status) return current;
    const updated = await tx.abuseReport.update({ where, data: { status, reviewedAt: status === "OPEN" ? null : new Date() }, select: reportFields });
    await tx.adminAudit.create({ data: { actorId: session.userId, action: "REPORT_" + status, target: reportId } });
    return updated;
  });
  return res.json({ report: presentReport(report) });
});

adminRouter.put("/status", async (req, res) => {
  const session = req.user!;
  const input = settings.parse(req.body);
  const status = await mutate(session, true, async (tx) => {
    const saved = await tx.operationalState.upsert({
      where: { id: 1 }, create: { id: 1, ...input }, update: input, select: { maintenance: true, announcement: true, updatedAt: true }
    });
    await tx.adminAudit.create({ data: { actorId: session.userId, action: "UPDATE_SERVICE_STATUS" } });
    return saved;
  });
  publishServiceStatus(status);
  publishOperationalStatus(status);
  return res.json({ status });
});

adminRouter.get("/audit", async (req, res) => {
  await assertRole(req.user!, true);
  const entries = await prisma.adminAudit.findMany({
    take: 100, orderBy: { id: "desc" }, select: { id: true, actorId: true, action: true, target: true, createdAt: true }
  });
  await assertRole(req.user!, true);
  return res.json({ entries });
});
