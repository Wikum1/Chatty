import type { Chat, User } from "./types";

export function getChatDisplay(chat: Chat, currentUserId: number) {
  if (chat.type === "GROUP") {
    return {
      title: chat.title || "Group chat",
      image: chat.imageUrl || null,
      subtitle: `${chat.members.length} members`
    };
  }

  const otherMember = chat.members.find((member) => member.userId !== currentUserId);
  const user = otherMember?.user;

  return {
    title: user?.name || "Unknown user",
    image: user?.avatarUrl || null,
    subtitle: user?.isOnline ? "Online" : formatLastSeen(user)
  };
}

export function formatLastSeen(user?: User | null) {
  if (!user?.lastSeen) return "Offline";
  return `Last seen ${new Date(user.lastSeen).toLocaleString()}`;
}

export function initials(name: string) {
  return name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
