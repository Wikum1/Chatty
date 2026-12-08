import { randomUUID } from "node:crypto";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@prisma/client";

const storedName = "\\d{13}-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\\.[a-z0-9]{1,12}";
const dateFolder = "\\d{4}-\\d{2}-\\d{2}";
const storedPathPattern = new RegExp(`^(?:validated/)?${dateFolder}/${storedName}$`);
const legacyUrlPattern = new RegExp(`^/uploads/(${dateFolder}/${storedName})$`);

const uploadRoot = path.resolve(process.env.CHATTY_UPLOAD_DIR || "uploads");

export const maxAttachmentBytes = 50 * 1024 * 1024;
export const storedAttachmentFields = { id: true, storedPath: true, fileName: true, mimeType: true, size: true } as const;

export function availableUpload(id: string, uploaderId: number): Prisma.AttachmentWhereInput {
  return { id, uploaderId, messageId: null, coverFor: null, story: null, scheduled: null, sticker: null, expiresAt: { gt: new Date() } };
}

export function legacyStoredPath(value: string) {
  if (value.startsWith("/")) return legacyUrlPattern.exec(value)?.[1];

  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return undefined;
    }
    // The path is only a lookup key. Ownership is established by the database.
    return legacyUrlPattern.exec(url.pathname)?.[1];
  } catch {
    return undefined;
  }
}

export async function findLegacyAttachment(tx: Prisma.TransactionClient, value: string, senderId: number, messageId: number) {
  const storedPath = legacyStoredPath(value);
  if (!storedPath) return null;
  const attachment = await tx.attachment.findFirst({
    where: { storedPath, uploaderId: senderId, messageId: null }, select: storedAttachmentFields
  });
  if (!attachment) return null;
  const anotherReference = await tx.message.findFirst({
    where: { id: { not: messageId }, attachmentUrl: { contains: `/uploads/${storedPath}` } }, select: { id: true }
  });
  return anotherReference ? null : attachment;
}

export function isMissingFile(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export async function resolveStoredFile(storedPath: string) {
  if (!storedPathPattern.test(storedPath)) return null;
  try {
    const root = await realpath(uploadRoot);
    const filename = path.join(root, storedPath);
    if (await realpath(filename) !== filename) return null;
    const info = await stat(filename);
    return info.isFile() ? { filename, size: info.size } : null;
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export async function storeValidatedFile(buffer: Buffer, extension: string) {
  const date = new Date();
  const directory = `validated/${date.toISOString().slice(0, 10)}`;
  const storedPath = `${directory}/${date.getTime()}-${randomUUID()}${extension}`;
  await mkdir(uploadRoot, { recursive: true });
  const root = await realpath(uploadRoot);
  const validated = path.join(root, "validated");
  await mkdir(validated, { recursive: true });
  if (await realpath(validated) !== validated) throw new Error("Invalid attachment storage directory");
  const folder = path.join(root, directory);
  await mkdir(folder, { recursive: true });
  if (await realpath(folder) !== folder) throw new Error("Invalid attachment storage directory");

  const filename = path.join(root, storedPath);
  await writeFile(filename, buffer, { flag: "wx", mode: 0o600 });
  return { storedPath, filename };
}
