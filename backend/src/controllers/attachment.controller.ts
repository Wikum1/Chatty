import { readFile } from "node:fs/promises";
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../prisma.js";
import { findLegacyAttachment, maxAttachmentBytes, resolveStoredFile, storedAttachmentFields } from "../services/attachment-storage.js";
import { getAttachmentFormat } from "../services/attachment-format.js";
import { ApiError } from "../utils/api-error.js";
import { visibleMessages } from "../services/message.service.js";

function unavailable() {
  return new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
}

export async function downloadAttachment(req: Request, res: Response, next: NextFunction, userId: number) {
  const requestedId = req.params.messageId;
  const messageId = Number(requestedId);
  if (typeof requestedId !== "string" || !/^\d+$/.test(requestedId) || !Number.isSafeInteger(messageId) ||
    messageId < 1 || messageId > 2147483647) {
    throw unavailable();
  }

  const message = await prisma.message.findFirst({
    where: {
      id: messageId,
      ...visibleMessages(),
      type: { in: ["IMAGE", "AUDIO", "FILE"] },
      chat: { members: { some: { userId } } }
    },
    select: {
      senderId: true, attachmentUrl: true, attachment: { select: storedAttachmentFields },
      sharedAttachment: { select: storedAttachmentFields }
    }
  });
  if (!message) throw unavailable();

  const { attachmentUrl } = message;
  const attachment = message.attachment ?? message.sharedAttachment ?? (attachmentUrl
    ? await prisma.$transaction((tx) => findLegacyAttachment(tx, attachmentUrl, message.senderId, messageId))
    : null);
  if (!attachment) throw unavailable();

  return serveStoredAttachment(req, res, next, attachment);
}

export async function serveStoredAttachment(req: Request, res: Response, next: NextFunction, attachment: {
  storedPath: string; fileName: string; mimeType: string; size: number;
}) {
  const file = await resolveStoredFile(attachment.storedPath);
  if (!file || file.size !== attachment.size || file.size > maxAttachmentBytes) throw unavailable();

  let mimeType = attachment.mimeType;
  if (!attachment.storedPath.startsWith("validated/")) {
    const format = getAttachmentFormat(await readFile(file.filename), mimeType, attachment.fileName);
    if (!format) throw unavailable();
    mimeType = format.mimeType;
  }

  const inline = /^(image|audio|video)\//.test(mimeType);
  if (!inline) res.attachment(attachment.fileName);
  res.set({
    "Content-Type": mimeType,
    "Content-Security-Policy": "sandbox"
  });
  return res.sendFile(file.filename, {
    cacheControl: false,
    lastModified: false,
    acceptRanges: true
  }, (error?: Error & { status?: number; code?: string }) => {
    if (!error || error.code === "ECONNABORTED" || res.destroyed) return;
    if (!res.headersSent && error.status === 416) {
      res.removeHeader("Content-Disposition");
      return res.status(error.status).end();
    }
    if (!res.headersSent && error.status === 404) {
      res.removeHeader("Content-Disposition");
      return next(unavailable());
    }
    next(error);
  });
}
