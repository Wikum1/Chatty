import { setTimeout as delay } from "node:timers/promises";
import type { Server, Socket } from "socket.io";
import { prisma } from "../prisma.js";
import { logEvent } from "../utils/logger.js";
import { enqueueCallPush, type CallInvite } from "../services/web-push.js";
import { authorizeChatAction, withChatLock } from "../services/chat-access.js";
import { ApiError } from "../utils/api-error.js";
import type { JwtPayload } from "../utils/jwt.js";
import { requestBudget } from "../utils/rate-limit.js";
import type { CallSignal } from "./call-input.js";
import { userRoom } from "./realtime.js";

type Mode = "voice" | "video";
type EndReason = "busy" | "missed" | "declined" | "cancelled" | "ended" | "failed" | "blocked";
type Endpoint = { session: string; device: string; socketId: string | null; video: boolean; sharing: boolean; connected: boolean };
type Active = {
  id: string;
  chatId: number;
  callerId: number;
  calleeId: number;
  mode: Mode;
  startedAt: number;
  connectedAt: number | null;
  caller: Endpoint;
  callee?: Endpoint;
  generation: number;
  awaitingAnswer: boolean;
  timer?: ReturnType<typeof setTimeout>;
  recovery?: ReturnType<typeof setTimeout>;
};

type Identity = { id: string; device: string };
export type CallingTimeouts = { ringMs?: number; connectMs?: number; reconnectMs?: number };
const notFound = () => new ApiError(404, "CALL_NOT_FOUND", "Call is no longer available");
const wrongState = () => new ApiError(409, "CALL_STATE_CHANGED", "The call has moved to another state");
const retryableHistoryErrors = new Set(["P1001", "P1002", "P1017", "P2024", "P2028", "P2034"]);

export function createCalling(io: Server, {
  ringMs = 35000, connectMs = 30000, reconnectMs = 25000
}: CallingTimeouts = {}, groupBusy: (userId: number) => boolean = () => false) {
  const active = new Map<string, Active>();
  const byUser = new Map<number, Active>();
  const writes = new Set<Promise<void>>();
  const closingIds = new Set<string>();
  const starts = requestBudget(10, 60000);
  let shuttingDown = false;

  const account = (socket: Socket): JwtPayload => socket.data.user;
  const endpoint = (socket: Socket, device: string): Endpoint => ({
    session: account(socket).sessionHash, device, socketId: socket.id, video: false, sharing: false, connected: false
  });
  const side = (call: Active, id: number) => call.callerId === id ? call.caller : call.callee;
  const opposite = (call: Active, id: number) => call.callerId === id ? call.callee : call.caller;
  const participant = (call: Active, id: number) => call.callerId === id || call.calleeId === id;
  const belongs = (slot: Endpoint | undefined, socket: Socket, device: string) =>
    slot?.session === account(socket).sessionHash && slot.device === device;

  function snapshot(call: Active, userId: number) {
    const outgoing = userId === call.callerId;
    const peer = opposite(call, userId);
    const local = side(call, userId);
    return {
      id: call.id, chatId: call.chatId, mode: call.mode, outgoing,
      peerId: outgoing ? call.calleeId : call.callerId, startedAt: call.startedAt,
      connectedAt: call.connectedAt, generation: call.generation,
      status: !call.callee ? (outgoing ? "ringing" : "incoming")
        : !local?.socketId || !peer?.socketId ? "reconnecting"
        : call.caller.connected && call.callee.connected ? "connected"
        : call.connectedAt ? "reconnecting" : "connecting",
      peerVideo: peer?.video ?? false, peerSharing: peer?.sharing ?? false
    };
  }

  function update(call: Active) {
    if (call.caller.socketId) io.to(call.caller.socketId).emit("call:state", snapshot(call, call.callerId));
    if (call.callee?.socketId) io.to(call.callee.socketId).emit("call:state", snapshot(call, call.calleeId));
  }

  function writeHistory(call: Active, outcome: EndReason, endedAt: number) {
    const data = {
      id: call.id, chatId: call.chatId, callerId: call.callerId, calleeId: call.calleeId, mode: call.mode, outcome,
      startedAt: new Date(call.startedAt), connectedAt: call.connectedAt ? new Date(call.connectedAt) : null, endedAt: new Date(endedAt)
    };
    closingIds.add(call.id);
    async function save() {
      for (const wait of [0, 200, 600]) {
        if (wait) await delay(wait);
        try {
          await prisma.callRecord.upsert({ where: { id: call.id }, create: data, update: {} });
          return true;
        } catch (error) {
          if (!(error instanceof Error && "code" in error && typeof error.code === "string" && retryableHistoryErrors.has(error.code))) break;
        }
      }
      return false;
    }
    const write = save().then((saved) => {
      if (!saved) {
        logEvent("error", "call_history_failed");
        return;
      }
      io.to(userRoom(call.callerId)).to(userRoom(call.calleeId)).emit("call:history-changed", {});
    });
    writes.add(write);
    void write.finally(() => { closingIds.delete(call.id); writes.delete(write); });
  }

  function finish(call: Active, outcome: EndReason) {
    if (active.get(call.id) !== call) return;
    active.delete(call.id);
    byUser.delete(call.callerId);
    byUser.delete(call.calleeId);
    clearTimeout(call.timer);
    clearTimeout(call.recovery);
    const endedAt = Date.now();
    const notice = { id: call.id, chatId: call.chatId, outcome, endedAt };
    // Ringing is visible to all of the callee's tabs; media and detailed state stay with the selected endpoint.
    if (call.caller.socketId) io.to(call.caller.socketId).emit("call:finished", notice);
    if (call.callee?.socketId) io.to(call.callee.socketId).emit("call:finished", notice);
    else if (!call.callee) io.to(userRoom(call.calleeId)).emit("call:finished", notice);
    writeHistory(call, outcome, endedAt);
  }

  function timeout(call: Active, reason: EndReason, ms: number) {
    clearTimeout(call.timer);
    call.timer = setTimeout(() => finish(call, reason), ms);
    call.timer.unref();
  }

  async function authorized<T>(socket: Socket, id: string, action: (call: Active, userId: number) => T): Promise<T> {
    const userId = account(socket).userId;
    const call = active.get(id);
    if (!call || !participant(call, userId)) throw notFound();
    return withChatLock(call.chatId, async (tx) => {
      await authorizeChatAction(tx, call.chatId, userId, true);
      if (active.get(id) !== call || !socket.connected) throw notFound();
      return action(call, userId);
    });
  }

  function own(call: Active, userId: number, socket: Socket, device: string) {
    const slot = side(call, userId);
    if (!slot || !belongs(slot, socket, device) || slot.socketId !== socket.id) throw notFound();
    return slot;
  }

  async function start(socket: Socket, input: Identity & { chatId: number; mode: Mode }) {
    const callerId = account(socket).userId;
    if (starts(String(callerId)).retryAfter) throw new ApiError(429, "CALL_RATE_LIMITED", "Wait before placing another call");
    let target: { userId: number; expires: number } | undefined;
    const result = await withChatLock(input.chatId, async (tx) => {
      const calleeId = (await authorizeChatAction(tx, input.chatId, callerId, true))!;
      if (shuttingDown || !socket.connected) throw notFound();
      const existing = active.get(input.id);
      if (existing?.chatId === input.chatId && existing.callerId === callerId && existing.mode === input.mode &&
        belongs(existing.caller, socket, input.device) && existing.caller.socketId === socket.id) {
        return { call: snapshot(existing, callerId) };
      }
      if (closingIds.has(input.id) || await tx.callRecord.findUnique({ where: { id: input.id }, select: { id: true } })) {
        throw new ApiError(409, "CALL_ID_USED", "Start a new call to try again");
      }
      if (!socket.connected || shuttingDown) throw notFound();
      if (active.has(input.id) || byUser.has(callerId) || byUser.has(calleeId) || groupBusy(callerId) || groupBusy(calleeId)) {
        throw new ApiError(409, "CALL_BUSY", "A participant is already on a call");
      }
      const call: Active = {
        id: input.id, chatId: input.chatId, mode: input.mode, callerId, calleeId, startedAt: Date.now(),
        connectedAt: null, caller: endpoint(socket, input.device), generation: 0, awaitingAnswer: false
      };
      active.set(call.id, call);
      byUser.set(callerId, call);
      byUser.set(calleeId, call);
      timeout(call, "missed", ringMs);
      io.to(userRoom(calleeId)).emit("call:state", snapshot(call, calleeId));
      target = { userId: calleeId, expires: call.startedAt + ringMs };
      return { call: snapshot(call, callerId) };
    });
    const invite = target;
    if (invite) await enqueueCallPush(input.chatId, callerId, [invite.userId], input.id, invite.expires);
    return result;
  }

  function accept(socket: Socket, { id, device }: Identity) {
    return authorized(socket, id, (call, userId) => {
      if (userId !== call.calleeId) throw notFound();
      if (call.callee) {
        own(call, userId, socket, device);
        return { call: snapshot(call, userId) };
      }
      if (!call.caller.socketId) throw new ApiError(409, "CALL_RECONNECTING", "The caller is reconnecting. Try again.");
      call.callee = endpoint(socket, device);
      timeout(call, "failed", connectMs);
      io.to(userRoom(userId)).except(socket.id).emit("call:dismiss", { id });
      update(call);
      return { call: snapshot(call, userId) };
    });
  }

  async function resume(socket: Socket, { id, device }: { id?: string; device: string }) {
    const userId = account(socket).userId;
    const call = id ? active.get(id) : byUser.get(userId);
    if (!call) return { call: null };
    return authorized(socket, call.id, (current) => {
      if (current.calleeId === userId && !current.callee) return { call: snapshot(current, userId) };
      const slot = side(current, userId);
      if (!slot || !belongs(slot, socket, device) || (slot.socketId && slot.socketId !== socket.id)) throw notFound();
      const reconnected = !slot.socketId;
      slot.socketId = socket.id;
      const peer = opposite(current, userId);
      if (reconnected && current.callee) {
        slot.connected = false;
        if (peer?.socketId) {
          clearTimeout(current.recovery);
          current.recovery = undefined;
          timeout(current, "failed", connectMs);
        }
        update(current);
        if (peer?.socketId && current.caller.socketId) io.to(current.caller.socketId).emit("call:restart", { id: current.id });
      } else if (reconnected) {
        clearTimeout(current.recovery);
        current.recovery = undefined;
      }
      return { call: snapshot(current, userId) };
    });
  }

  function end(socket: Socket, input: Identity & { reason: Exclude<EndReason, "busy" | "missed" | "blocked"> }) {
    return authorized(socket, input.id, (call, userId) => {
      if (input.reason === "declined") {
        if (call.calleeId !== userId || call.callee) throw wrongState();
        return finish(call, "declined");
      }
      own(call, userId, socket, input.device);
      if (!call.callee && (call.callerId !== userId || !["cancelled", "failed", "ended"].includes(input.reason))) throw wrongState();
      return finish(call, !call.callee && input.reason === "ended" ? "cancelled" : input.reason);
    });
  }

  function signal(socket: Socket, input: CallSignal) {
    return authorized(socket, input.id, (call, userId) => {
      const slot = own(call, userId, socket, input.device);
      const peer = opposite(call, userId);
      if (!call.callee || !peer?.socketId) throw new ApiError(409, "CALL_RECONNECTING", "The other participant is reconnecting");
      const caller = call.callerId === userId;
      switch (input.kind) {
        case "offer":
          if (!caller || input.generation !== call.generation + 1) throw wrongState();
          call.generation = input.generation;
          call.awaitingAnswer = true;
          call.caller.connected = false;
          call.callee.connected = false;
          timeout(call, "failed", connectMs);
          update(call);
          io.to(peer.socketId).emit("call:signal", { id: call.id, kind: input.kind, generation: input.generation, sdp: input.sdp });
          return;
        case "answer":
          if (caller || input.generation !== call.generation || !call.awaitingAnswer) throw wrongState();
          call.awaitingAnswer = false;
          io.to(peer.socketId).emit("call:signal", { id: call.id, kind: input.kind, generation: input.generation, sdp: input.sdp });
          return;
        case "candidate":
          if (input.generation !== call.generation) throw wrongState();
          io.to(peer.socketId).emit("call:signal", { id: call.id, kind: input.kind, generation: input.generation, candidate: input.candidate });
          return;
        case "restart":
          if (caller) throw wrongState();
          if (call.caller.socketId) io.to(call.caller.socketId).emit("call:restart", { id: call.id });
          return;
        case "connected":
          if (input.generation !== call.generation || call.awaitingAnswer) throw wrongState();
          slot.connected = true;
          if (!call.caller.connected || !call.callee.connected) return;
          call.connectedAt ??= Date.now();
          clearTimeout(call.timer);
          update(call);
          return;
        case "media":
          slot.video = input.video;
          slot.sharing = input.video && input.sharing;
          update(call);
          return;
      }
    });
  }

  function disconnected(socket: Socket, reason: string) {
    const userId = account(socket).userId;
    const call = byUser.get(userId);
    const slot = call && side(call, userId);
    if (!call || !slot || slot.socketId !== socket.id) return;
    if (shuttingDown || reason === "server namespace disconnect" || reason === "client namespace disconnect") {
      finish(call, call.callee ? "ended" : "cancelled");
      return;
    }
    slot.socketId = null;
    slot.connected = false;
    clearTimeout(call.recovery);
    call.recovery = setTimeout(() => finish(call, call.callee ? "failed" : "missed"), reconnectMs);
    call.recovery.unref();
    update(call);
  }

  async function close() {
    shuttingDown = true;
    for (const call of active.values()) finish(call, "failed");
    await Promise.all([...writes]);
  }

  return {
    start, accept, end, signal, resume, disconnected, close, busy: (userId: number) => byUser.has(userId),
    hasInvite(invite: CallInvite) {
      const call = active.get(invite.callId);
      return !shuttingDown && !!call && !call.callee && call.chatId === invite.chatId &&
        call.callerId === invite.actorId && call.calleeId === invite.recipientId &&
        call.startedAt + ringMs === invite.expiresAt.getTime();
    },
    block(chatId: number, actorId: number) {
      const call = byUser.get(actorId);
      if (call?.chatId === chatId) finish(call, "blocked");
    }
  };
}
