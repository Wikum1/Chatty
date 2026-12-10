import type { Chat, Message, User } from "./types";
import { interfaceText, type InterfaceLanguage } from "./interface-language";

export function messagePreview(message?: Message | null, language: InterfaceLanguage = "en") {
  if (!message) return "";
  if (message.deletedForEveryone) return interfaceText(language, "Message deleted");
  if (message.type === "AUDIO") return interfaceText(language, message.attachment?.fileName.includes("voice-") ? "Voice message" : "Audio");
  if (message.type === "FILE") return message.attachment?.fileName || message.content || interfaceText(language, "Attachment");
  if (message.content.startsWith("{")) {
    try {
      const data = JSON.parse(message.content);
      if (data?.kind === "poll") return interfaceText(language, "Poll") + " · " + data.question;
      if (data?.kind === "event") return interfaceText(language, "Event") + " · " + data.title;
      if (data?.kind === "contact") return interfaceText(language, "Contact") + " · " + data.name;
      if (data?.kind === "sticker") return interfaceText(language, "Sticker") + " · " + data.sticker;
      if (data?.kind === "image-sticker") return interfaceText(language, "Sticker") + " · " + data.label;
    } catch {}
  }
  if (message.type === "IMAGE") return message.attachment?.mimeType === "image/gif" ? "GIF" : interfaceText(language, "Photo");
  return message.content;
}

export function getChatDisplay(chat: Chat, currentUserId: number, language: InterfaceLanguage = "en") {
  if (chat.type === "GROUP") {
    return {
      title: chat.title || interfaceText(language, "Group chat"),
      image: chat.imageUrl || null,
      online: false,
      subtitle: chat.communityId ? interfaceText(language, chat.privateChannel ? "Private channel" : "Public channel")
        : interfaceText(language, "{count} members", { count: chat.members.length })
    };
  }

  const otherMember = chat.members.find((member) => member.userId !== currentUserId);
  const user = otherMember?.user;

  return {
    title: user?.name || interfaceText(language, "Unknown user"),
    image: user?.avatarUrl || null,
    online: !!user?.isOnline,
    subtitle: user?.isOnline ? interfaceText(language, "Online") : formatLastSeen(user, language)
  };
}

export function formatLastSeen(user?: Pick<User, "isOnline" | "lastSeen"> | null, language: InterfaceLanguage = "en") {
  if (!user?.lastSeen) return interfaceText(language, "Offline");
  return interfaceText(language, "Last seen {time}", { time: new Date(user.lastSeen).toLocaleString(language === "en" ? undefined : language) });
}

export function initials(name: string) {
  return name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
