import { randomUUID } from "node:crypto";
import { once } from "node:events";
import bcrypt from "bcryptjs";
import type { Response } from "express";
import { prisma } from "../prisma.js";
import { ApiError } from "../utils/api-error.js";
import { assertSessionActive, type JwtPayload } from "../utils/jwt.js";
import { invalidateAccountSessions, requireCurrentAccount, verifySecondFactor } from "./account-mfa.js";
import { removeGroupMembership } from "./chat.service.js";
import { removeCommunityMembership } from "./community.js";
import { removeStickerPacks } from "./stickers.js";
import { revisionCutoff, visibleMessages } from "./message.service.js";
import { Prisma } from "@prisma/client";

export type Credentials = { password: string; code?: string };
const wrongPassword = () => new ApiError(401, "INVALID_CREDENTIALS", "The current password is incorrect.");

async function verifyPassword(session: JwtPayload, password: string) {
  const user = await prisma.user.findUnique({ where: { id: session.userId, deletedAt: null }, select: { password: true } });
  if (!user || !await bcrypt.compare(password, user.password)) throw wrongPassword();
  return user.password;
}

export async function deleteAccount(session: JwtPayload, credentials: Credentials) {
  const userId = session.userId;
  const password = await verifyPassword(session, credentials.password);
  const scope = { OR: [{ createdById: userId }, { members: { some: { userId } } }] };
  const chats = await prisma.chat.findMany({ where: scope, select: { id: true } });
  const ids = chats.map(({ id }) => id);
  const communityIds = (await prisma.communityMember.findMany({ where: { userId }, select: { communityId: true } })).map(({ communityId }) => communityId);
  const action = async (tx: Prisma.TransactionClient) => {
    const account = await requireCurrentAccount(tx, session);
    if (account.password !== password) throw wrongPassword();
    const current = await tx.chat.findMany({ where: scope, select: { id: true } });
    const communities = await tx.communityMember.findMany({ where: { userId }, select: { communityId: true } });
    if (current.some(({ id }) => !ids.includes(id)) || communities.some(({ communityId }) => !communityIds.includes(communityId))) {
      throw new ApiError(409, "RETRY_REQUEST", "Your group membership changed. Try again.");
    }
    await verifySecondFactor(tx, userId, account, credentials.code);
    const at = new Date();
    const memberships = await tx.chatMember.findMany({ where: { userId, chat: { type: "GROUP" } }, select: { chatId: true } });
    for (const { chatId } of memberships) await removeGroupMembership(tx, chatId, userId);
    for (const { communityId } of communities) await removeCommunityMembership(tx, communityId, userId);
    await tx.communityMember.deleteMany({ where: { invitedById: userId, joinedAt: null, bannedAt: null } });
    await tx.chat.updateMany({ where: { createdById: userId }, data: { createdById: null } });
    await tx.story.deleteMany({ where: { userId } });
    await tx.storyView.deleteMany({ where: { viewerId: userId } });
    await tx.messageStar.deleteMany({ where: { userId } });
    await tx.chatFolder.deleteMany({ where: { userId } });
    await tx.messageRevision.deleteMany({ where: { senderId: userId } });
    await tx.messageMention.deleteMany({ where: { userId } });
    const scheduled = await tx.scheduledMessage.findMany({
      where: { senderId: userId, attachmentId: { not: null }, state: { in: ["PENDING", "FAILED"] } }, select: { attachmentId: true }
    });
    await tx.scheduledMessage.deleteMany({ where: { senderId: userId } });
    if (scheduled.length) await tx.attachment.updateMany({
      where: { id: { in: scheduled.flatMap(({ attachmentId }) => attachmentId ? [attachmentId] : []) } }, data: { expiresAt: at }
    });
    await removeStickerPacks(tx, userId);
    await tx.loginEvent.deleteMany({ where: { userId } });
    await tx.accountToken.deleteMany({ where: { userId } });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.block.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
    await tx.contactLink.deleteMany({ where: { OR: [{ lowerUserId: userId }, { higherUserId: userId }] } });
    await tx.chatMember.updateMany({ where: { userId }, data: {
      unreadCount: 0, wallpaperUrl: null, bubbleTheme: null, isPinned: false, isArchived: false, isMuted: false
    } });
    const oldCover = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { coverAttachmentId: true } });
    await tx.user.update({ where: { id: userId }, data: {
      name: "Deleted account", username: null, email: `${randomUUID()}@deleted.invalid`, password: "!", about: "", avatarUrl: null,
      coverAttachmentId: null,
      isOnline: false, lastSeen: null, showOnline: false, showLastSeen: false, discoverable: false, saveEditHistory: false,
      browserNotifications: false, notificationSounds: false, securityAlerts: false, emailVerifiedAt: null,
      mfaSecret: null, mfaPendingSecret: null, mfaPendingUntil: null, mfaLastStep: 0, deletedAt: at
    } });
    if (oldCover.coverAttachmentId) await tx.attachment.updateMany({ where: { id: oldCover.coverAttachmentId }, data: { expiresAt: at } });
    return { sessions: await invalidateAccountSessions(tx, userId), chatIds: current.map(({ id }) => id) };
  };
  return prisma.$transaction(async (tx) => {
    if (communityIds.length) await tx.$queryRaw`SELECT id FROM Community WHERE id IN (${Prisma.join(communityIds)}) ORDER BY id FOR UPDATE`;
    if (ids.length) await tx.$queryRaw`SELECT id FROM Chat WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    return action(tx);
  }, { isolationLevel: "ReadCommitted" });
}

export async function exportAccount(session: JwtPayload, credentials: Credentials, res: Response) {
  const userId = session.userId;
  const password = await verifyPassword(session, credentials.password);
  const profile = await prisma.$transaction(async (tx) => {
    const account = await requireCurrentAccount(tx, session);
    if (account.password !== password) throw wrongPassword();
    await verifySecondFactor(tx, userId, account, credentials.code);
    return tx.user.findUniqueOrThrow({ where: { id: userId }, select: {
      id: true, name: true, username: true, email: true, emailVerifiedAt: true, about: true, avatarUrl: true, createdAt: true,
      discoverable: true, showOnline: true, showLastSeen: true, browserNotifications: true, notificationSounds: true,
      securityAlerts: true, saveEditHistory: true
    } });
  });
  const at = new Date();
  const signal = AbortSignal.timeout(60_000);
  async function send(chunk: string) {
    if (res.destroyed) throw new Error("Export disconnected");
    signal.throwIfAborted();
    if (!res.write(chunk)) await once(res, "drain", { signal });
  }
  async function list<Row extends { id: string | number }>(name: string, load: (after?: Row["id"]) => Promise<Row[]>) {
    await send(`,${JSON.stringify(name)}:[`);
    let after: Row["id"] | undefined;
    let first = true;
    while (true) {
      await assertSessionActive(session);
      const page = await load(after);
      if (!page.length) break;
      const json = JSON.stringify(page);
      await send((first ? "" : ",") + json.slice(1, -1));
      first = false;
      after = page.at(-1)!.id;
      if (page.length < 100) break;
    }
    await send("]");
  }
  const ownChats = { members: { some: { userId } } };
  try {
    res.attachment("chatty-account-data.json").type("json");
    await send(`{"exportedAt":${JSON.stringify(at)},"profile":${JSON.stringify(profile)}`);
    await list<{ id: number }>("sentMessages", (after) => prisma.message.findMany({
      where: { ...visibleMessages(), senderId: userId, chat: ownChats, id: { gt: after }, createdAt: { lte: at } },
      orderBy: { id: "asc" }, take: 100,
      select: { id: true, chatId: true, content: true, type: true, createdAt: true, editedAt: true, expiresAt: true,
        attachment: { select: { fileName: true, mimeType: true, size: true } } }
    }));
    await list<{ id: string }>("scheduledMessages", (after) => prisma.scheduledMessage.findMany({
      where: { id: { gt: after }, senderId: userId, chat: ownChats, createdAt: { lte: at } }, orderBy: { id: "asc" }, take: 100,
      select: { id: true, chatId: true, content: true, sendAt: true, state: true, createdAt: true }
    }));
    await list<{ id: number }>("editHistory", (after) => prisma.messageRevision.findMany({
      where: { id: { gt: after }, senderId: userId, sender: { saveEditHistory: true },
        message: { ...visibleMessages(), chat: ownChats }, replacedAt: { gte: revisionCutoff(at), lte: at } },
      orderBy: { id: "asc" }, take: 100, select: { id: true, messageId: true, content: true, replacedAt: true }
    }));
    await list<{ id: number }>("stories", (after) => prisma.story.findMany({
      where: { userId, id: { gt: after }, expiresAt: { gt: new Date() }, createdAt: { lte: at } }, orderBy: { id: "asc" }, take: 100,
      select: { id: true, content: true, private: true, isStatus: true, createdAt: true, expiresAt: true }
    }));
    await list<{ id: string }>("callHistory", (after) => prisma.callRecord.findMany({
      where: { id: { gt: after }, OR: [{ callerId: userId }, { calleeId: userId }], chat: ownChats, endedAt: { lte: at } }, orderBy: { id: "asc" }, take: 100,
      select: { id: true, chatId: true, mode: true, outcome: true, startedAt: true, endedAt: true }
    }));
    await list<{ id: number }>("signInActivity", (after) => prisma.loginEvent.findMany({
      where: { userId, id: { gt: after }, createdAt: { lte: at, gte: new Date(at.getTime() - 90 * 86400000) } }, orderBy: { id: "asc" }, take: 100,
      select: { id: true, userAgent: true, newBrowser: true, createdAt: true }
    }));
    await assertSessionActive(session);
    const [memberships, blocked, starred, folders] = await Promise.all([
      prisma.chatMember.findMany({ where: { userId }, select: { chatId: true, role: true, isMuted: true, isPinned: true, isArchived: true, joinedAt: true } }),
      prisma.block.findMany({ where: { blockerId: userId }, select: { blockedId: true, createdAt: true } }),
      prisma.messageStar.findMany({ where: { userId, message: { ...visibleMessages(), chat: ownChats } }, select: { messageId: true } }),
      prisma.chatFolder.findMany({ where: { userId }, select: { name: true, entries: { select: { chatId: true } } } })
    ]);
    await send(`,"memberships":${JSON.stringify(memberships)},"blocked":${JSON.stringify(blocked)},"starred":${JSON.stringify(starred)},"folders":${JSON.stringify(folders)}}`);
    res.end();
  } catch (error) {
    if (res.headersSent) res.destroy();
    else throw error;
  }
}
