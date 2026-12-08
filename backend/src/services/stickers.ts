import type { Prisma } from "@prisma/client";

export async function removeStickerPacks(tx: Prisma.TransactionClient, userId: number, packId?: number) {
  const assets = await tx.stickerAsset.findMany({ where: { pack: { userId, id: packId } }, select: { attachmentId: true } });
  const removed = await tx.stickerPack.deleteMany({ where: { userId, id: packId } });
  if (assets.length) await tx.attachment.updateMany({
    where: { id: { in: assets.map(({ attachmentId }) => attachmentId) } }, data: { expiresAt: new Date() }
  });
  return removed.count;
}
