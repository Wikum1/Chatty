import { randomBytes } from "node:crypto";
import { Router, type CookieOptions, type Request } from "express";
import { config } from "../config.js";
import { downloadAttachment, serveStoredAttachment } from "../controllers/attachment.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { assertSessionActive, revokeSession, verifyToken } from "../utils/jwt.js";
import { disconnectSession } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import { rateLimit } from "../utils/rate-limit.js";
import { pathId } from "../utils/request-input.js";
import { prisma } from "../prisma.js";
import { storedAttachmentFields } from "../services/attachment-storage.js";
import { canViewStories } from "../services/story-access.js";
import { clearSessionCookie, sessionCookie } from "../utils/http-session.js";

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
  exp: number;
  version: number;
};

const sessions = new Map<string, MediaSession>();
const sessionsByBearer = new Map<string, string>();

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
}, sessionDuration).unref();

function getSessionId(req: Request) {
  return req.headers.cookie?.match(/(?:^|;\s*)chatty_media=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
}

function getSession(id: string | undefined) {
  const session = id ? sessions.get(id) : undefined;
  if (session && session.expiresAt > Date.now()) return session;
  if (id) removeSession(id);
  return undefined;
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
    throw new ApiError(403, "INVALID_ORIGIN", "Media session request rejected");
  }
  next();
});

mediaRouter.post("/session", requireAuth, rateLimit(30, 60000, (req) => String(req.user!.userId)), (req, res) => {
  const { sessionHash: bearerId, exp, userId, version } = req.user!;
  const now = Date.now();
  const expiresAt = Math.min(exp * 1000, now + sessionDuration);
  if (expiresAt <= now) throw new ApiError(401, "INVALID_SESSION", "Media session expired");

  const currentId = getSessionId(req);
  const previousId = sessionsByBearer.get(bearerId);
  const id = previousId && getSession(previousId) ? previousId : randomBytes(32).toString("base64url");
  if (currentId && currentId !== id) removeSession(currentId);
  sessions.set(id, { userId, bearerId, expiresAt, exp, version });
  sessionsByBearer.set(bearerId, id);
  return res.cookie(cookieName, id, { ...cookieOptions, maxAge: expiresAt - now }).status(204).end();
});

mediaRouter.delete("/session", requireAuth, async (req, res) => {
  const bearerId = req.user!.sessionHash;
  await revokeSession(req.user!);
  disconnectSession(bearerId);
  const previousId = sessionsByBearer.get(bearerId);
  if (previousId) removeSession(previousId);
  const id = getSessionId(req);
  if (id) removeSession(id);
  clearSessionCookie(res);
  return res.clearCookie(cookieName, cookieOptions).status(204).end();
});

async function verifiedMediaUser(req: Request) {
  const session = getSession(getSessionId(req));
  if (!session) throw new ApiError(401, "INVALID_SESSION", "Media session required");
  const cookie = sessionCookie(req);
  try {
    if (!cookie || verifyToken(cookie).sessionHash !== session.bearerId) throw new Error("Media session mismatch");
  } catch {
    throw new ApiError(401, "INVALID_SESSION", "Media session required");
  }
  await assertSessionActive({ userId: session.userId, sessionHash: session.bearerId, exp: session.exp, version: session.version });
  return session.userId;
}

mediaRouter.get("/messages/:messageId", async (req, res, next) => {
  await downloadAttachment(req, res, next, await verifiedMediaUser(req));
});

mediaRouter.get("/stories/:id", async (req, res, next) => {
  const viewerId = await verifiedMediaUser(req);
  const story = await prisma.story.findFirst({ where: { ...canViewStories(viewerId), id: pathId.parse(req.params.id) },
    select: { attachment: { select: storedAttachmentFields } } });
  if (!story?.attachment) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
  await serveStoredAttachment(req, res, next, story.attachment);
});

mediaRouter.get("/stickers/:id", async (req, res, next) => {
  const userId = await verifiedMediaUser(req);
  const sticker = await prisma.stickerAsset.findFirst({ where: { id: pathId.parse(req.params.id), pack: { userId } },
    select: { attachment: { select: storedAttachmentFields } } });
  if (!sticker) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
  await serveStoredAttachment(req, res, next, sticker.attachment);
});

mediaRouter.get("/covers/:id", async (req, res, next) => {
  const viewerId = await verifiedMediaUser(req);
  const profile = await prisma.user.findFirst({ where: { id: pathId.parse(req.params.id), deletedAt: null,
    OR: [ { id: viewerId }, { blockedBy: { none: { blockerId: viewerId } }, blockedUsers: { none: { blockedId: viewerId } },
      chatMembers: { some: { chat: { members: { some: { userId: viewerId } } } } } } ] }, select: { cover: { select: storedAttachmentFields } } });
  if (!profile?.cover) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
  await serveStoredAttachment(req, res, next, profile.cover);
});
