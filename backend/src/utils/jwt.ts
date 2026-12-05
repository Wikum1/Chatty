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

let nextPrune = 0;

export async function revokeSession(session: JwtPayload) {
  await prisma.revokedSession.upsert({
    where: { tokenHash: session.sessionHash },
    create: { tokenHash: session.sessionHash, expiresAt: new Date(session.exp * 1000) },
    update: {}
  });
  const now = Date.now();
  if (now >= nextPrune) {
    nextPrune = now + 15 * 60 * 1000;
    void prisma.revokedSession.deleteMany({ where: { expiresAt: { lte: new Date(now - 5 * 60 * 1000) } } })
      .catch(() => console.error("Could not prune expired session records"));
  }
}
