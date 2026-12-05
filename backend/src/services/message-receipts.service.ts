import { authorizeChatAction, withChatLock } from "./chat-access.js";
import { nextMessageVersion } from "./message-version.js";
import { ApiError } from "../utils/api-error.js";
import { isMessageGone } from "./message.service.js";

export async function recordReceipts(chatId: number, userId: number, ids: number[], seen: boolean) {
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, userId);
    const member = await tx.chatMember.findUniqueOrThrow({ where: { chatId_userId: { chatId, userId } } });
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) return { chatId, userId, messageIds: [], unreadCount: member.unreadCount };

    const messages = await tx.message.findMany({
      where: { chatId, id: { in: uniqueIds } },
      select: {
        id: true, senderId: true, deletedForEveryone: true, createdAt: true, expiresAt: true,
        receipts: { where: { userId }, take: 1, select: { deliveredAt: true, seenAt: true } }
      }
    });
    if (messages.length !== uniqueIds.length) throw new ApiError(404, "MESSAGE_NOT_FOUND", "Message not found");

    const changedIds = messages.filter((message) => {
      const receipt = message.receipts[0];
      return message.senderId !== userId && !isMessageGone(message) &&
        (receipt || message.createdAt >= member.joinedAt) &&
        (seen ? !receipt?.seenAt : !receipt?.deliveredAt);
    }).map((message) => message.id);
    if (!changedIds.length) return { chatId, userId, messageIds: [], unreadCount: member.unreadCount };

    const now = new Date();
    await tx.messageReceipt.createMany({
      data: changedIds.map((messageId) => ({ messageId, userId })),
      skipDuplicates: true
    });
    await tx.messageReceipt.updateMany({
      where: { messageId: { in: changedIds }, userId, deliveredAt: null },
      data: { deliveredAt: now }
    });
    let unreadCount = member.unreadCount;
    if (seen) {
      await tx.messageReceipt.updateMany({
        where: { messageId: { in: changedIds }, userId, seenAt: null },
        data: { seenAt: now }
      });
      unreadCount = await tx.message.count({
        where: {
          chatId, senderId: { not: userId }, deletedForEveryone: false, createdAt: { gte: member.joinedAt },
          receipts: { none: { userId, seenAt: { not: null } } }
        }
      });
      await tx.chatMember.update({ where: { chatId_userId: { chatId, userId } }, data: { unreadCount } });
    }
    const syncVersion = await nextMessageVersion(tx, chatId);
    await tx.message.updateMany({ where: { chatId, id: { in: changedIds } }, data: { syncVersion } });
    return { chatId, userId, messageIds: changedIds, unreadCount };
  });
}
