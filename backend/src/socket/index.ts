import type { Server as HttpServer } from "http";
import { MessageType } from "@prisma/client";
import { Server } from "socket.io";
import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { createMessage, deleteMessageForEveryone, editMessage, markChatSeen } from "../services/message.service.js";
import { verifyToken } from "../utils/jwt.js";

const onlineUsers = new Map<number, Set<string>>();

function addOnlineUser(userId: number, socketId: string) {
  const sockets = onlineUsers.get(userId) || new Set<string>();
  sockets.add(socketId);
  onlineUsers.set(userId, sockets);
}

function removeOnlineUser(userId: number, socketId: string) {
  const sockets = onlineUsers.get(userId);
  if (!sockets) return false;

  sockets.delete(socketId);
  if (sockets.size === 0) {
    onlineUsers.delete(userId);
    return false;
  }

  return true;
}

async function emitToChatMembersExceptSender(
  io: Server,
  chatId: number,
  senderId: number,
  event: string,
  payload: Record<string, unknown>
) {
  const senderIsMember = await prisma.chatMember.findUnique({
    where: { chatId_userId: { chatId, userId: senderId } }
  });

  if (!senderIsMember) return false;

  const members = await prisma.chatMember.findMany({ where: { chatId } });
  members
    .filter((member) => member.userId !== senderId)
    .forEach((member) => {
      io.to(`user:${member.userId}`).emit(event, payload);
    });

  return true;
}

export function initSocket(server: HttpServer) {
  const io = new Server(server, {
    cors: {
      origin: config.clientUrl,
      credentials: true
    }
  });

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth.token as string | undefined;
      if (!token) return next(new Error("Socket token missing"));

      const user = verifyToken(token);
      socket.data.user = user;
      return next();
    } catch {
      return next(new Error("Socket auth failed"));
    }
  });

  io.on("connection", async (socket) => {
    const userId = socket.data.user.userId as number;
    addOnlineUser(userId, socket.id);
    socket.join(`user:${userId}`);

    await prisma.user.update({ where: { id: userId }, data: { isOnline: true } });
    socket.broadcast.emit("user_online", { userId });

    socket.on("join_chat", async (chatId: number) => {
      const member = await prisma.chatMember.findUnique({
        where: { chatId_userId: { chatId: Number(chatId), userId } }
      });

      if (member) socket.join(`chat:${chatId}`);
    });

    socket.on("typing", (payload: { chatId: number }) => {
      socket.to(`chat:${payload.chatId}`).emit("typing", { chatId: payload.chatId, userId });
    });

    socket.on("stop_typing", (payload: { chatId: number }) => {
      socket.to(`chat:${payload.chatId}`).emit("stop_typing", { chatId: payload.chatId, userId });
    });

    socket.on("send_message", async (payload, ack) => {
      try {
        const schema = z.object({
          chatId: z.number(),
          content: z.string().min(1),
          type: z.nativeEnum(MessageType).optional(),
          attachmentUrl: z.string().url().optional(),
          replyToId: z.number().optional()
        });

        const data = schema.parse(payload);
        const message = await createMessage({ ...data, senderId: userId });

        io.to(`chat:${data.chatId}`).emit("receive_message", message);

        const members = await prisma.chatMember.findMany({ where: { chatId: data.chatId } });
        members.forEach((member) => {
          io.to(`user:${member.userId}`).emit("chat_updated", { chatId: data.chatId, message });
        });

        if (typeof ack === "function") ack({ ok: true, message });
      } catch (error) {
        if (typeof ack === "function") ack({ ok: false, messageText: "Message could not be sent" });
      }
    });

    socket.on("mark_seen", async (payload: { chatId: number }) => {
      try {
        const seen = await markChatSeen(Number(payload.chatId), userId);
        io.to(`chat:${payload.chatId}`).emit("message_seen", seen);
      } catch {
        // Ignore invalid seen events.
      }
    });

    socket.on("edit_message", async (payload: { messageId: number; content: string }, ack) => {
      try {
        const message = await editMessage(Number(payload.messageId), userId, payload.content);
        io.to(`chat:${message.chatId}`).emit("message_edited", message);
        if (typeof ack === "function") ack({ ok: true, message });
      } catch {
        if (typeof ack === "function") ack({ ok: false, messageText: "Message could not be edited" });
      }
    });

    socket.on("delete_message_everyone", async (payload: { messageId: number }, ack) => {
      try {
        const message = await deleteMessageForEveryone(Number(payload.messageId), userId);
        io.to(`chat:${message.chatId}`).emit("message_deleted", message);
        if (typeof ack === "function") ack({ ok: true, message });
      } catch {
        if (typeof ack === "function") ack({ ok: false, messageText: "Message could not be deleted" });
      }
    });

    socket.on("call_offer", async (payload: { chatId: number; type: "voice" | "video"; offer: unknown }, ack) => {
      try {
        const chatId = Number(payload.chatId);
        const sent = await emitToChatMembersExceptSender(io, chatId, userId, "call_offer", {
          chatId,
          fromUserId: userId,
          type: payload.type,
          offer: payload.offer
        });

        if (typeof ack === "function") ack({ ok: sent });
      } catch {
        if (typeof ack === "function") ack({ ok: false });
      }
    });

    socket.on("call_answer", async (payload: { chatId: number; answer: unknown }, ack) => {
      try {
        const chatId = Number(payload.chatId);
        const sent = await emitToChatMembersExceptSender(io, chatId, userId, "call_answer", {
          chatId,
          fromUserId: userId,
          answer: payload.answer
        });

        if (typeof ack === "function") ack({ ok: sent });
      } catch {
        if (typeof ack === "function") ack({ ok: false });
      }
    });

    socket.on("call_ice_candidate", async (payload: { chatId: number; candidate: unknown }) => {
      try {
        const chatId = Number(payload.chatId);
        await emitToChatMembersExceptSender(io, chatId, userId, "call_ice_candidate", {
          chatId,
          fromUserId: userId,
          candidate: payload.candidate
        });
      } catch {
        // Ignore invalid ICE candidates.
      }
    });

    socket.on("call_reject", async (payload: { chatId: number }) => {
      try {
        const chatId = Number(payload.chatId);
        await emitToChatMembersExceptSender(io, chatId, userId, "call_rejected", { chatId, fromUserId: userId });
      } catch {
        // Ignore invalid call rejects.
      }
    });

    socket.on("call_end", async (payload: { chatId: number }) => {
      try {
        const chatId = Number(payload.chatId);
        await emitToChatMembersExceptSender(io, chatId, userId, "call_ended", { chatId, fromUserId: userId });
      } catch {
        // Ignore invalid call end events.
      }
    });

    socket.on("disconnect", async () => {
      const stillHasOpenSockets = removeOnlineUser(userId, socket.id);

      if (!stillHasOpenSockets) {
        await prisma.user.update({
          where: { id: userId },
          data: { isOnline: false, lastSeen: new Date() }
        });
        socket.broadcast.emit("user_offline", { userId, lastSeen: new Date() });
      }
    });
  });

  return io;
}
