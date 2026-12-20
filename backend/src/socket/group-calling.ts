import type { Prisma } from "@prisma/client";
import type { Server, Socket } from "socket.io";
import { ensureChatMember, lockActiveUsers, withChatLock } from "../services/chat-access.js";
import { enqueueCallPush, type CallInvite } from "../services/web-push.js";
import { ApiError } from "../utils/api-error.js";
import { requestBudget } from "../utils/rate-limit.js";
import type { JwtPayload } from "../utils/jwt.js";
import { assertSessionActive } from "../utils/jwt.js";
import type { GroupSignal } from "./group-call-input.js";
import { userRoom } from "./realtime.js";

type Identity = { id: string; device: string };
type Mode = "voice" | "video";
type Endpoint = {
  userId: number; session: JwtPayload; device: string; socketId: string | null; generation: number;
  timer?: ReturnType<typeof setTimeout>;
};
type Meeting = {
  id: string; chatId: number; mode: Mode; startedAt: number; openedBy: number;
  joined: Map<number, Endpoint>; invited: Set<number>; noticeTimer: ReturnType<typeof setTimeout>;
};
const missing = () => new ApiError(404, "GROUP_CALL_NOT_FOUND", "This group call is unavailable.");
const busy = () => new ApiError(409, "CALL_BUSY", "You are already on a call.");
const capacity = 4;
const account = (socket: Socket): JwtPayload => socket.data.user;

export function createGroupCalls(io: Server, directBusy: (id: number) => boolean, timeout = 25000) {
  const rooms = new Map<string, Meeting>();
  const roomByChat = new Map<number, Meeting>();
  const active = new Map<number, Meeting>();
  const starts = requestBudget(8, 60000);
  let closing = false;

  function snapshot(room: Meeting, endpoint: Endpoint) {
    return {
      id: room.id, chatId: room.chatId, mode: room.mode, startedAt: room.startedAt, openedBy: room.openedBy,
      generation: endpoint.generation, participants: [...room.joined.values()].map(({ userId, socketId, generation }) =>
        ({ userId, available: !!socketId, generation }))
    };
  }

  function distribute(room: Meeting) {
    for (const endpoint of room.joined.values()) {
      if (endpoint.socketId) io.to(endpoint.socketId).emit("group-call:state", snapshot(room, endpoint));
    }
  }

  function dismiss(room: Meeting, userId: number) {
    if (room.invited.delete(userId)) io.to(userRoom(userId)).emit("group-call:dismiss", { id: room.id });
  }

  function remove(room: Meeting, userId: number, reason = "ended") {
    const endpoint = room.joined.get(userId);
    dismiss(room, userId);
    if (!endpoint) return;
    clearTimeout(endpoint.timer);
    room.joined.delete(userId);
    if (active.get(userId) === room) active.delete(userId);
    if (endpoint.socketId) io.to(endpoint.socketId).emit("group-call:finished", { id: room.id, reason });
    if (room.joined.size) {
      distribute(room);
      return;
    }
    clearTimeout(room.noticeTimer);
    rooms.delete(room.id);
    roomByChat.delete(room.chatId);
    for (const userId of room.invited) dismiss(room, userId);
  }

  async function access(tx: Prisma.TransactionClient, chatId: number, userId: number) {
    await ensureChatMember(chatId, userId, tx);
    const chat = await tx.chat.findFirst({ where: { id: chatId, type: "GROUP", communityId: null }, select: { id: true } });
    if (!chat) throw missing();
  }

  async function validateParticipants(tx: Prisma.TransactionClient, room: Meeting, actorId: number, lockMemberships = true) {
    const members = await tx.chatMember.findMany({ where: { chatId: room.chatId,
      userId: { in: [...new Set([actorId, ...room.joined.keys()])] }, user: { deletedAt: null } }, select: { userId: true } });
    const ids = members.map(({ userId }) => userId);
    if (!ids.includes(actorId)) throw missing();
    for (const userId of room.joined.keys()) if (!ids.includes(userId)) remove(room, userId, "access");
    if (lockMemberships) await lockActiveUsers(tx, ids);
    const blocked = await tx.block.findFirst({ where: { OR: [
      { blockerId: actorId, blockedId: { in: ids } }, { blockedId: actorId, blockerId: { in: ids } }
    ] }, select: { id: true } });
    if (blocked) throw new ApiError(403, "GROUP_CALL_BLOCKED", "Your block settings prevent joining this group call.");
  }

  function enter(room: Meeting, socket: Socket, device: string) {
    const session = account(socket);
    if (!socket.connected || closing) throw missing();
    const previous = room.joined.get(session.userId);
    if (previous?.device === device && previous.session.sessionHash === session.sessionHash && previous.socketId === socket.id) {
      return { call: snapshot(room, previous) };
    }
    if (active.has(session.userId) || directBusy(session.userId)) throw busy();
    if (room.joined.size >= capacity) throw new ApiError(409, "GROUP_CALL_FULL", "This call already has four participants.");
    const slot: Endpoint = { userId: session.userId, session, device, socketId: socket.id, generation: 1 };
    room.joined.set(session.userId, slot);
    active.set(session.userId, room);
    dismiss(room, session.userId);
    distribute(room);
    return { call: snapshot(room, slot) };
  }

  async function begin(socket: Socket, input: Identity & { chatId: number; mode: Mode }) {
    const actorId = account(socket).userId;
    if (starts(String(actorId)).retryAfter) throw new ApiError(429, "CALL_RATE_LIMITED", "Wait before starting another group call.");
    let push: { recipients: number[]; expires: number } | undefined;
    const answer = await withChatLock(input.chatId, async (tx) => {
      await access(tx, input.chatId, actorId);
      let room = roomByChat.get(input.chatId);
      if (room) {
        if (input.id !== room.id) throw new ApiError(409, "GROUP_CALL_EXISTS", "A group call is already running. Join from the group call menu.");
        await validateParticipants(tx, room, actorId);
        if (rooms.get(room.id) !== room) throw missing();
        return enter(room, socket, input.device);
      }
      if (rooms.has(input.id) || !socket.connected || closing) throw missing();
      if (active.has(actorId) || directBusy(actorId)) throw busy();
      await lockActiveUsers(tx, [actorId]);
      const invitees = await tx.chatMember.findMany({ where: { chatId: input.chatId, userId: { not: actorId },
        user: { deletedAt: null, blockedBy: { none: { blockerId: actorId } }, blockedUsers: { none: { blockedId: actorId } } } },
        select: { userId: true }, take: 250 });
      if (closing || !socket.connected) throw missing();
      if (active.has(actorId) || directBusy(actorId)) throw busy();
      const noticeTimer = setTimeout(() => { for (const userId of room!.invited) dismiss(room!, userId); }, 35000);
      noticeTimer.unref();
      room = { id: input.id, chatId: input.chatId, startedAt: Date.now(), openedBy: actorId, mode: input.mode,
        joined: new Map(), invited: new Set(invitees.map(({ userId }) => userId)), noticeTimer };
      rooms.set(room.id, room);
      roomByChat.set(room.chatId, room);
      const result = enter(room, socket, input.device);
      for (const userId of room.invited) io.to(userRoom(userId)).emit("group-call:invite", {
        id: room.id, chatId: room.chatId, mode: room.mode, openedBy: actorId
      });
      if (room.invited.size) push = { recipients: [...room.invited], expires: room.startedAt + 35_000 };
      return result;
    });
    const invite = push;
    if (invite) await enqueueCallPush(input.chatId, actorId, invite.recipients, input.id, invite.expires, true);
    return answer;
  }

  async function lookup(socket: Socket, chatId: number) {
    return withChatLock(chatId, async (tx) => {
      await access(tx, chatId, account(socket).userId);
      const room = roomByChat.get(chatId);
      if (!room) return { call: null };
      await validateParticipants(tx, room, account(socket).userId);
      if (rooms.get(room.id) !== room) return { call: null };
      return { call: { id: room.id, chatId: room.chatId, mode: room.mode, openedBy: room.openedBy } };
    });
  }

  async function withRoom<T>(socket: Socket, id: string, useRoom: (room: Meeting, tx: Prisma.TransactionClient) => Promise<T>) {
    const room = rooms.get(id);
    if (!room) throw missing();
    return withChatLock(room.chatId, async (tx) => {
      if (rooms.get(id) !== room) throw missing();
      await access(tx, room.chatId, account(socket).userId);
      return useRoom(room, tx);
    });
  }

  function owned(room: Meeting, socket: Socket, device: string) {
    const slot = room.joined.get(account(socket).userId);
    if (!slot || slot.device !== device || slot.session.sessionHash !== account(socket).sessionHash) throw missing();
    return slot;
  }

  function join(socket: Socket, input: Identity) {
    return withRoom(socket, input.id, async (room, tx) => {
      await validateParticipants(tx, room, account(socket).userId);
      if (rooms.get(room.id) !== room) throw missing();
      return enter(room, socket, input.device);
    });
  }

  function resume(socket: Socket, input: Identity, restart = false) {
    return withRoom(socket, input.id, async (room, tx) => {
      const slot = owned(room, socket, input.device);
      await validateParticipants(tx, room, slot.userId);
      if (room.joined.get(slot.userId) !== slot || !socket.connected || closing || (slot.socketId && slot.socketId !== socket.id)) throw missing();
      if (!slot.socketId || restart) {
        clearTimeout(slot.timer);
        slot.socketId = socket.id;
        slot.generation++;
        distribute(room);
      }
      return { call: snapshot(room, slot) };
    });
  }

  function finish(socket: Socket, input: Identity) {
    return withRoom(socket, input.id, async (room) => {
      const slot = room.joined.get(account(socket).userId);
      if (!slot) {
        dismiss(room, account(socket).userId);
        return;
      }
      if (owned(room, socket, input.device).socketId !== socket.id) throw missing();
      remove(room, slot.userId);
    });
  }

  function signal(socket: Socket, input: GroupSignal) {
    return withRoom(socket, input.id, async (room, tx) => {
      const from = owned(room, socket, input.device);
      await validateParticipants(tx, room, from.userId, false);
      const to = room.joined.get(input.targetId);
      if (room.joined.get(from.userId) !== from || from.socketId !== socket.id || input.fromGeneration !== from.generation || !to?.socketId ||
        to.generation !== input.targetGeneration || from.userId === to.userId) throw missing();
      try { await assertSessionActive(to.session, tx); }
      catch (cause) {
        if (!(cause instanceof ApiError) || cause.status !== 401) throw cause;
        remove(room, to.userId, "access");
        throw missing();
      }
      if (room.joined.get(from.userId) !== from || room.joined.get(to.userId) !== to || !to.socketId ||
        from.socketId !== socket.id || to.generation !== input.targetGeneration) throw missing();
      const { device: _device, targetId: _target, ...publicInput } = input;
      io.to(to.socketId).emit("group-call:signal", { ...publicInput, senderId: from.userId });
    });
  }

  function disconnected(socket: Socket, reason: string) {
    const userId = account(socket).userId;
    const room = active.get(userId);
    const slot = room?.joined.get(userId);
    if (!room || !slot || slot.socketId !== socket.id) return;
    if (closing || reason === "server namespace disconnect" || reason === "client namespace disconnect") {
      remove(room, userId, "access");
      return;
    }
    slot.socketId = null;
    slot.timer = setTimeout(() => remove(room, userId, "connection"), timeout);
    slot.timer.unref();
    distribute(room);
  }

  return {
    begin, lookup, join, resume, finish, signal, disconnected, busy: (id: number) => active.has(id),
    hasInvite(invite: CallInvite) {
      const room = rooms.get(invite.callId);
      return !closing && !!room && room.chatId === invite.chatId && room.openedBy === invite.actorId &&
        room.invited.has(invite.recipientId) && room.startedAt + 35_000 === invite.expiresAt.getTime();
    },
    membershipLost(chatId: number, userId: number) {
      const room = roomByChat.get(chatId);
      if (room) remove(room, userId, "access");
    },
    blocked(actorId: number, targetId: number) {
      for (const room of rooms.values()) {
        if (room.joined.has(actorId) && room.joined.has(targetId)) remove(room, actorId, "blocked");
        if (room.openedBy === actorId) dismiss(room, targetId);
        if (room.openedBy === targetId) dismiss(room, actorId);
      }
    },
    close() {
      closing = true;
      for (const room of rooms.values()) for (const userId of room.joined.keys()) remove(room, userId);
    }
  };
}
