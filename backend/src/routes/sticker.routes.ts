import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { prisma } from "../prisma.js";
import { availableUpload } from "../services/attachment-storage.js";
import { lockActiveUsers } from "../services/chat-access.js";
import { removeStickerPacks } from "../services/stickers.js";
import { emitToUser } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import { rateLimit } from "../utils/rate-limit.js";
import { pathId } from "../utils/request-input.js";

const packName = z.strictObject({ name: z.string().trim().min(1).max(36) });
const newSticker = z.strictObject({ attachmentId: z.uuid(), label: z.string().trim().min(1).max(80) });
const missing = () => new ApiError(404, "STICKER_NOT_FOUND", "Sticker or pack not found");
const packIds = { id: true, name: true } as const;
const stickerFields = { id: true, attachmentId: true, label: true } as const;
const assetResult = (sticker: { id: number; attachmentId: string; label: string }) => ({
  ...sticker, url: "/api/media/stickers/" + sticker.id
});

export const stickerRouter = Router();
stickerRouter.use(requireAuth, rateLimit(90, 60000, (req) => String(req.user!.userId)));

async function updateLibrary<T>(userId: number, action: (tx: Prisma.TransactionClient) => Promise<T>) {
  try {
    const updated = await prisma.$transaction(async (tx) => {
      await lockActiveUsers(tx, [userId]);
      return action(tx);
    }, { isolationLevel: "ReadCommitted" });
    emitToUser(userId, "stickers:changed", {});
    return updated;
  } catch (cause) {
    if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === "P2002") {
      throw new ApiError(409, "PACK_NAME_USED", "You already have a sticker pack with this name.");
    }
    throw cause;
  }
}

stickerRouter.get("/", async (req, res) => {
  const packs = await prisma.stickerPack.findMany({ where: { userId: req.user!.userId }, orderBy: { id: "asc" },
    select: { ...packIds, stickers: { select: stickerFields, orderBy: { id: "asc" } } } });
  res.json({ packs: packs.map(({ stickers, ...pack }) => ({ ...pack, stickers: stickers.map(assetResult) })) });
});

stickerRouter.post("/", async (req, res) => {
  const userId = req.user!.userId;
  const { name } = packName.parse(req.body);
  const pack = await updateLibrary(userId, async (tx) => {
    if (await tx.stickerPack.count({ where: { userId } }) >= 12) {
      throw new ApiError(409, "PACK_LIMIT", "You can have up to 12 sticker packs.");
    }
    return tx.stickerPack.create({ data: { name, userId }, select: packIds });
  });
  res.status(201).json({ pack });
});

stickerRouter.patch("/:id", async (req, res) => {
  const userId = req.user!.userId;
  const id = pathId.parse(req.params.id);
  const { name } = packName.parse(req.body);
  await updateLibrary(userId, async (tx) => {
    if (!(await tx.stickerPack.updateMany({ where: { id, userId }, data: { name } })).count) throw missing();
  });
  res.status(204).end();
});

stickerRouter.delete("/:id", async (req, res) => {
  const userId = req.user!.userId;
  const id = pathId.parse(req.params.id);
  await updateLibrary(userId, async (tx) => {
    if (!await removeStickerPacks(tx, userId, id)) throw missing();
  });
  res.status(204).end();
});

stickerRouter.post("/:id", async (req, res) => {
  const userId = req.user!.userId;
  const packId = pathId.parse(req.params.id);
  const { attachmentId, label } = newSticker.parse(req.body);
  const sticker = await updateLibrary(userId, async (tx) => {
    if (!await tx.stickerPack.count({ where: { id: packId, userId } })) throw missing();
    if (await tx.stickerAsset.count({ where: { packId } }) >= 24) {
      throw new ApiError(409, "STICKER_LIMIT", "You can add up to 24 stickers to each pack.");
    }
    const linked = await tx.attachment.updateMany({ where: {
      ...availableUpload(attachmentId, userId), storedPath: { startsWith: "validated/" },
      mimeType: { in: ["image/png", "image/jpeg", "image/webp", "image/gif"] }, size: { lte: 2 * 1024 * 1024 }
    }, data: { expiresAt: null } });
    if (!linked.count) throw new ApiError(409, "INVALID_ATTACHMENT", "Choose an available GIF, JPEG, PNG or WebP up to 2 MiB.");
    return tx.stickerAsset.create({ data: { packId, attachmentId, label }, select: stickerFields });
  });
  res.status(201).json({ sticker: assetResult(sticker) });
});

stickerRouter.delete("/:id/assets/:assetId", async (req, res) => {
  const userId = req.user!.userId;
  const packId = pathId.parse(req.params.id);
  const id = pathId.parse(req.params.assetId);
  await updateLibrary(userId, async (tx) => {
    const sticker = await tx.stickerAsset.findFirst({ where: { id, packId, pack: { userId } }, select: { attachmentId: true } });
    if (!sticker) throw missing();
    await tx.stickerAsset.delete({ where: { id } });
    await tx.attachment.update({ where: { id: sticker.attachmentId }, data: { expiresAt: new Date() } });
  });
  res.status(204).end();
});
