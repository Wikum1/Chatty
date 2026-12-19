import type { NextFunction, Request, Response } from "express";
import { assertSessionActive, trackSession, verifyToken } from "../utils/jwt.js";
import { ApiError } from "../utils/api-error.js";
import { browserSessionId, checkCsrf, checkOrigin, isMutation, rejectBrowserBearer, sessionCookie } from "../utils/http-session.js";

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = sessionCookie(req);
  rejectBrowserBearer(req);
  if (!token || token.length > 4096) {
    throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  }
  try {
    req.user = verifyToken(token);
  } catch {
    throw new ApiError(401, "INVALID_SESSION", "Invalid or expired session");
  }
  const expected = req.get("X-Chatty-Session");
  if (expected !== undefined && expected !== browserSessionId(req.user)) {
    throw new ApiError(401, "INVALID_SESSION", "The session changed");
  }
  if (isMutation(req.method)) {
    checkOrigin(req, true);
    checkCsrf(req, req.user);
  }
  await assertSessionActive(req.user);
  await trackSession(req.user, req.get("User-Agent"));
  return next();
}
