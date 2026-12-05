export const publicUserFields = {
  id: true,
  name: true,
  email: true,
  avatarUrl: true,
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
  isOnline: boolean; lastSeen: Date | null; showOnline: boolean; showLastSeen: boolean;
}>(user: T) {
  const { showLastSeen, ...fields } = publicPresence(user);
  return { ...fields, lastSeen: showLastSeen ? user.lastSeen : null };
}
