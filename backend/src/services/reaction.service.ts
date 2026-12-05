import { authorizeChatAction, withChatLock } from "./chat-access.js";
import { findMessageChat } from "./message.service.js";
import { storedPollOptionCount } from "../utils/message-input.js";
import { ApiError } from "../utils/api-error.js";
import { nextMessageVersion } from "./message-version.js";
import { messageInclude, presentMessage } from "./message.service.js";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const reactionEmoji = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u;

export async function addReaction(messageId: number, userId: number, emoji: string) {
  const chatId = await findMessageChat(messageId, userId);
  return withChatLock(chatId, async (tx) => {
    await authorizeChatAction(tx, chatId, userId);
    const target = await tx.message.findFirst({ where: { id: messageId, deletedForEveryone: false } });
    if (!target) throw new ApiError(404, "MESSAGE_NOT_FOUND", "Message not found");

    if (emoji.startsWith("poll:")) {
      const choice = /^poll:(0|[1-9]\d*)$/.exec(emoji);
      if (!choice || target.type !== "TEXT" || Number(choice[1]) >= storedPollOptionCount(target.content)) {
        throw new ApiError(400, "INVALID_POLL_VOTE", "Choose an available poll option");
      }
      // The chat lock covers both operations and serializes simultaneous votes.
      await tx.reaction.deleteMany({ where: { messageId, userId, emoji: { startsWith: "poll:" } } });
    } else if (!reactionEmoji.test(emoji) || [...graphemes.segment(emoji)].length !== 1) {
      throw new ApiError(400, "INVALID_REACTION", "Choose a single emoji reaction");
    }

    const reaction = await tx.reaction.upsert({
      where: { messageId_userId_emoji: { messageId, userId, emoji } },
      update: {},
      create: { messageId, userId, emoji }
    });
    const syncVersion = await nextMessageVersion(tx, chatId);
    const message = await tx.message.update({ where: { id: messageId }, data: { syncVersion }, include: messageInclude });
    return { reaction, message: presentMessage(message) };
  });
}
