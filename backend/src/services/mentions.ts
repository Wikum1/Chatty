import type { Prisma } from "@prisma/client";

type Mention = { userId: number; username: string };
const maxMentions = 20;

export async function findGroupMentions(tx: Prisma.TransactionClient, chatId: number, senderId: number, content: string, previous: Mention[] = []) {
  const names = new Set<string>();
  for (const match of content.matchAll(/(?<![\p{L}\p{N}_.@])@([a-z0-9_]{3,24})(?![\p{L}\p{N}_])/giu)) {
    names.add(match[1].toLowerCase());
    if (names.size === maxMentions) break;
  }
  if (!names.size) return [];
  const preserved = new Map(previous.filter(({ username }) => names.has(username)).map(({ username, userId }) => [username, userId]));
  const candidates = [...names].filter((name) => !preserved.has(name));
  const members = await tx.chatMember.findMany({
    where: { chatId, userId: { not: senderId }, user: {
      deletedAt: null,
      blockedBy: { none: { blockerId: senderId } },
      blockedUsers: { none: { blockedId: senderId } },
      OR: [{ username: { in: candidates } }, { id: { in: [...preserved.values()] } }]
    } },
    select: { userId: true, user: { select: { username: true } } }
  });
  const eligible = new Set(members.map(({ userId }) => userId));
  const mentions: Mention[] = [];
  for (const [username, userId] of preserved) {
    if (eligible.has(userId)) mentions.push({ username, userId });
  }
  for (const { userId, user: { username } } of members) {
    if (username && names.has(username) && !preserved.has(username)) mentions.push({ userId, username });
  }
  return mentions;
}
