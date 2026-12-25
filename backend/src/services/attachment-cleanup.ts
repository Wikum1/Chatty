import { unlink } from "node:fs/promises";
import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { isMissingFile, resolveStoredFile } from "./attachment-storage.js";
import { recoverAttachmentFiles } from "./attachment-recovery.js";

export async function cleanupAttachments({ dryRun = true, now = new Date() } = {}) {
  const eligible: Prisma.AttachmentWhereInput = {
    coverFor: null,
    sticker: null,
    sharedBy: { none: { deletedForEveryone: false } },
    AND: [
      { OR: [{ story: null }, { story: { expiresAt: { lte: now } } }] },
      { OR: [{ scheduled: null }, { scheduled: { state: { in: ["SENT", "CANCELLED"] } } }] }
    ],
    OR: [
      { messageId: null, expiresAt: { lte: now } },
      { message: { is: { deletedForEveryone: true } } }
    ]
  };
  const result = { dryRun, eligible: 0, removed: 0, preserved: 0, retryable: 0 };
  let after: string | undefined;

  while (true) {
    const batch = await prisma.attachment.findMany({
      where: { ...eligible, ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: "asc" },
      take: 100,
      select: { id: true }
    });
    if (!batch.length) break;

    for (const { id } of batch) {
      try {
        const outcome = await prisma.$transaction(async (tx) => {
          if (!dryRun) {
            // Serialize cleanup with transactional attachment linking.
            await tx.$queryRaw`SELECT id FROM Attachment WHERE id = ${id} FOR UPDATE`;
          }
          const attachment = await tx.attachment.findFirst({
            where: { id, ...eligible },
            select: { storedPath: true }
          });
          if (!attachment) return;
          const legacyReference = await tx.message.findFirst({
            where: { attachmentUrl: { contains: `/uploads/${attachment.storedPath}` } },
            select: { id: true }
          });
          if (legacyReference) return "preserved";

          const file = await resolveStoredFile(attachment.storedPath);
          if (file === null) return "preserved";
          if (dryRun) return "eligible";
          if (file) {
            await unlink(file.filename).catch((error: unknown) => {
              if (!isMissingFile(error)) throw error;
            });
          }
          // If this transaction fails after unlink, a rerun recognises the missing file.
          await tx.attachment.delete({ where: { id } });
          return "removed";
        });
        if (outcome) result[outcome]++;
      } catch {
        result.retryable++;
      }
    }
    after = batch[batch.length - 1].id;
  }
  const recovery = await recoverAttachmentFiles({ dryRun, now });
  return { ...result, retryable: result.retryable + recovery.retryable, recovery };
}
