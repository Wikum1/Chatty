import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { signToken } from "../utils/jwt.js";

const registerSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(6)
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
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
    return res.status(409).json({ message: "Email already registered" });
  }

  const password = await bcrypt.hash(data.password, 10);
  const user = await prisma.user.create({
    data: { ...data, password },
    select: publicUserSelect
  });

  const token = signToken({ userId: user.id, email: user.email });
  return res.status(201).json({ user, token });
}

export async function login(req: Request, res: Response) {
  const data = loginSchema.parse(req.body);

  const user = await prisma.user.findUnique({ where: { email: data.email } });
  if (!user) {
    return res.status(401).json({ message: "Invalid email or password" });
  }

  const isMatch = await bcrypt.compare(data.password, user.password);
  if (!isMatch) {
    return res.status(401).json({ message: "Invalid email or password" });
  }

  const token = signToken({ userId: user.id, email: user.email });
  const { password: _password, ...safeUser } = user;
  return res.json({ user: safeUser, token });
}

export async function me(req: Request, res: Response) {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: publicUserSelect
  });

  return res.json({ user });
}
