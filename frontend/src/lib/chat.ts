import type { Chat, Message, User } from "./types";

export function messagePreview(message?: Message | null) {
  if (!message) return "";
  if (message.deletedForEveryone) return "Message deleted";
  if (message.type === "AUDIO") return message.attachment?.fileName.includes("voice-") ? "Voice message" : "Audio";
  if (message.type === "FILE") return message.attachment?.fileName || message.content || "Attachment";
  if (message.content.startsWith("{")) {
    try {
      const data = JSON.parse(message.content);
      if (data?.kind === "poll") return "Poll · " + data.question;
      if (data?.kind === "event") return "Event · " + data.title;
      if (data?.kind === "contact") return "Contact · " + data.name;
      if (data?.kind === "sticker") return "Sticker · " + data.sticker;
      if (data?.kind === "image-sticker") return "Sticker · " + data.label;
    } catch {}
  }
  if (message.type === "IMAGE") return message.attachment?.mimeType === "image/gif" ? "GIF" : "Photo";
  return message.content;
}

export function getChatDisplay(chat: Chat, currentUserId: number) {
  if (chat.type === "GROUP") {
    return {
      title: chat.title || "Group chat",
      image: chat.imageUrl || null,
      subtitle: chat.communityId ? (chat.privateChannel ? "Private channel" : "Public channel") : `${chat.members.length} members`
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

export function formatLastSeen(user?: Pick<User, "isOnline" | "lastSeen"> | null) {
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
