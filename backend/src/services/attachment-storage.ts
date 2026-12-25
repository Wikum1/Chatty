import { randomUUID } from "node:crypto";
import { mkdir, realpath, lstat, open, link, unlink, statfs } from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { ApiError } from "../utils/api-error.js";
import { logEvent } from "../utils/logger.js";

const storedName =
  "\\d{13}-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\\.[a-z0-9]{1,12}";
const dateFolder = "\\d{4}-\\d{2}-\\d{2}";
const storedPathPattern = new RegExp(
  `^(?:validated/)?${dateFolder}/${storedName}$`,
);
const legacyUrlPattern = new RegExp(`^/uploads/(${dateFolder}/${storedName})$`);
const validatedPathPattern = new RegExp(`^validated/${dateFolder}/${storedName}$`);

const uploadRoot = config.uploadDir;

export const maxAttachmentBytes = 50 * 1024 * 1024;
const activeFiles = new Set<string>();
let activeUploads = 0;
export const storedAttachmentFields = {
  id: true,
  storedPath: true,
  fileName: true,
  mimeType: true,
  size: true,
} as const;

export function availableUpload(
  id: string,
  uploaderId: number,
): Prisma.AttachmentWhereInput {
  return {
    id,
    uploaderId,
    messageId: null,
    coverFor: null,
    story: null,
    scheduled: null,
    sticker: null,
    expiresAt: { gt: new Date() },
  };
}

export function legacyStoredPath(value: string) {
  if (value.startsWith("/")) return legacyUrlPattern.exec(value)?.[1];

  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return undefined;
    }
    // The path is only a lookup key. Ownership is established by the database.
    return legacyUrlPattern.exec(url.pathname)?.[1];
  } catch {
    return undefined;
  }
}

export async function findLegacyAttachment(
  tx: Prisma.TransactionClient,
  value: string,
  senderId: number,
  messageId: number,
) {
  const storedPath = legacyStoredPath(value);
  if (!storedPath) return null;
  const attachment = await tx.attachment.findFirst({
    where: { storedPath, uploaderId: senderId, messageId: null },
    select: storedAttachmentFields,
  });
  if (!attachment) return null;
  const anotherReference = await tx.message.findFirst({
    where: {
      id: { not: messageId },
      attachmentUrl: { contains: `/uploads/${storedPath}` },
    },
    select: { id: true },
  });
  return anotherReference ? null : attachment;
}

export function isMissingFile(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export function isStorageCapacityError(error: unknown) {
  return ["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");
}

export async function storageRoot(create = false) {
  // Production requires the provisioned storage directory to remain present.
  if (create && !config.isProduction) await mkdir(uploadRoot, { recursive: true, mode: 0o700 });
  const root = await realpath(uploadRoot).catch((error: unknown) => {
    if (config.isProduction && isMissingFile(error)) throw new Error("Provisioned attachment storage is unavailable");
    throw error;
  });
  const info = await lstat(root);
  if (!info.isDirectory() || (config.isProduction && (path.relative(root, uploadRoot) !== "" ||
    (process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))))) {
    throw new Error("Invalid attachment storage directory");
  }
  return root;
}

export async function assertUploadCapacity(bytes: number, root?: string) {
  try {
    const filesystem = await statfs(root ?? await storageRoot(true), { bigint: true });
    const required = BigInt(config.uploadLimits.minFreeBytes) + BigInt(bytes);
    if (filesystem.bsize <= 0n || filesystem.bavail * filesystem.bsize < required) {
      throw new ApiError(507, "STORAGE_CAPACITY", "Attachment storage is low on available space");
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (isStorageCapacityError(error)) throw new ApiError(507, "STORAGE_CAPACITY", "Attachment storage is low on available space");
    throw new ApiError(503, "STORAGE_UNAVAILABLE", "Attachment storage is temporarily unavailable");
  }
}

export async function acquireUploadSlot() {
  if (activeUploads >= config.uploadLimits.concurrency) {
    throw new ApiError(429, "UPLOAD_BUSY", "Too many concurrent uploads. Try again shortly.");
  }
  activeUploads++;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      activeUploads--;
    }
  };
  try {
    // Reserve a full-size attachment for each admitted request before parsing.
    await assertUploadCapacity(activeUploads * maxAttachmentBytes);
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export function storageFileActive(storedPath: string) {
  return activeFiles.has(storedPath);
}

export function isValidatedStoredPath(storedPath: string) {
  return validatedPathPattern.test(storedPath);
}

export async function resolveStoredFile(storedPath: string) {
  if (!storedPathPattern.test(storedPath)) return null;
  try {
    const root = await storageRoot();
    const filename = path.join(root, storedPath);
    if (path.relative(await realpath(filename), filename) !== "") return null;
    const info = await lstat(filename);
    return info.isFile() ? { filename, size: info.size } : null;
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export function allocateStoredPath(extension: string) {
  if (!/^\.[a-z0-9]{1,12}$/.test(extension)) {
    throw new Error("Invalid attachment extension");
  }

  const date = new Date();
  return `validated/${date.toISOString().slice(0, 10)}/${date.getTime()}-${randomUUID()}${extension}`;
}

export async function storeValidatedFile(buffer: Buffer, extension: string, storedPath = allocateStoredPath(extension)) {
  if (!validatedPathPattern.test(storedPath) || path.extname(storedPath) !== extension) {
    throw new Error("Invalid attachment destination");
  }
  if (!buffer.length || buffer.length > maxAttachmentBytes) {
    throw new Error("Invalid attachment size");
  }

  if (activeFiles.has(storedPath)) throw new Error("Attachment destination is active");
  activeFiles.add(storedPath);
  try {
    const root = await storageRoot(true);
    await assertUploadCapacity(Math.max(buffer.length, activeUploads * maxAttachmentBytes), root);
    const validated = path.join(root, "validated");
    await mkdir(validated, { recursive: true, mode: 0o700 });
    if (path.relative(await realpath(validated), validated) !== "") throw new Error("Invalid attachment storage directory");
    const filename = path.join(root, storedPath);
    const folder = path.dirname(filename);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (path.relative(await realpath(folder), folder) !== "") throw new Error("Invalid attachment storage directory");
    // Associate the temporary name with its final path for recovery coordination.
    const temporary = path.join(folder, `.${path.basename(filename)}.part`);
    const handle = await open(temporary, "wx", 0o600);
    try {
      try {
        await handle.writeFile(buffer);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Publish the complete file without overwriting an existing file.
      await link(temporary, filename);
      return { storedPath, filename };
    } finally {
      await unlink(temporary).catch((error: unknown) => {
        if (!isMissingFile(error)) logEvent("warn", "storage_cleanup_retry");
      });
    }
  } catch (error) {
    if (isStorageCapacityError(error)) throw new ApiError(507, "STORAGE_CAPACITY", "Attachment storage is low on available space");
    throw error;
  } finally {
    activeFiles.delete(storedPath);
  }
}
