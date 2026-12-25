import { lstat, opendir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { prisma } from "../prisma.js";
import { isMissingFile, isValidatedStoredPath, storageFileActive, storageRoot } from "./attachment-storage.js";

const graceMs = 24 * 60 * 60 * 1000;
const oldTemporary = /^\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.part$/;

async function regularFile(filename: string) {
  try {
    const info = await lstat(filename, { bigint: true });
    if (!info.isFile() || path.relative(await realpath(filename), filename) !== "") return null;
    return info;
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

async function safeDirectory(directory: string) {
  try {
    return (await lstat(directory)).isDirectory() && path.relative(await realpath(directory), directory) === "";
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

export async function recoverAttachmentFiles({ dryRun = true, now = new Date() } = {}) {
  const result = { temporaryEligible: 0, temporaryRemoved: 0, orphanEligible: 0, orphanRemoved: 0, preserved: 0, retryable: 0 };
  const cutoff = BigInt(now.getTime() - graceMs);
  let root: string;
  try { root = await storageRoot(); }
  catch (error) {
    if (!isMissingFile(error)) result.retryable++;
    return result;
  }
  const validated = path.join(root, "validated");

  async function recover(folder: string, date: string, name: string) {
    const temporary = name.startsWith(".") && name.endsWith(".part");
    const basename = temporary ? name.slice(1, -5) : name;
    const candidate = `validated/${date}/${basename}`;
    const storedPath = isValidatedStoredPath(candidate) ? candidate : undefined;
    // Recover only the application's recognized file names. Legacy files outside
    // the validated tree and unrelated files require manual provenance review.
    if (!storedPath && !(temporary && oldTemporary.test(name))) return;
    const filename = path.join(folder, name);
    const info = await regularFile(filename);
    if (!info || info.mtimeMs > cutoff ||
      (storedPath && (BigInt(basename.slice(0, 13)) > cutoff || storageFileActive(storedPath)))) {
      result.preserved++;
      return;
    }

    async function remove() {
      const latest = await regularFile(filename);
      if (!latest || latest.ino !== info!.ino || latest.dev !== info!.dev ||
        latest.size !== info!.size || latest.mtimeNs !== info!.mtimeNs ||
        (storedPath && storageFileActive(storedPath))) {
        result.preserved++;
        return;
      }
      if (temporary) result.temporaryEligible++;
      else result.orphanEligible++;
      if (!dryRun) {
        await unlink(filename);
        if (temporary) result.temporaryRemoved++;
        else result.orphanRemoved++;
      }
    }

    if (!storedPath) {
      // Older writers used UUID-only temporary names. New writers always use
      // associated names; the full grace period applies to old temporary files.
      await remove();
      return;
    }

    // The writer reserves this unique path before creating a temporary or final
    // file. A locking read waits for a concurrent registration to commit/rollback.
    await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM Attachment WHERE storedPath = ${storedPath} FOR UPDATE`;
      const legacy = await tx.message.findFirst({
        where: { attachmentUrl: { contains: storedPath } }, select: { id: true }
      });
      if (rows.length || legacy) {
        // Only remove a temporary hard link if the referenced final file is
        // demonstrably the same inode. A missing final file needs investigation.
        const final = temporary ? await regularFile(path.join(root, storedPath)) : null;
        if (!final || info.ino === 0n || final.ino !== info.ino || final.dev !== info.dev) {
          result.preserved++;
          return;
        }
      }
      await remove();
    }, { isolationLevel: "ReadCommitted", timeout: 5000 });
  }

  try {
    if (!await safeDirectory(validated)) return result;
    for await (const date of await opendir(validated)) {
      if (!date.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(date.name)) continue;
      const folder = path.join(validated, date.name);
      if (!await safeDirectory(folder)) continue;
      for await (const entry of await opendir(folder)) {
        if (!entry.isFile()) continue;
        try { await recover(folder, date.name, entry.name); }
        catch { result.retryable++; }
      }
    }
  } catch {
    result.retryable++;
  }
  return result;
}
