import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { config } from "../config.js";
import { ApiError } from "./api-error.js";
import type { JwtPayload } from "./jwt.js";

const origin = new URL(config.clientUrl);
export const clientOrigin = origin.origin;
const secure = origin.protocol === "https:";
const localDevelopment = process.env.NODE_ENV !== "production" && origin.protocol === "http:" &&
  ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
const cookieName = localDevelopment ? "chatty_session_dev" : "__Host-chatty_session";
const cookieOptions = { httpOnly: true, secure, sameSite: "lax", path: "/" } as const;

export function sessionCookie(req: Pick<Request, "headers">) {
  const entries = req.headers.cookie?.split(";").map((entry) => entry.trim())
    .filter((entry) => entry.split("=", 1)[0].trim() === cookieName) ?? [];
  if (entries.length === 0) return undefined;
  return entries.length === 1 && entries[0].startsWith(cookieName + "=") ? entries[0].slice(cookieName.length + 1) : "";
}

export function isMutation(method: string) {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

export function checkOrigin(req: Request, required = false) {
  const supplied = req.get("Origin");
  if ((required || supplied !== undefined) && supplied !== clientOrigin) {
    throw new ApiError(403, "INVALID_ORIGIN", "Request origin rejected");
  }
}

export function checkSessionEntry(req: Request) {
  checkOrigin(req, true);
  rejectBrowserBearer(req);
  if (!secure && !localDevelopment) {
    throw new ApiError(503, "SESSION_HTTPS_REQUIRED", "Browser sign-in requires HTTPS");
  }
}

export function rejectBrowserBearer(req: Request) {
  if (req.headers.authorization !== undefined) {
    // Legacy clients treat a 401 as a signal to clear local drafts and queued sends.
    throw new ApiError(403, "REAUTH_REQUIRED", "Sign in again using the updated app.");
  }
}

export function setSessionCookie(req: Request, res: Response, token: string, session: JwtPayload) {
  if (req.get("Origin") === clientOrigin && (secure || localDevelopment)) {
    res.cookie(cookieName, token, { ...cookieOptions, expires: new Date(session.exp * 1000) });
  }
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(cookieName, cookieOptions);
}

export function csrfToken(session: JwtPayload) {
  return createHmac("sha256", config.jwtSecret).update("chatty/http-csrf/v1:").update(session.sessionHash).digest("hex");
}

export function browserSessionId(session: JwtPayload) {
  return createHmac("sha256", config.jwtSecret).update("chatty/browser-session-id/v1:").update(session.sessionHash).digest("hex");
}

export function matchesCsrf(token: unknown, session: JwtPayload) {
  return typeof token === "string" && /^[a-f0-9]{64}$/.test(token) &&
    timingSafeEqual(Buffer.from(token), Buffer.from(csrfToken(session)));
}

export function checkCsrf(req: Request, session: JwtPayload) {
  if (!matchesCsrf(req.get("X-Chatty-CSRF"), session)) {
    throw new ApiError(403, "INVALID_CSRF", "Request verification failed");
  }
}
