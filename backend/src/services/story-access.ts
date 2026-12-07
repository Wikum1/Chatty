import type { Prisma } from "@prisma/client";

export function canViewStories(viewerId: number, now = new Date()): Prisma.StoryWhereInput {
  const related: Prisma.UserWhereInput = {
    deletedAt: null, blockedBy: { none: { blockerId: viewerId } }, blockedUsers: { none: { blockedId: viewerId } }
  };
  return {
    expiresAt: { gt: now },
    OR: [
      { userId: viewerId },
      { private: false, closeOnly: false, user: { ...related,
        chatMembers: { some: { chat: { members: { some: { userId: viewerId } } } } }
      } },
      { private: false, closeOnly: true, user: { ...related, OR: [
        { contactsAsLower: { some: { higherUserId: viewerId, state: "ACCEPTED", closeForLower: true } } },
        { contactsAsHigher: { some: { lowerUserId: viewerId, state: "ACCEPTED", closeForHigher: true } } }
      ] } }
    ]
  };
}
