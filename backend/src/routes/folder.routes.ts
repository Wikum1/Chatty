import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { prisma } from "../prisma.js";
import { ensureChatMember, lockActiveUsers, withChatLock } from "../services/chat-access.js";
import { emitToUser } from "../socket/realtime.js";
import { ApiError } from "../utils/api-error.js";
import { rateLimit } from "../utils/rate-limit.js";
import { pathId } from "../utils/request-input.js";

const settings = z.strictObject({ name: z.string().trim().min(1).max(36) });
const entry = z.strictObject({ included: z.boolean() });
const missingFolder = () => new ApiError(404, "FOLDER_NOT_FOUND", "Folder not found");
const maxFolders = 24;
const maxEntries = 500;

export const folderRouter = Router();
folderRouter.use(requireAuth, rateLimit(90, 60_000, (req) => String(req.user!.userId)));

folderRouter.get("/", async (req, res) => {
  const folders = await prisma.chatFolder.findMany({ where: { userId: req.user!.userId }, orderBy: { id: "asc" },
    select: { id: true, name: true, entries: { select: { chatId: true }, orderBy: { chatId: "asc" } } } });
  res.json({ folders: folders.map(({ entries, ...folder }) => ({ ...folder, chatIds: entries.map(({ chatId }) => chatId) })) });
});

async function withOwner<T>(userId: number, action: (tx: Prisma.TransactionClient) => Promise<T>) {
  try {
    return await prisma.$transaction(async (tx) => {
      await lockActiveUsers(tx, [userId]);
      return action(tx);
    }, { isolationLevel: "ReadCommitted" });
  } catch (cause) {
    if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === "P2002") {
      throw new ApiError(409, "FOLDER_NAME_USED", "You already have a folder with this name.");
    }
    throw cause;
  }
}

folderRouter.post("/", async (req, res) => {
  const userId = req.user!.userId;
  const { name } = settings.parse(req.body);
  const folder = await withOwner(userId, async (tx) => {
    if (await tx.chatFolder.count({ where: { userId } }) >= maxFolders) {
      throw new ApiError(409, "FOLDER_LIMIT", "You can have up to 24 folders.");
    }
    return tx.chatFolder.create({ data: { name, userId }, select: { id: true, name: true } });
  });
  emitToUser(userId, "folders:changed", {});
  res.status(201).json({ folder: { ...folder, chatIds: [] } });
});

folderRouter.patch("/:id", async (req, res) => {
  const userId = req.user!.userId;
  const id = pathId.parse(req.params.id);
  const { name } = settings.parse(req.body);
  await withOwner(userId, async (tx) => {
    const changed = await tx.chatFolder.updateMany({ where: { id, userId }, data: { name } });
    if (!changed.count) throw missingFolder();
  });
  emitToUser(userId, "folders:changed", {});
  res.status(204).end();
});

folderRouter.delete("/:id", async (req, res) => {
  const userId = req.user!.userId;
  const id = pathId.parse(req.params.id);
  await withOwner(userId, async (tx) => {
    const removed = await tx.chatFolder.deleteMany({ where: { id, userId } });
    if (!removed.count) throw missingFolder();
  });
  emitToUser(userId, "folders:changed", {});
  res.status(204).end();
});

folderRouter.put("/:id/chats/:chatId", async (req, res) => {
  const userId = req.user!.userId;
  const folderId = pathId.parse(req.params.id);
  const chatId = pathId.parse(req.params.chatId);
  const { included } = entry.parse(req.body);
  await withChatLock(chatId, async (tx) => {
    await lockActiveUsers(tx, [userId]);
    if (!await tx.chatFolder.findUnique({ where: { id_userId: { id: folderId, userId } }, select: { id: true } })) throw missingFolder();
    await ensureChatMember(chatId, userId, tx);
    if (!included) {
      await tx.chatFolderEntry.deleteMany({ where: { folderId, chatId, userId } });
      return;
    }
    const key = { folderId_chatId: { folderId, chatId } };
    if (await tx.chatFolderEntry.findUnique({ where: key, select: { chatId: true } })) return;
    if (await tx.chatFolderEntry.count({ where: { folderId, userId } }) >= maxEntries) {
      throw new ApiError(409, "FOLDER_FULL", "This folder already has 500 chats.");
    }
    await tx.chatFolderEntry.create({ data: { folderId, chatId, userId } });
  });
  emitToUser(userId, "folders:changed", {});
  res.status(204).end();
});
