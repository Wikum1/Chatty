import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { revokeSession, signToken } from "../utils/jwt.js";
import { disconnectSession } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import { requestBudget } from "../utils/rate-limit.js";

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
  password: z.string().min(1).max(1024)
});

const publicUserSelect = {
  id: true,
  name: true,
  email: true,
  avatarUrl: true,
  about: true,
  isOnline: true,
  lastSeen: true,
  createdAt: true
};

export async function register(req: Request, res: Response) {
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

  const token = signToken({ userId: user.id });
  return res.status(201).json({ user, token });
}

export async function login(req: Request, res: Response) {
  const data = loginSchema.parse(req.body);
  const limit = loginBudget(data.email.toLowerCase());
  if (limit.retryAfter) {
    res.set("Retry-After", String(limit.retryAfter));
    throw new ApiError(429, "RATE_LIMITED", "Too many login attempts. Please try again later");
  }

  const user = await prisma.user.findUnique({ where: { email: data.email } });
  const isMatch = await bcrypt.compare(data.password, user?.password ?? await dummyHash);
  if (!user || !isMatch) {
    throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const token = signToken({ userId: user.id });
  const { password: _password, ...safeUser } = user;
  return res.json({ user: safeUser, token });
}

export async function me(req: Request, res: Response) {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: publicUserSelect
  });
  if (!user) throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");

  return res.json({ user });
}

export async function logout(req: Request, res: Response) {
  await revokeSession(req.user!);
  disconnectSession(req.user!.sessionHash);
  return res.status(204).end();
}
