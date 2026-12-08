export type User = {
  id: number;
  name: string;
  username?: string | null;
  email: string;
  emailVerifiedAt?: string | null;
  avatarUrl?: string | null;
  coverUrl?: string | null;
  about?: string | null;
  isOnline: boolean;
  lastSeen?: string | null;
  createdAt?: string;
};

export type PublicUser = Omit<User, "email" | "emailVerifiedAt">;

export type ChatMember = {
  chatId: number;
  userId: number;
  role: "MEMBER" | "ADMIN";
  unreadCount: number;
  isPinned: boolean;
  isArchived: boolean;
  isMuted: boolean;
  joinedAt?: string;
  user: PublicUser;
};

export type MessageReaction = {
  id: number;
  messageId: number;
  userId: number;
  emoji: string;
  createdAt: string;
};

export type MessageReceipt = {
  id: number;
  messageId: number;
  userId: number;
  deliveredAt?: string | null;
  seenAt?: string | null;
};

export type Message = {
  id: number;
  chatId: number;
  senderId: number;
  type: "TEXT" | "IMAGE" | "AUDIO" | "FILE" | "SYSTEM";
  content: string;
  clientMessageId?: string | null;
  forwarded?: boolean;
  pinnedAt?: string | null;
  expiresAt?: string | null;
  syncVersion?: number;
  attachmentUrl?: string | null;
  attachment?: { fileName: string; mimeType: string; size: number } | null;
  replyToId?: number | null;
  isEdited: boolean;
  editedAt?: string | null;
  mentions?: { userId: number; username: string }[];
  deletedForEveryone: boolean;
  createdAt: string;
  sender: Pick<User, "id" | "name" | "avatarUrl" | "isOnline">;
  reactions?: MessageReaction[];
  receipts?: MessageReceipt[];
};

export type Chat = {
  id: number;
  type: "DIRECT" | "GROUP";
  communityId?: number | null;
  privateChannel?: boolean;
  membersCanSend?: boolean;
  membersCanInvite?: boolean;
  membersCanPin?: boolean;
  title?: string | null;
  imageUrl?: string | null;
  latestMessage?: Message | null;
  expirationSeconds?: number | null;
  members: ChatMember[];
  createdAt: string;
  updatedAt: string;
};

export type ChatPreferences = {
  isMuted: boolean;
  wallpaperUrl: string | null;
  bubbleTheme: "violet" | "teal" | "rose" | "slate" | null;
};

export type ChatFolder = { id: number; name: string; chatIds: number[] };

export type AccountPreferences = {
  discoverable: boolean;
  browserNotifications: boolean;
  notificationSounds: boolean;
  showOnline: boolean;
  showLastSeen: boolean;
  saveEditHistory: boolean;
};
