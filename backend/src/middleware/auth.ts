import type { NextFunction, Request, Response } from "express";
import { assertSessionActive, trackSession, verifyToken } from "../utils/jwt.js";
import { ApiError } from "../utils/api-error.js";

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? "")?.[1];
  if (!token || token.length > 4096) throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  try {
    req.user = verifyToken(token);
  } catch {
    throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  }
  await assertSessionActive(req.user);
  await trackSession(req.user, req.get("User-Agent"));
  return next();
}
