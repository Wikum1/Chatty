export const publicUserFields = {
  id: true,
  name: true,
  username: true,
  avatarUrl: true,
  coverAttachmentId: true,
  about: true,
  isOnline: true,
  lastSeen: true,
  showOnline: true,
  showLastSeen: true,
  createdAt: true
} as const;

export function publicPresence<T extends { isOnline: boolean; showOnline: boolean }>(user: T) {
  const { showOnline, ...rest } = user;
  return { ...rest, isOnline: showOnline && user.isOnline };
}

export function publicProfile<T extends {
  id: number; isOnline: boolean; lastSeen: Date | null; showOnline: boolean; showLastSeen: boolean; coverAttachmentId?: string | null;
}>(user: T) {
  const { showLastSeen, coverAttachmentId, ...fields } = publicPresence(user);
  return { ...fields, lastSeen: showLastSeen ? user.lastSeen : null, coverUrl: coverAttachmentId ? `/api/media/covers/${user.id}` : null };
}
