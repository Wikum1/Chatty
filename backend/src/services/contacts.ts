import { prisma } from "../prisma.js";
import { ensurePairCanInteract, lockUserPair } from "./chat-access.js";
import { ApiError } from "../utils/api-error.js";

export function contactPair(first: number, second: number) {
  return { lowerUserId: Math.min(first, second), higherUserId: Math.max(first, second) };
}

const missing = () => new ApiError(404, "CONTACT_NOT_FOUND", "Contact not found");

export async function listContacts(userId: number, before?: string) {
  const cursor = before ? /^([1-9]\d{0,9})-([1-9]\d{0,9})$/.exec(before) : null;
  if (before && (!cursor || Number(cursor[1]) > 2147483647 || Number(cursor[2]) > 2147483647)) throw new ApiError(400, "INVALID_INPUT", "Invalid contact cursor");
  const socialUser = { id: true, name: true, username: true, avatarUrl: true } as const;
  const rows = await prisma.contactLink.findMany({
    where: {
      state: { not: "DECLINED" },
      lower: { deletedAt: null }, higher: { deletedAt: null },
      AND: [
        { OR: [{ lowerUserId: userId }, { higherUserId: userId }] },
        ...(cursor ? [{ OR: [{ lowerUserId: { gt: Number(cursor[1]) } }, { lowerUserId: Number(cursor[1]), higherUserId: { gt: Number(cursor[2]) } }] }] : [])
      ]
    },
    orderBy: [{ lowerUserId: "asc" }, { higherUserId: "asc" }], take: 51,
    select: { lowerUserId: true, higherUserId: true, requestedByLower: true, state: true, closeForLower: true, closeForHigher: true,
      lower: { select: socialUser }, higher: { select: socialUser } }
  });
  const last = rows[49];
  return {
    entries: rows.slice(0, 50).map(({ lowerUserId, lower, higher, requestedByLower, state, closeForLower, closeForHigher }) => ({
      user: lowerUserId === userId ? higher : lower, state,
      close: lowerUserId === userId ? closeForLower : closeForHigher,
      outgoing: requestedByLower === (lowerUserId === userId)
    })),
    before: rows.length > 50 ? `${last.lowerUserId}-${last.higherUserId}` : null
  };
}

export async function setCloseFriend(userId: number, otherId: number, close: boolean) {
  if (userId === otherId) throw missing();
  const pair = contactPair(userId, otherId);
  return prisma.$transaction(async (tx) => {
    await ensurePairCanInteract(tx, userId, otherId);
    const changed = await tx.contactLink.updateMany({ where: { ...pair, state: "ACCEPTED" },
      data: userId === pair.lowerUserId ? { closeForLower: close } : { closeForHigher: close } });
    if (!changed.count) throw missing();
  });
}

export async function changeContact(userId: number, otherId: number, action: "request" | "accept" | "decline" | "remove") {
  if (userId === otherId) throw new ApiError(400, "INVALID_INPUT", "Choose another account");
  const pair = contactPair(userId, otherId);
  const key = { lowerUserId_higherUserId: pair };
  const actorLower = userId === pair.lowerUserId;
  return prisma.$transaction(async (tx) => {
    if (action === "remove") await lockUserPair(tx, userId, otherId);
    else await ensurePairCanInteract(tx, userId, otherId);
    const existing = await tx.contactLink.findUnique({ where: key });
    if (action === "request") {
      if (existing?.state === "ACCEPTED") return "ACCEPTED";
      if (existing?.state === "PENDING") return "PENDING";
      if (existing?.state === "DECLINED" && existing.updatedAt.getTime() > Date.now() - 86400000) {
        throw new ApiError(409, "CONTACT_REQUEST_UNAVAILABLE", "A new request cannot be sent yet.");
      }
      const target = await tx.user.findUnique({ where: { id: otherId }, select: { discoverable: true, chatMembers: {
        where: { chat: { members: { some: { userId } } } }, take: 1, select: { chatId: true }
      } } });
      if (!target || (!target.discoverable && !target.chatMembers.length)) throw missing();
      await tx.contactLink.upsert({ where: key, create: { ...pair, requestedByLower: actorLower },
        update: { requestedByLower: actorLower, state: "PENDING" } });
      return "PENDING";
    }
    if (action === "remove") {
      if (existing && (existing.state === "ACCEPTED" || existing.state === "PENDING" && existing.requestedByLower === actorLower)) {
        await tx.contactLink.delete({ where: key });
      }
      return null;
    }
    if (!existing || existing.state !== "PENDING" || existing.requestedByLower === actorLower) throw missing();
    const state = action === "accept" ? "ACCEPTED" : "DECLINED";
    await tx.contactLink.update({ where: key, data: { state } });
    return state;
  }, { isolationLevel: "ReadCommitted" });
}
