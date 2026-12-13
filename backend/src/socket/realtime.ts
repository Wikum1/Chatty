import type { Server } from "socket.io";
import type { Prisma } from "@prisma/client";
import { authorizeChatAction, withChatLock } from "../services/chat-access.js";
import { messageInclude, presentMessage } from "../services/message.service.js";
import { prisma } from "../prisma.js";
import { queuePush } from "../services/web-push.js";

let io: Server | undefined;
let terminateBlockedCall: ((chatId: number, actorId: number) => void) | undefined;
let groupCalling: { blocked: (actorId: number, targetId: number) => void; membershipLost: (chatId: number, userId: number) => void } | undefined;

export function bindRealtime(server: Server, onBlock?: (chatId: number, actorId: number) => void, groupCalls?: typeof groupCalling) {
  io = server;
  terminateBlockedCall = onBlock;
  groupCalling = groupCalls;
}

export function stopBlockedGroupCall(actorId: number, targetId: number) {
  groupCalling?.blocked(actorId, targetId);
}

export function stopBlockedCall(chatId: number, actorId: number) {
  terminateBlockedCall?.(chatId, actorId);
}
export const userRoom = (userId: number) => `user:${userId}`;
export const chatRoom = (chatId: number) => `chat:${chatId}`;
export const sessionRoom = (sessionHash: string) => `session:${sessionHash}`;

export function disconnectSession(sessionHash: string) {
  io?.in(sessionRoom(sessionHash)).disconnectSockets(true);
}

export function disconnectUser(userId: number) {
  io?.in(userRoom(userId)).disconnectSockets(true);
}

export function publishOperationalStatus(status: { maintenance: boolean; announcement: string; updatedAt: Date | null }) {
  io?.emit("service_status", status);
}

export function emitToUser(userId: number, event: string, payload: unknown) {
  io?.to(userRoom(userId)).emit(event, payload);
}

type ChatEvent = { event: string; payload: unknown };

export async function publishChat(chatId: number, events: ChatEvent[] | ((tx: Prisma.TransactionClient) => Promise<ChatEvent[]>), options: {
  actorId?: number;
  excludeActor?: boolean;
  removedUserId?: number;
  subscribedOnly?: boolean;
  strict?: boolean;
} = {}) {
  if (!io) return;
  const server = io;
  try {
    await withChatLock(chatId, async (tx) => {
      if (options.actorId !== undefined) await authorizeChatAction(tx, chatId, options.actorId);
      const members = await tx.chatMember.findMany({ where: { chatId }, select: { userId: true } });
      const currentIds = new Set(members.map((member) => member.userId));

      if (options.removedUserId !== undefined && !currentIds.has(options.removedUserId)) {
        groupCalling?.membershipLost(chatId, options.removedUserId);
        const removed = userRoom(options.removedUserId);
        server.in(removed).socketsLeave(chatRoom(chatId));
        server.to(removed).emit("chat_removed", { chatId });
      }

      if (options.excludeActor) currentIds.delete(options.actorId!);
      const outgoing = typeof events === "function" ? await events(tx) : events;
      if (options.subscribedOnly) {
        // Use membership as the permission check, and the room only as a subscription filter.
        const subscribers = await server.in(chatRoom(chatId)).fetchSockets();
        for (const socket of subscribers) {
          if (currentIds.has(socket.data.user?.userId)) {
            for (const event of outgoing) socket.emit(event.event, event.payload);
          }
        }
      } else if (currentIds.size) {
        const rooms = [...currentIds].map(userRoom);
        for (const event of outgoing) server.to(rooms).emit(event.event, event.payload);
      }
    });
  } catch (error) {
    if (options.strict) throw error;
    // A committed mutation remains successful even if its notification cannot be sent.
    console.error("Chat notification skipped", error instanceof Error ? error.name : typeof error);
  }
}

export async function publishMessage(message: { id: number; chatId: number }, event: string, actorId?: number) {
  await publishChat(message.chatId, async (tx) => {
    // Another tab may have edited or deleted the message since the original mutation committed.
    const current = await tx.message.findUnique({ where: { id: message.id }, include: messageInclude });
    if (!current) return [];
    const safe = presentMessage(current);
    const events: ChatEvent[] = [{ event, payload: safe }];
    if (event === "receive_message") events.push({ event: "chat_updated", payload: { chatId: current.chatId, message: safe } });
    return events;
  }, { actorId });
  if (event === "receive_message") queuePush((delivery) => delivery.message(message.chatId, message.id));
}

export async function publishReceipts(result: { chatId: number; userId: number; messageIds: number[]; unreadCount: number }) {
  if (!result.messageIds.length) return;
  await publishChat(result.chatId, async (tx) => {
    const messages = await tx.message.findMany({
      where: { chatId: result.chatId, id: { in: result.messageIds } }, include: messageInclude
    });
    return [{
      event: "message_receipts",
      payload: { chatId: result.chatId, userId: result.userId, unreadCount: result.unreadCount, messages: messages.map(presentMessage) }
    }];
  }, { actorId: result.userId });
}

export async function publishPresence(userId: number, isOnline?: boolean, lastSeen?: Date) {
  if (!io) return;
  const privacy = await prisma.user.findUnique({
    where: { id: userId }, select: { showOnline: true, showLastSeen: true }
  });
  if (!privacy || (isOnline === true && !privacy.showOnline) ||
    (isOnline === false && !privacy.showOnline && !privacy.showLastSeen)) return;
  const peers = await prisma.chatMember.findMany({
    where: { userId: { not: userId }, chat: { members: { some: { userId } } } },
    distinct: ["userId"],
    select: { userId: true }
  });
  if (peers.length) {
    const event = isOnline === undefined ? "presence_changed" : isOnline ? "user_online" : "user_offline";
    io.to(peers.map((peer) => userRoom(peer.userId))).emit(event, { userId, lastSeen: privacy.showLastSeen ? lastSeen : undefined });
  }
}
