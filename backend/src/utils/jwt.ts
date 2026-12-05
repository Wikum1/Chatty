import { createHash, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { ApiError } from "./api-error.js";

const issuer = "chatty";
const audience = "chatty-api";

export type JwtPayload = {
  userId: number;
  exp: number;
  sessionHash: string;
};

export function signToken(payload: { userId: number }) {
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
    claims.exp! <= claims.iat! || (claims.iss !== undefined || claims.aud !== undefined) &&
      (claims.iss !== issuer || claims.aud !== audience || typeof claims.jti !== "string")) {
    throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  }
  // Older signed tokens remain valid through their original expiration.
  return {
    userId: claims.userId as number,
    exp: claims.exp!,
    sessionHash: createHash("sha256").update(token).digest("hex")
  };
}

export async function assertSessionActive(session: JwtPayload) {
  if (session.exp * 1000 <= Date.now()) throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  const active = await prisma.$queryRaw<{ id: number }[]>`
    SELECT id FROM User WHERE id = ${session.userId}
    AND NOT EXISTS (SELECT 1 FROM RevokedSession WHERE tokenHash = ${session.sessionHash})
  `;
  if (!active.length) {
    throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  }
}

export async function trackSession(session: JwtPayload, agent?: string) {
  const { userId, sessionHash, exp } = session;
  if (await prisma.activeSession.findUnique({ where: { tokenHash: sessionHash }, select: { id: true } })) return;
  await prisma.$transaction(async (tx) => {
    const users = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
    if (!users.length || await tx.revokedSession.findUnique({ where: { tokenHash: sessionHash } })) return;
    await tx.activeSession.upsert({
      where: { tokenHash: sessionHash },
      create: {
        userId, tokenHash: sessionHash, userAgent: agent?.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 255) || "Unknown browser",
        expiresAt: new Date(exp * 1000)
      },
      update: {}
    });
  });
}

let nextPrune = 0;

export async function revokeSession(session: JwtPayload) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM User WHERE id = ${session.userId} FOR UPDATE`;
    await tx.revokedSession.upsert({
      where: { tokenHash: session.sessionHash },
      create: { tokenHash: session.sessionHash, expiresAt: new Date(session.exp * 1000) },
      update: {}
    });
    await tx.activeSession.deleteMany({ where: { tokenHash: session.sessionHash, userId: session.userId } });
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
