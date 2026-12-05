import { readFile } from "node:fs/promises";
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../prisma.js";
import { legacyStoredPath, maxAttachmentBytes, resolveStoredFile } from "../services/attachment-storage.js";
import { getAttachmentFormat } from "../services/attachment-format.js";

const attachmentFields = {
  storedPath: true,
  fileName: true,
  mimeType: true,
  size: true
} as const;

async function getLegacyAttachment(value: string, senderId: number, messageId: number) {
  const storedPath = legacyStoredPath(value);
  if (!storedPath) return null;

  return prisma.$transaction(async (tx) => {
    const attachment = await tx.attachment.findFirst({
      where: { storedPath, uploaderId: senderId, messageId: null },
      select: attachmentFields
    });
    if (!attachment) return null;

    const anotherReference = await tx.message.findFirst({
      where: { id: { not: messageId }, attachmentUrl: { contains: `/uploads/${storedPath}` } },
      select: { id: true }
    });
    return anotherReference ? null : attachment;
  });
}

export async function downloadAttachment(req: Request, res: Response, next: NextFunction, userId: number) {
  const requestedId = req.params.messageId;
  const messageId = Number(requestedId);
  if (typeof requestedId !== "string" || !/^\d+$/.test(requestedId) || !Number.isSafeInteger(messageId) ||
    messageId < 1 || messageId > 2147483647) {
    return res.sendStatus(404);
  }

  const message = await prisma.message.findFirst({
    where: {
      id: messageId,
      deletedForEveryone: false,
      type: { in: ["IMAGE", "AUDIO", "FILE"] },
      chat: { members: { some: { userId } } }
    },
    select: { senderId: true, attachmentUrl: true, attachment: { select: attachmentFields } }
  });
  if (!message) return res.sendStatus(404);

  const attachment = message.attachment ?? (message.attachmentUrl
    ? await getLegacyAttachment(message.attachmentUrl, message.senderId, messageId)
    : null);
  if (!attachment) return res.sendStatus(404);

  const file = await resolveStoredFile(attachment.storedPath);
  if (!file || file.size !== attachment.size || file.size > maxAttachmentBytes) return res.sendStatus(404);

  let mimeType = attachment.mimeType;
  if (!attachment.storedPath.startsWith("validated/")) {
    const format = getAttachmentFormat(await readFile(file.filename), mimeType, attachment.fileName);
    if (!format) return res.sendStatus(404);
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
    if (!res.headersSent && (error.status === 416 || error.status === 404)) {
      res.removeHeader("Content-Disposition");
      return res.status(error.status).end();
    }
    next(error);
  });
}
