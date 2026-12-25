import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { baseMimeType, getAttachmentFormat } from "../services/attachment-format.js";
import { allocateStoredPath, maxAttachmentBytes, storeValidatedFile } from "../services/attachment-storage.js";
import { ApiError } from "../utils/api-error.js";
import { assertSessionActive } from "../utils/jwt.js";

const uploadSchema = z.object({
  dataUrl: z.string().min(1),
  fileName: z.string().trim().min(1).max(180).regex(/^[^\x00-\x1f\x7f\/\\]+$/),
  mimeType: z.string().min(1).max(120),
  kind: z.enum(["document", "media", "camera", "audio", "voice"])
});

function allowsKind(kind: z.infer<typeof uploadSchema>["kind"], mimeType: string) {
  if (kind === "voice" || kind === "audio") return mimeType.startsWith("audio/");
  if (kind === "media" || kind === "camera") return /^(image|video)\//.test(mimeType);
  return !/^(image|video|audio)\//.test(mimeType);
}

export async function uploadFile(req: Request, res: Response) {
  const data = uploadSchema.safeParse(req.body);
  if (!data.success) throw new ApiError(400, "INVALID_INPUT", "Invalid attachment upload");
  const { dataUrl, fileName, mimeType, kind } = data.data;

  const separator = dataUrl.indexOf(",");
  if (separator <= 5 || separator > 150 || !dataUrl.startsWith("data:") ||
    !dataUrl.slice(5, separator).toLowerCase().endsWith(";base64") ||
    baseMimeType(dataUrl.slice(5, separator)) !== baseMimeType(mimeType)) {
    throw new ApiError(400, "INVALID_INPUT", "Invalid file data");
  }
  const encoded = dataUrl.slice(separator + 1);
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  if (encoded.length / 4 * 3 - padding > maxAttachmentBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "File must be 50MB or smaller");
  }
  if (!encoded.length || encoded.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(encoded.slice(0, encoded.length - padding))) {
    throw new ApiError(400, "INVALID_INPUT", "Invalid file data");
  }

  const buffer = Buffer.from(encoded, "base64");
  const format = getAttachmentFormat(buffer, mimeType, fileName);
  if (!format || !allowsKind(kind, format.mimeType)) {
    throw new ApiError(415, "UNSUPPORTED_FILE", "Unsupported file type or file contents do not match");
  }

  const storedPath = allocateStoredPath(format.extension);
  const attachment = await prisma.$transaction(async (tx) => {
    await assertSessionActive(req.user!, tx);
    // Reserve the unique database path before publication. Recovery takes the
    // same row lock; the metadata is visible only after the file is complete.
    const record = await tx.attachment.create({
      data: {
        uploaderId: req.user!.userId, storedPath, fileName, mimeType: format.mimeType,
        size: buffer.length, kind, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
      },
      select: { id: true, fileName: true, mimeType: true, size: true, kind: true }
    });
    await storeValidatedFile(buffer, format.extension, storedPath);
    return record;
  }, { timeout: 60_000, isolationLevel: "ReadCommitted" });
  // An ambiguous commit must leave a published file intact. Stale unregistered
  // files are recovered conservatively by attachment cleanup.

  return res.status(201).json({ file: attachment });
}
