
import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";

const uploadSchema = z.object({
  dataUrl: z.string().min(1),
  fileName: z.string().min(1).max(180),
  mimeType: z.string().min(1).max(120),
  kind: z.enum(["document", "media", "camera", "audio", "voice"])
});

const allowedMimePrefixes = ["image/", "video/", "audio/"];

const allowedDocumentMimes = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain"
]);

const allowedDocumentExtensions = new Set([
  ".pdf", ".doc", ".docx", ".ppt",
  ".pptx", ".xls", ".xlsx", ".txt"
]);

function baseMimeType(mimeType: string) {
  return mimeType.split(";")[0].trim().toLowerCase();
}

function extensionFor(fileName: string, mimeType: string) {
  const mime = baseMimeType(mimeType);

  const extensions: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/mp4": ".m4a",
    "audio/mpeg": ".mp3",
    "audio/wav": ".wav",
    "application/pdf": ".pdf",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "text/plain": ".txt"
  };

  if (extensions[mime]) return extensions[mime];

  const ext = path.extname(fileName).toLowerCase();

  if (
    mime === "application/octet-stream" &&
    allowedDocumentExtensions.has(ext)
  ) {
    return ext;
  }

  return ".bin";
}

function isAllowedMime(
  mimeType: string,
  fileName: string,
  kind: string
) {
  const ext = path.extname(fileName).toLowerCase();
  const mime = baseMimeType(mimeType);

  if (mime === "image/svg+xml") return false;

  return (
    allowedDocumentMimes.has(mime) ||
    (
      kind === "document" &&
      mime === "application/octet-stream" &&
      allowedDocumentExtensions.has(ext)
    ) ||
    allowedMimePrefixes.some((prefix) =>
      mime.startsWith(prefix)
    )
  );
}

export async function uploadFile(req: Request, res: Response) {
  const uploaderId = req.user?.userId;

  if (!uploaderId) {
    return res.status(401).json({
      message: "Unauthorized"
    });
  }

  const data = uploadSchema.parse(req.body);

  if (!isAllowedMime(data.mimeType, data.fileName, data.kind)) {
    return res.status(400).json({
      message: "Unsupported file type"
    });
  }

  const match = data.dataUrl.match(/^data:([^,]+),(.+)$/);
  const dataUrlMime = match?.[1] || "";

  if (!match || !dataUrlMime.toLowerCase().includes(";base64")) {
    return res.status(400).json({
      message: "Invalid file data"
    });
  }

  if (baseMimeType(dataUrlMime) !== baseMimeType(data.mimeType)) {
    return res.status(400).json({
      message: "Invalid file data"
    });
  }

  const buffer = Buffer.from(match[2], "base64");

  if (!buffer.length) {
    return res.status(400).json({
      message: "Empty file"
    });
  }

  const maxBytes = 50 * 1024 * 1024;

  if (buffer.length > maxBytes) {
    return res.status(413).json({
      message: "File must be 50MB or smaller"
    });
  }

  const dateFolder = new Date().toISOString().slice(0, 10);

  const uploadDir = path.resolve(
    process.cwd(),
    "uploads",
    dateFolder
  );

  await fs.mkdir(uploadDir, { recursive: true });

  const storedName =
    `${Date.now()}-${crypto.randomUUID()}` +
    extensionFor(data.fileName, data.mimeType);

  const storedPath = path.join(uploadDir, storedName);

  await fs.writeFile(storedPath, buffer, { flag: "wx" });

  const urlPath = `/uploads/${dateFolder}/${storedName}`;

  const attachment = await prisma.attachment.create({
    data: {
      uploaderId,
      storedPath: `${dateFolder}/${storedName}`,
      fileName: data.fileName,
      mimeType: baseMimeType(data.mimeType),
      size: buffer.length,
      kind: data.kind,
      expiresAt: new Date(
        Date.now() + 24 * 60 * 60 * 1000
      )
    }
  }).catch(async (error) => {
    await fs.unlink(storedPath).catch(() => {});
    throw error;
  });

  return res.status(201).json({
    file: {
      id: attachment.id,
      url: `${req.protocol}://${req.get("host")}${urlPath}`,
      path: urlPath,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      size: attachment.size,
      kind: attachment.kind
    }
  });
}
