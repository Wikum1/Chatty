import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { prisma } from "../prisma.js";
import { ApiError } from "../utils/api-error.js";
import { requestBudget } from "../utils/rate-limit.js";
import type { JwtPayload } from "../utils/jwt.js";
import { createAuthenticator, matchAuthenticator } from "./account-totp.js";
import { removePushSubscriptions } from "./push-subscriptions.js";

const invalidCode = () => new ApiError(401, "MFA_INVALID", "Enter a new authenticator code or an unused recovery code.");
const invalidSession = () => new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
const attempt = requestBudget(8, 5 * 60 * 1000);
const recoveryHash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function lockAccount(tx: Prisma.TransactionClient, userId: number) {
  await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
  const user = await tx.user.findUnique({ where: { id: userId, deletedAt: null }, select: {
    email: true, emailVerifiedAt: true, password: true, sessionVersion: true, suspendedAt: true, mfaSecret: true, securityAlerts: true,
    mfaPendingSecret: true, mfaPendingUntil: true, mfaLastStep: true
  } });
  if (!user) throw invalidSession();
  return user;
}

export async function requireCurrentAccount(tx: Prisma.TransactionClient, session: JwtPayload) {
  const account = await lockAccount(tx, session.userId);
  if (session.exp * 1000 <= Date.now() || account.sessionVersion !== session.version ||
      await tx.revokedSession.findUnique({ where: { tokenHash: session.sessionHash } })) throw invalidSession();
  return account;
}

export function checkMfaBudget(userId: number) {
  if (attempt(String(userId)).retryAfter) throw new ApiError(429, "RATE_LIMITED", "Too many code attempts. Wait a few minutes and try again.");
}

export async function verifySecondFactor(tx: Prisma.TransactionClient, userId: number,
  account: { mfaSecret: string | null; mfaLastStep: number }, code: string | undefined) {
  if (!account.mfaSecret) return;
  if (!code) throw new ApiError(401, "MFA_REQUIRED", "Enter an authenticator code or a recovery code.");
  checkMfaBudget(userId);
  const recovery = code.toLowerCase().replaceAll("-", "");
  if (/^[a-f0-9]{20}$/.test(recovery)) {
    const consumed = await tx.mfaRecoveryCode.deleteMany({ where: { userId, hash: recoveryHash(recovery) } });
    if (consumed.count === 1) return;
  } else if (/^\d{6}$/.test(code)) {
    const step = matchAuthenticator(userId, account.mfaSecret, code, account.mfaLastStep);
    if (step !== null) {
      await tx.user.update({ where: { id: userId }, data: { mfaLastStep: step } });
      return;
    }
  }
  throw invalidCode();
}

export async function invalidateAccountSessions(tx: Prisma.TransactionClient, userId: number) {
  await tx.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
  const sessions = await tx.activeSession.findMany({ where: { userId }, select: { tokenHash: true } });
  await tx.activeSession.deleteMany({ where: { userId } });
  await removePushSubscriptions(tx, userId);
  return sessions;
}

export async function beginMfa(session: JwtPayload, password: string) {
  checkMfaBudget(session.userId);
  return prisma.$transaction(async (tx) => {
    const user = await requireCurrentAccount(tx, session);
    if (!await bcrypt.compare(password, user.password)) throw new ApiError(401, "INVALID_CREDENTIALS", "The current password is incorrect.");
    if (!user.emailVerifiedAt) throw new ApiError(409, "EMAIL_VERIFICATION_REQUIRED", "Verify your email before setting up an authenticator.");
    if (user.mfaSecret) throw new ApiError(409, "MFA_ALREADY_ENABLED", "An authenticator is already enabled.");
    const { encrypted, setupKey, uri } = createAuthenticator(session.userId, user.email);
    await tx.user.update({ where: { id: session.userId }, data: { mfaPendingSecret: encrypted, mfaPendingUntil: new Date(Date.now() + 10 * 60_000) } });
    const values = Array.from({ length: 8 }, () => randomBytes(10).toString("hex"));
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: session.userId } });
    await tx.mfaRecoveryCode.createMany({ data: values.map((value) => ({ userId: session.userId, hash: recoveryHash(value) })) });
    return { setupKey, uri, recoveryCodes: values.map((value) => value.match(/.{5}/g)!.join("-")) };
  });
}

export async function enableMfa(session: JwtPayload, code: string) {
  checkMfaBudget(session.userId);
  return prisma.$transaction(async (tx) => {
    const userId = session.userId;
    const user = await requireCurrentAccount(tx, session);
    if (user.mfaSecret || !user.mfaPendingSecret || !user.mfaPendingUntil || user.mfaPendingUntil.getTime() <= Date.now()) {
      throw new ApiError(409, "MFA_SETUP_EXPIRED", "Start authenticator setup again.");
    }
    const step = matchAuthenticator(userId, user.mfaPendingSecret, code, -1);
    if (step === null) throw invalidCode();
    await tx.user.update({ where: { id: userId }, data: {
      mfaSecret: user.mfaPendingSecret, mfaPendingSecret: null, mfaPendingUntil: null, mfaLastStep: step
    } });
    return invalidateAccountSessions(tx, userId);
  });
}

export async function disableMfa(session: JwtPayload, password: string, code: string) {
  return prisma.$transaction(async (tx) => {
    const userId = session.userId;
    const user = await requireCurrentAccount(tx, session);
    if (!await bcrypt.compare(password, user.password)) throw new ApiError(401, "INVALID_CREDENTIALS", "The current password is incorrect.");
    await verifySecondFactor(tx, userId, user, code);
    if (!user.mfaSecret) return [];
    await tx.user.update({ where: { id: userId }, data: { mfaSecret: null, mfaPendingSecret: null, mfaPendingUntil: null, mfaLastStep: 0 } });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    return invalidateAccountSessions(tx, userId);
  });
}
