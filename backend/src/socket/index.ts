import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { Server } from "socket.io";
import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { logEvent } from "../utils/logger.js";
import { ensureChatMember, ensurePublisher, withChatLock } from "../services/chat-access.js";
import { createMessage, deleteMessageForEveryone, editMessage } from "../services/message.service.js";
import { recordReceipts } from "../services/message-receipts.service.js";
import { assertWritableService } from "../services/service-status.js";
import { ApiError, asApiError } from "../utils/api-error.js";
import { clientOrigin, matchesCsrf, sessionCookie } from "../utils/http-session.js";
import { assertSessionActive, verifyToken, type JwtPayload } from "../utils/jwt.js";
import { editMessageInput, receiptInput, sendMessageInput } from "../utils/message-input.js";
import { requestBudget } from "../utils/rate-limit.js";
import { proxyClientAddress } from "../utils/production-proxy.js";
import { entityId } from "../utils/request-input.js";
import { bindRealtime, chatRoom, publishChat, publishMessage, publishPresence, publishReceipts, sessionRoom, userRoom } from "./realtime.js";
import { createCalling, type CallingTimeouts } from "./calling.js";
import { callFinish, callIdentity, callResume, callSignal, callStart } from "./call-input.js";
import { createGroupCalls } from "./group-calling.js";
import type { CallInvite } from "../services/web-push.js";
import { groupSignal } from "./group-call-input.js";

const chatInput = z.object({ chatId: entityId });
const messageInput = z.object({ messageId: entityId });
const writeEvents = new Set(["send_message", "edit_message", "delete_message_everyone", "call:start", "group-call:start"]);
export function initSocket(server: HttpServer, callingTimeouts?: CallingTimeouts) {
  const online = new Map<number, Set<string>>();
  const presenceWrites = new Map<number, Promise<void>>();
  const handshakeBudget = requestBudget(80, 60000);
  const eventBudget = requestBudget(220, 10000);
  const io = new Server(server, {
    cors: { origin: clientOrigin, credentials: true },
    maxHttpBufferSize: 128 * 1024,
    allowRequest(req, callback) {
      const address = config.isProduction ? proxyClientAddress(req) : req.socket.remoteAddress || "unknown";
      const allowed = !!address && !handshakeBudget(address).retryAfter;
      callback(allowed ? null : "Connection rejected", allowed);
    }
  });
  io.engine.use((req: IncomingMessage, _res: ServerResponse, next: (err?: Error) => void) => {
    if (config.isProduction && !proxyClientAddress(req)) return next(new Error("Connection proxy rejected"));
    const origin = req.headers.origin;
    const fetchSite = req.headers["sec-fetch-site"];
    // Browsers can omit Origin on same-origin polling GETs. Upgrades carry Origin.
    const sameOriginPoll = req.method === "GET" && !req.headers.upgrade && fetchSite === "same-origin";
    if (origin === clientOrigin || (origin === undefined && sameOriginPoll)) return next();
    next(new Error("Connection origin rejected"));
  });
  const calling = createCalling(io, callingTimeouts, (id) => groupCalling.busy(id));
  const groupCalling = createGroupCalls(io, calling.busy, callingTimeouts?.reconnectMs);
  bindRealtime(io, calling.block, groupCalling);

  function refreshPresence(userId: number) {
    const next = (presenceWrites.get(userId) ?? Promise.resolve()).then(async () => {
      const isOnline = online.has(userId);
      const lastSeen = isOnline ? undefined : new Date();
      const changed = await prisma.user.updateMany({
        where: { id: userId, isOnline: !isOnline, ...(isOnline && { suspendedAt: null, deletedAt: null }) },
        data: { isOnline, lastSeen }
      });
      if (changed.count && isOnline === online.has(userId)) await publishPresence(userId, isOnline, lastSeen);
    }).catch(() => logEvent("error", "presence_failed")).finally(() => {
      if (presenceWrites.get(userId) === next) presenceWrites.delete(userId);
    });
    presenceWrites.set(userId, next);
  }

  io.use(async (socket, next) => {
    const token = sessionCookie(socket.request);
    const { token: bearer, csrfToken } = socket.handshake.auth;
    try {
      if (!token || token.length > 4096 || bearer !== undefined) throw new Error();
      const session = verifyToken(token);
      if (!matchesCsrf(csrfToken, session)) throw new Error();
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
          if (writeEvents.has(name)) await assertWritableService();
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
        await publishChat(chatId, async (tx) => {
          if (event === "typing") await ensurePublisher(tx, chatId, userId);
          return [{ event, payload: { chatId, userId } }];
        },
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

    onEvent("call:start", callStart, (input) => calling.start(socket, input));
    onEvent("call:accept", callIdentity, (input) => calling.accept(socket, input));
    onEvent("call:resume", callResume, (input) => calling.resume(socket, input));
    onEvent("call:end", callFinish, (input) => calling.end(socket, input));
    onEvent("call:signal", callSignal, (input) => calling.signal(socket, input));
    onEvent("group-call:start", callStart, (input) => groupCalling.begin(socket, input));
    onEvent("group-call:lookup", chatInput, ({ chatId }) => groupCalling.lookup(socket, chatId));
    onEvent("group-call:join", callIdentity, (input) => groupCalling.join(socket, input));
    onEvent("group-call:resume", callIdentity, (input) => groupCalling.resume(socket, input));
    onEvent("group-call:restart", callIdentity, (input) => groupCalling.resume(socket, input, true));
    onEvent("group-call:end", callIdentity, (input) => groupCalling.finish(socket, input));
    onEvent("group-call:signal", groupSignal, (input) => groupCalling.signal(socket, input));

    socket.on("disconnect", (reason) => {
      calling.disconnected(socket, reason);
      groupCalling.disconnected(socket, reason);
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
    isPushInviteActive(invite: CallInvite) {
      return invite.groupCall ? groupCalling.hasInvite(invite) : calling.hasInvite(invite);
    },
    async drainCalls() {
      groupCalling.close();
      await calling.close();
    },
    async drainPresence() {
      await Promise.all(presenceWrites.values());
    }
  });
}
