import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { AccountTokenPurpose } from "@prisma/client";
import { prisma } from "../prisma.js";
import { disconnectSession } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import type { AccountMailer } from "./account-mail.js";
import { invalidateAccountSessions } from "./account-mfa.js";

const invalidLink = () => new ApiError(400, "ACCOUNT_LINK_INVALID", "This link is invalid or has expired. Request a new one.");
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const lifetime = { VERIFY_EMAIL: 30 * 60 * 1000, RESET_PASSWORD: 15 * 60 * 1000 };

export function accountRecovery(mailer: AccountMailer) {
  const pendingEmails = new Set<string>();
  let nextPrune = 0;

  async function sendLink(userId: number, purpose: AccountTokenPurpose) {
    if (!mailer) throw new ApiError(503, "ACCOUNT_MAIL_DISABLED", "Account emails are unavailable on this server.");
    const token = randomBytes(32).toString("base64url");
    const hash = hashToken(token);
    const user = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } });
      if (!user || (purpose === "VERIFY_EMAIL" && user.emailVerifiedAt)) return null;
      const now = new Date();
      const recent = await tx.accountToken.count({ where: { userId, purpose, createdAt: { gt: new Date(now.getTime() - 60_000) } } });
      if (recent) return null;
      await tx.accountToken.create({ data: { hash, userId, purpose, expiresAt: new Date(now.getTime() + lifetime[purpose]) } });
      return user;
    });
    if (!user) return;
    if (Date.now() >= nextPrune) {
      nextPrune = Date.now() + 60 * 60 * 1000;
      void prisma.accountToken.deleteMany({ where: { expiresAt: { lte: new Date() } } }).catch(() => undefined);
    }
    const verify = purpose === "VERIFY_EMAIL";
    const url = mailer.url(verify ? "/verify-email" : "/reset-password", token);
    try {
      await mailer.deliver({
        to: user.email, subject: verify ? "Verify your Chatty email" : "Reset your Chatty password",
        text: `${verify ? "Verify your email" : "Reset your password"} using this one-time link:\n${url}\n\n` +
          `It expires in ${lifetime[purpose] / 60000} minutes. If you did not request it, you can ignore this email.`
      });
    } catch (error) {
      await prisma.accountToken.deleteMany({ where: { hash } });
      throw error;
    }
  }

  async function consume(token: string, purpose: AccountTokenPurpose, newPassword?: string) {
    const hash = hashToken(token);
    const existing = await prisma.accountToken.findUnique({ where: { hash }, select: { userId: true, expiresAt: true, purpose: true } });
    if (!existing || existing.purpose !== purpose || existing.expiresAt.getTime() <= Date.now()) throw invalidLink();
    const password = newPassword ? await bcrypt.hash(newPassword, 12) : undefined;
    const ended = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${existing.userId} FOR UPDATE`;
      const claimed = await tx.accountToken.deleteMany({ where: { hash, purpose, expiresAt: { gt: new Date() } } });
      if (claimed.count !== 1) throw invalidLink();
      const userId = existing.userId;
      await tx.accountToken.deleteMany({ where: { userId, purpose } });
      if (!password) {
        await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
        return [];
      }
      await tx.user.update({ where: { id: userId }, data: { password, mfaPendingSecret: null, mfaPendingUntil: null } });
      return invalidateAccountSessions(tx, userId);
    });
    for (const { tokenHash } of ended) disconnectSession(tokenHash);
  }

  return {
    mailAvailable: mailer !== null,
    verifyRequest: (userId: number) => sendLink(userId, "VERIFY_EMAIL"),
    verify: (token: string) => consume(token, "VERIFY_EMAIL"),
    reset: (token: string, password: string) => consume(token, "RESET_PASSWORD", password),
    resetRequest(email: string) {
      // Response behavior is independent of address ownership and of delivery outcomes.
      if (!mailer || pendingEmails.has(email) || pendingEmails.size >= 20) return;
      pendingEmails.add(email);
      void prisma.user.findUnique({ where: { email }, select: { id: true, emailVerifiedAt: true } })
        .then((user) => user?.emailVerifiedAt ? sendLink(user.id, "RESET_PASSWORD") : undefined)
        .catch(() => undefined)
        .finally(() => pendingEmails.delete(email));
    }
  };
}
