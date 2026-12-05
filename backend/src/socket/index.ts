import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { authorizeChatAction, ensureChatMember, withChatLock } from "../services/chat-access.js";
import { createMessage, deleteMessageForEveryone, editMessage } from "../services/message.service.js";
import { recordReceipts } from "../services/message-receipts.service.js";
import { ApiError, asApiError } from "../utils/api-error.js";
import { assertSessionActive, verifyToken, type JwtPayload } from "../utils/jwt.js";
import { editMessageInput, receiptInput, sendMessageInput } from "../utils/message-input.js";
import { requestBudget } from "../utils/rate-limit.js";
import { entityId } from "../utils/request-input.js";
import { bindRealtime, chatRoom, emitToUser, publishChat, publishMessage, publishPresence, publishReceipts, sessionRoom, userRoom } from "./realtime.js";

const chatInput = z.object({ chatId: entityId });
const messageInput = z.object({ messageId: entityId });
const offerInput = chatInput.extend({
  type: z.enum(["voice", "video"]),
  offer: z.object({ type: z.literal("offer"), sdp: z.string().min(1).max(60000) })
});
const answerInput = chatInput.extend({
  answer: z.object({ type: z.literal("answer"), sdp: z.string().min(1).max(60000) })
});
const candidateInput = chatInput.extend({
  candidate: z.object({
    candidate: z.string().max(4096),
    sdpMid: z.string().max(100).nullish(),
    sdpMLineIndex: z.number().int().min(0).max(65535).nullish(),
    usernameFragment: z.string().max(256).nullish()
  })
});

export function initSocket(server: HttpServer) {
  const online = new Map<number, Set<string>>();
  const presenceWrites = new Map<number, Promise<void>>();
  const handshakeBudget = requestBudget(80, 60000);
  const eventBudget = requestBudget(220, 10000);
  const origin = new URL(config.clientUrl).origin;
  const io = new Server(server, {
    cors: { origin, credentials: true },
    maxHttpBufferSize: 128 * 1024,
    allowRequest(req, callback) {
      const allowed = (!req.headers.origin || req.headers.origin === origin) &&
        !handshakeBudget(req.socket.remoteAddress || "unknown").retryAfter;
      callback(allowed ? null : "Connection rejected", allowed);
    }
  });
  bindRealtime(io);

  function refreshPresence(userId: number) {
    const next = (presenceWrites.get(userId) ?? Promise.resolve()).then(async () => {
      const isOnline = online.has(userId);
      const lastSeen = isOnline ? undefined : new Date();
      const changed = await prisma.user.updateMany({
        where: { id: userId, isOnline: !isOnline },
        data: { isOnline, lastSeen }
      });
      if (changed.count && isOnline === online.has(userId)) await publishPresence(userId, isOnline, lastSeen);
    }).catch(() => console.error("Could not update presence")).finally(() => {
      if (presenceWrites.get(userId) === next) presenceWrites.delete(userId);
    });
    presenceWrites.set(userId, next);
  }

  io.use(async (socket, next) => {
    const token = socket.handshake.auth.token;
    if (typeof token !== "string" || token.length > 4096) return next(new Error("Socket token missing"));
    try {
      const session = verifyToken(token);
      await assertSessionActive(session);
      socket.data.user = session;
      return next();
    } catch {
      return next(new Error("Invalid or expired session"));
    }
  });

  io.on("connection", (socket) => {
    const session: JwtPayload = socket.data.user;
    const userId = session.userId;
    const connections = online.get(userId) ?? new Set<string>();
    connections.add(socket.id);
    online.set(userId, connections);
    void socket.join([userRoom(userId), sessionRoom(session.sessionHash)]);

    let expiryTimer: ReturnType<typeof setTimeout>;
    function scheduleExpiry() {
      const remaining = session.exp * 1000 - Date.now();
      if (remaining <= 0) socket.disconnect(true);
      else expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2147483647));
    }
    scheduleExpiry();

    function onEvent<T>(name: string, schema: z.ZodType<T>, handle: (input: T) => Promise<object | void>) {
      socket.on(name, async (input: unknown, ack: unknown) => {
        const reply = typeof ack === "function" ? ack : () => {};
        try {
          const limit = eventBudget(String(userId));
          if (limit.retryAfter) throw new ApiError(429, "RATE_LIMITED", "Too many events. Please try again later");
          await assertSessionActive(session);
          const result = await handle(schema.parse(input));
          reply({ ok: true, ...result });
        } catch (error) {
          const failure = asApiError(error);
          reply({ ok: false, status: failure.status, code: failure.code, messageText: failure.message });
          if (failure.status === 401) socket.disconnect(true);
        }
      });
    }

    onEvent("join_chat", entityId, async (chatId) => {
      await withChatLock(chatId, async (tx) => {
        await ensureChatMember(chatId, userId, tx);
        await socket.join(chatRoom(chatId));
      });
    });
    onEvent("leave_chat", entityId, async (chatId) => {
      await socket.leave(chatRoom(chatId));
    });

    for (const event of ["typing", "stop_typing"]) {
      onEvent(event, chatInput, async ({ chatId }) => {
        await publishChat(chatId, [{ event, payload: { chatId, userId } }],
          { actorId: userId, excludeActor: true, subscribedOnly: true, strict: true });
      });
    }

    onEvent("send_message", sendMessageInput, async (data) => {
      const { message, created } = await createMessage({ ...data, senderId: userId });
      if (created) await publishMessage(message, "receive_message", userId);
      return { message };
    });

    onEvent("mark_seen", chatInput.extend({ messageIds: receiptInput.shape.messageIds.optional() }), async ({ chatId, messageIds }) => {
      const seen = await recordReceipts(chatId, userId, messageIds ?? [], true);
      await publishReceipts(seen);
      return { seen };
    });
    onEvent("mark_delivered", chatInput.extend(receiptInput.shape), async ({ chatId, messageIds }) => {
      const delivered = await recordReceipts(chatId, userId, messageIds, false);
      await publishReceipts(delivered);
      return { delivered };
    });

    onEvent("edit_message", messageInput.extend(editMessageInput.shape), async ({ messageId, content }) => {
      const message = await editMessage(messageId, userId, content);
      await publishMessage(message, "message_edited", userId);
      return { message };
    });

    onEvent("delete_message_everyone", messageInput, async ({ messageId }) => {
      const message = await deleteMessageForEveryone(messageId, userId);
      await publishMessage(message, "message_deleted");
      return { message };
    });

    function onSignal<T extends { chatId: number }>(event: string, schema: z.ZodType<T>, notification = event) {
      onEvent(event, schema, async (payload) => {
        await withChatLock(payload.chatId, async (tx) => {
          const peerId = await authorizeChatAction(tx, payload.chatId, userId, true);
          emitToUser(peerId!, notification, { ...payload, fromUserId: userId });
        });
      });
    }
    onSignal("call_offer", offerInput);
    onSignal("call_answer", answerInput);
    onSignal("call_ice_candidate", candidateInput);
    onSignal("call_reject", chatInput, "call_rejected");
    onSignal("call_end", chatInput, "call_ended");

    socket.on("disconnect", () => {
      clearTimeout(expiryTimer);
      connections.delete(socket.id);
      if (connections.size) return;
      online.delete(userId);
      refreshPresence(userId);
    });

    void assertSessionActive(session).then(() => {
      if (socket.connected) refreshPresence(userId);
    }).catch(() => socket.disconnect(true));
  });
  return Object.assign(io, {
    async drainPresence() {
      await Promise.all(presenceWrites.values());
    }
  });
}
