import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import type { Request, Response } from "express";
import { z } from "zod";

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
const allowedDocumentExtensions = new Set([".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".txt"]);

function baseMimeType(mimeType: string) {
  return mimeType.split(";")[0].trim().toLowerCase();
}

function extensionFor(fileName: string, mimeType: string) {
  const ext = path.extname(fileName).toLowerCase().replace(/[^a-z0-9.]/g, "");
  const mime = baseMimeType(mimeType);
  if (ext) return ext;

  if (mime === "image/jpeg") return ".jpg";
  if (mime === "image/png") return ".png";
  if (mime === "image/webp") return ".webp";
  if (mime === "video/mp4") return ".mp4";
  if (mime === "audio/webm") return ".webm";
  if (mime === "audio/ogg") return ".ogg";
  if (mime === "audio/mp4") return ".m4a";
  if (mime === "audio/mpeg") return ".mp3";
  if (mime === "application/pdf") return ".pdf";

  return ".bin";
}

function isAllowedMime(mimeType: string, fileName: string, kind: string) {
  const ext = path.extname(fileName).toLowerCase();
  const mime = baseMimeType(mimeType);

  return (
    allowedDocumentMimes.has(mime) ||
    (kind === "document" && mime === "application/octet-stream" && allowedDocumentExtensions.has(ext)) ||
    allowedMimePrefixes.some((prefix) => mime.startsWith(prefix))
  );
}

export async function uploadFile(req: Request, res: Response) {
  const data = uploadSchema.parse(req.body);

  if (!isAllowedMime(data.mimeType, data.fileName, data.kind)) {
    return res.status(400).json({ message: "Unsupported file type" });
  }

  const match = data.dataUrl.match(/^data:([^,]+),(.+)$/);
  const dataUrlMime = match?.[1] || "";

  if (!match || !dataUrlMime.toLowerCase().includes(";base64")) {
    return res.status(400).json({ message: "Invalid file data" });
  }

  if (baseMimeType(dataUrlMime) !== baseMimeType(data.mimeType)) {
    return res.status(400).json({ message: "Invalid file data" });
  }

  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length) {
    return res.status(400).json({ message: "Empty file" });
  }

  const maxBytes = 50 * 1024 * 1024;
  if (buffer.length > maxBytes) {
    return res.status(413).json({ message: "File must be 50MB or smaller" });
  }

  const dateFolder = new Date().toISOString().slice(0, 10);
  const uploadDir = path.resolve(process.cwd(), "uploads", dateFolder);
  await fs.mkdir(uploadDir, { recursive: true });

  const storedName = `${Date.now()}-${crypto.randomUUID()}${extensionFor(data.fileName, data.mimeType)}`;
  const storedPath = path.join(uploadDir, storedName);
  await fs.writeFile(storedPath, buffer);

  const urlPath = `/uploads/${dateFolder}/${storedName}`;
  return res.status(201).json({
    file: {
      url: `${req.protocol}://${req.get("host")}${urlPath}`,
      path: urlPath,
      fileName: data.fileName,
      mimeType: data.mimeType,
      size: buffer.length,
      kind: data.kind
    }
  });
}
