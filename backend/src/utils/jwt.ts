import { createHash, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { removePushSubscriptions } from "../services/push-subscriptions.js";
import { ApiError } from "./api-error.js";

const issuer = "chatty";
const audience = "chatty-api";

export type JwtPayload = {
  userId: number;
  exp: number;
  sessionHash: string;
  version: number;
};

export function signToken(payload: { userId: number; version: number }) {
  const options: SignOptions = {
    expiresIn: config.jwtExpiresIn as SignOptions["expiresIn"],
    algorithm: "HS256",
    issuer,
    audience,
    jwtid: randomUUID()
  };

  return jwt.sign(payload, config.jwtSecret, {
    ...options
  });
}

export function verifyToken(token: string) {
  const claims = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
  if (typeof claims !== "object" || !Number.isInteger(claims.userId) || claims.userId < 1 ||
    claims.userId > 2147483647 || !Number.isSafeInteger(claims.exp) || !Number.isSafeInteger(claims.iat) ||
    claims.exp! <= claims.iat! || (claims.version !== undefined && (!Number.isInteger(claims.version) || claims.version < 0 || claims.version > 2147483647)) ||
    (claims.iss !== undefined || claims.aud !== undefined) &&
      (claims.iss !== issuer || claims.aud !== audience || typeof claims.jti !== "string")) {
    throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  }
  // Older signed tokens remain valid through their original expiration.
  return {
    userId: claims.userId as number,
    exp: claims.exp!,
    version: claims.version ?? 0,
    sessionHash: createHash("sha256").update(token).digest("hex")
  };
}

export async function assertSessionActive(session: JwtPayload, database: Pick<typeof prisma, "$queryRaw"> = prisma) {
  if (session.exp * 1000 <= Date.now()) throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  const active = await database.$queryRaw<{ id: number }[]>`
    SELECT id FROM User WHERE id = ${session.userId} AND deletedAt IS NULL AND suspendedAt IS NULL AND sessionVersion = ${session.version}
    AND NOT EXISTS (SELECT 1 FROM RevokedSession WHERE tokenHash = ${session.sessionHash})
  `;
  if (!active.length) {
    throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  }
}

export function sessionAgent(agent?: string) {
  return agent?.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 255) || "Unknown browser";
}

export async function trackSession(session: JwtPayload, agent?: string) {
  const { userId, sessionHash, exp } = session;
  if (await prisma.activeSession.findUnique({ where: { tokenHash: sessionHash }, select: { id: true } })) return;
  await prisma.$transaction(async (tx) => {
    const users = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM User WHERE id = ${userId} AND deletedAt IS NULL AND suspendedAt IS NULL AND sessionVersion = ${session.version} FOR UPDATE`;
    if (!users.length || await tx.revokedSession.findUnique({ where: { tokenHash: sessionHash } })) return;
    await tx.activeSession.upsert({
      where: { tokenHash: sessionHash },
      create: {
        userId, tokenHash: sessionHash, userAgent: sessionAgent(agent),
        expiresAt: new Date(exp * 1000)
      },
      update: {}
    });
  });
}

let nextPrune = 0;

export async function revokeSession(session: Pick<JwtPayload, "userId" | "sessionHash" | "exp">) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM User WHERE id = ${session.userId} FOR UPDATE`;
    await tx.revokedSession.upsert({
      where: { tokenHash: session.sessionHash },
      create: { tokenHash: session.sessionHash, expiresAt: new Date(session.exp * 1000) },
      update: {}
    });
    await tx.activeSession.deleteMany({ where: { tokenHash: session.sessionHash, userId: session.userId } });
    await removePushSubscriptions(tx, session.userId, session.sessionHash);
  });
  const now = Date.now();
  if (now >= nextPrune) {
    nextPrune = now + 15 * 60 * 1000;
    void prisma.revokedSession.deleteMany({ where: { expiresAt: { lte: new Date(now - 5 * 60 * 1000) } } })
      .catch(() => console.error("Could not prune expired session records"));
    void prisma.activeSession.deleteMany({ where: { expiresAt: { lte: new Date(now) } } })
      .catch(() => console.error("Could not prune expired active sessions"));
  }
}
