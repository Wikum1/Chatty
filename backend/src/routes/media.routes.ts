import { createHash, randomBytes } from "node:crypto";
import { Router, type CookieOptions, type Request } from "express";
import { config } from "../config.js";
import { downloadAttachment } from "../controllers/attachment.controller.js";
import { requireAuth } from "../middleware/auth.js";

const origin = new URL(config.clientUrl);
const secure = origin.protocol === "https:";
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
const sessionDuration = 5 * 60 * 1000;
const cookieName = "chatty_media";
const cookieOptions: CookieOptions = {
  path: "/api/media",
  httpOnly: true,
  sameSite: "strict",
  secure
};

type MediaSession = {
  userId: number;
  bearerId: string;
  expiresAt: number;
};

const sessions = new Map<string, MediaSession>();
const sessionsByBearer = new Map<string, string>();
const revoked = new Map<string, number>();

function removeSession(id: string) {
  const session = sessions.get(id);
  if (!session) return;
  if (sessionsByBearer.get(session.bearerId) === id) sessionsByBearer.delete(session.bearerId);
  sessions.delete(id);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) removeSession(id);
  }
  for (const [id, expiresAt] of revoked) {
    if (expiresAt <= now) revoked.delete(id);
  }
}, sessionDuration).unref();

function getSessionId(req: Request) {
  return req.headers.cookie?.match(/(?:^|;\s*)chatty_media=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
}

function getSession(id: string | undefined) {
  const session = id ? sessions.get(id) : undefined;
  if (session && session.expiresAt > Date.now() && !revoked.has(session.bearerId)) return session;
  if (id) removeSession(id);
  return undefined;
}

function getBearerId(req: Request) {
  return createHash("sha256").update(req.get("Authorization") ?? "").digest("hex");
}

export const mediaRouter = Router();

mediaRouter.use((_req, res, next) => {
  res.set({
    "Cache-Control": "private, no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff"
  });
  next();
});

mediaRouter.use("/session", (req, res, next) => {
  if ((!secure && !loopback) || req.get("Origin") !== origin.origin || req.get("X-Chatty-Media") !== "1") {
    return res.status(403).json({ message: "Media session request rejected" });
  }
  next();
});

mediaRouter.post("/session", requireAuth, (req, res) => {
  const bearerId = getBearerId(req);
  const now = Date.now();
  const expiresAt = Math.min((req.user?.exp ?? 0) * 1000, now + sessionDuration);
  if (!req.user || expiresAt <= now || revoked.has(bearerId)) {
    return res.status(401).json({ message: "Media session expired" });
  }

  const currentId = getSessionId(req);
  const previousId = sessionsByBearer.get(bearerId);
  const id = previousId && getSession(previousId) ? previousId : randomBytes(32).toString("base64url");
  if (currentId && currentId !== id) removeSession(currentId);
  sessions.set(id, { userId: req.user.userId, bearerId, expiresAt });
  sessionsByBearer.set(bearerId, id);
  return res.cookie(cookieName, id, { ...cookieOptions, maxAge: expiresAt - now }).status(204).end();
});

mediaRouter.delete("/session", requireAuth, (req, res) => {
  const bearerId = getBearerId(req);
  revoked.set(bearerId, (req.user?.exp ?? 0) * 1000);
  const previousId = sessionsByBearer.get(bearerId);
  if (previousId) removeSession(previousId);
  const id = getSessionId(req);
  if (id) removeSession(id);
  return res.clearCookie(cookieName, cookieOptions).status(204).end();
});

mediaRouter.get("/messages/:messageId", async (req, res, next) => {
  const session = getSession(getSessionId(req));
  if (!session) return res.status(401).json({ message: "Media session required" });
  await downloadAttachment(req, res, next, session.userId);
});
