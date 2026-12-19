import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { revokeSession, sessionAgent, signToken, trackSession, verifyToken } from "../utils/jwt.js";
import { disconnectSession, emitToUser } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import { requestBudget } from "../utils/rate-limit.js";
import { lockAccount, verifySecondFactor } from "../services/account-mfa.js";
import { browserSessionId, checkOrigin, checkSessionEntry, clearSessionCookie, csrfToken, setSessionCookie } from "../utils/http-session.js";

const loginBudget = requestBudget(25, 15 * 60 * 1000);
const dummyHash = bcrypt.hash("chatty-placeholder-login-comparison", 10);
const emailSchema = z.string().trim().max(191).email();

const registerSchema = z.object({
  name: z.string().trim().min(2).max(191),
  email: emailSchema,
  password: z.string().min(6).refine((value) => Buffer.byteLength(value) <= 72, "Password exceeds 72 UTF-8 bytes")
});

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(1024),
  code: z.string().trim().min(1).max(30).optional()
});

const publicUserSelect = {
  id: true,
  name: true,
  username: true,
  email: true,
  avatarUrl: true,
  coverAttachmentId: true,
  about: true,
  isOnline: true,
  lastSeen: true,
  createdAt: true,
  emailVerifiedAt: true
};

function presentAccount<T extends { id: number; coverAttachmentId: string | null }>(user: T) {
  const { coverAttachmentId, ...fields } = user;
  return { ...fields, coverUrl: coverAttachmentId ? `/api/media/covers/${user.id}` : null };
}

export async function register(req: Request, res: Response) {
  checkSessionEntry(req);
  const data = registerSchema.parse(req.body);

  const existingUser = await prisma.user.findUnique({ where: { email: data.email } });
  if (existingUser) {
    throw new ApiError(409, "CONFLICT", "Email already registered");
  }

  const password = await bcrypt.hash(data.password, 10);
  const user = await prisma.user.create({
    data: { ...data, password },
    select: publicUserSelect
  });

  const token = signToken({ userId: user.id, version: 0 });
  const session = verifyToken(token);
  await trackSession(session, req.get("User-Agent"));
  setSessionCookie(req, res, token, session);
  return res.status(201).json({ user: presentAccount(user), sessionId: browserSessionId(session) });
}

export async function login(req: Request, res: Response) {
  checkSessionEntry(req);
  const data = loginSchema.parse(req.body);
  const limit = loginBudget(data.email.toLowerCase());
  if (limit.retryAfter) {
    res.set("Retry-After", String(limit.retryAfter));
    throw new ApiError(429, "RATE_LIMITED", "Too many login attempts. Please try again later");
  }

  const user = await prisma.user.findUnique({ where: { email: data.email, deletedAt: null, suspendedAt: null }, select: { ...publicUserSelect, password: true } });
  const validLength = Buffer.byteLength(data.password) <= 72;
  const isMatch = await bcrypt.compare(validLength ? data.password : "chatty-invalid-password", validLength && user ? user.password : await dummyHash);
  if (!user || !isMatch || !validLength) {
    throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const userAgent = sessionAgent(req.get("User-Agent"));
  const { token, notice } = await prisma.$transaction(async (tx) => {
    const account = await lockAccount(tx, user.id);
    if (account.suspendedAt || account.password !== user.password || account.email !== user.email) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }
    await verifySecondFactor(tx, user.id, account, data.code);
    const token = signToken({ userId: user.id, version: account.sessionVersion });
    const session = verifyToken(token);
    await tx.activeSession.create({ data: { userId: user.id, tokenHash: session.sessionHash, userAgent, expiresAt: new Date(session.exp * 1000) } });
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    await tx.loginEvent.deleteMany({ where: { userId: user.id, createdAt: { lt: cutoff } } });
    const known = await tx.loginEvent.findFirst({ where: { userId: user.id, userAgent }, select: { id: true } });
    const newBrowser = !known && userAgent !== "Unknown browser";
    const event = await tx.loginEvent.create({ data: { userId: user.id, userAgent, newBrowser }, select: { createdAt: true } });
    return { token, notice: newBrowser && account.securityAlerts ? event : null };
  });
  if (notice) emitToUser(user.id, "account:login-alert", notice);
  const session = verifyToken(token);
  setSessionCookie(req, res, token, session);
  const { password: _password, ...safeUser } = user;
  return res.json({ user: presentAccount(safeUser), sessionId: browserSessionId(session) });
}

export async function me(req: Request, res: Response) {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId, deletedAt: null },
    select: publicUserSelect
  });
  if (!user) throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");

  return res.json({ user: presentAccount(user), sessionId: browserSessionId(req.user!) });
}

export async function logout(req: Request, res: Response) {
  await revokeSession(req.user!);
  disconnectSession(req.user!.sessionHash);
  clearSessionCookie(res);
  return res.status(204).end();
}

export function sessionCsrf(req: Request, res: Response) {
  checkOrigin(req);
  res.set("Cache-Control", "private, no-store").json({
    csrfToken: csrfToken(req.user!),
    sessionId: browserSessionId(req.user!)
  });
}

export async function sessionList(req: Request, res: Response) {
  const active = req.user!;
  const rows = await prisma.activeSession.findMany({
    where: { userId: active.userId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { id: true, tokenHash: true, userAgent: true, createdAt: true, expiresAt: true }
  });
  return res.json({ sessions: rows.map(({ tokenHash, ...info }) => ({ ...info, current: tokenHash === active.sessionHash })) });
}

export async function revokeDevice(req: Request, res: Response) {
  const id = z.uuid().parse(req.params.sessionId);
  const userId = req.user!.userId;
  const session = await prisma.activeSession.findFirst({ where: { id, userId, expiresAt: { gt: new Date() } } });
  if (!session) throw new ApiError(404, "SESSION_NOT_FOUND", "Session not found");
  await revokeSession({ userId, sessionHash: session.tokenHash, exp: Math.floor(session.expiresAt.getTime() / 1000) });
  disconnectSession(session.tokenHash);
  return res.status(204).end();
}
