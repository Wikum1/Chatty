"use client";

import { useState } from "react";
import { Archive, Check, LogOut, MessageCircle, Pin, Search, Settings, UserPlus, Users, X } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { ThemeToggle } from "@/contexts/ThemeContext";
import { getChatDisplay } from "@/lib/chat";
import type { Chat, User } from "@/lib/types";

export type ChatFilter = "chats" | "groups" | "archive";

type ProfileData = {
  name: string;
  about: string;
  avatarUrl: string;
};

type Props = {
  currentUser: User;
  chats: Chat[];
  selectedChatId?: number;
  search: string;
  searchResults: User[];
  chatFilter: ChatFilter;
  groupMode: boolean;
  selectedGroupUsers: User[];
  onSearchChange: (value: string) => void;
  onSelectChat: (chat: Chat) => void;
  onStartDirectChat: (userId: number) => void;
  onFilterChange: (filter: ChatFilter) => void;
  onAddGroupUser: (user: User) => void;
  onRemoveGroupUser: (userId: number) => void;
  onCreateGroup: (title: string) => void;
  onTogglePin: (chat: Chat) => void;
  onToggleArchive: (chat: Chat) => void;
  onUpdateProfile: (data: ProfileData) => Promise<void>;
  onLogout: () => void;
};

function filterButtonClass(active: boolean) {
  return active
    ? "rounded-2xl bg-emerald-500 px-3 py-2 text-xs font-black text-white shadow-sm shadow-emerald-500/25"
    : "rounded-2xl border border-zinc-200 px-3 py-2 text-xs font-black text-zinc-500 transition hover:border-emerald-300 hover:text-emerald-600 dark:border-zinc-800 dark:hover:border-emerald-700";
}

export function ChatSidebar({
  currentUser,
  chats,
  selectedChatId,
  search,
  searchResults,
  chatFilter,
  groupMode,
  selectedGroupUsers,
  onSearchChange,
  onSelectChat,
  onStartDirectChat,
  onFilterChange,
  onAddGroupUser,
  onRemoveGroupUser,
  onCreateGroup,
  onTogglePin,
  onToggleArchive,
  onUpdateProfile,
  onLogout
}: Props) {
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileForm, setProfileForm] = useState<ProfileData>({
    name: currentUser.name,
    about: currentUser.about || "",
    avatarUrl: currentUser.avatarUrl || ""
  });
  const [groupTitle, setGroupTitle] = useState("");

  async function submitProfile() {
    await onUpdateProfile(profileForm);
    setProfileOpen(false);
  }

  function submitGroup() {
    if (!groupTitle.trim()) return;
    onCreateGroup(groupTitle.trim());
    setGroupTitle("");
  }

  return (
    <aside className="flex h-full w-full flex-col border-r border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950 lg:w-[390px]">
      <header className="flex items-center justify-between border-b border-zinc-200 px-4 py-4 dark:border-zinc-800">
        <div className="flex items-center gap-3">
          <Avatar name={currentUser.name} image={currentUser.avatarUrl} online />
          <div>
            <h2 className="text-xl font-black text-zinc-950 dark:text-white">Chatty</h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">Black + Green messenger</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <button onClick={() => setProfileOpen(true)} className="rounded-full p-2 text-zinc-500 transition hover:bg-zinc-100 dark:hover:bg-zinc-900" title="Profile settings">
            <Settings size={19} />
          </button>
          <button onClick={onLogout} className="rounded-full p-2 text-zinc-500 transition hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40" title="Logout">
            <LogOut size={19} />
          </button>
        </div>
      </header>

      {profileOpen && (
        <div className="border-b border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
          <div className="mb-3 flex items-center justify-between">
            <p className="font-black text-zinc-950 dark:text-white">Profile settings</p>
            <button onClick={() => setProfileOpen(false)} className="rounded-full p-1 hover:bg-zinc-200 dark:hover:bg-zinc-800">
              <X size={16} />
            </button>
          </div>
          <div className="space-y-2">
            <input
              value={profileForm.name}
              onChange={(event) => setProfileForm((data) => ({ ...data, name: event.target.value }))}
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
              placeholder="Name"
            />
            <input
              value={profileForm.about}
              onChange={(event) => setProfileForm((data) => ({ ...data, about: event.target.value }))}
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
              placeholder="About"
            />
            <input
              value={profileForm.avatarUrl}
              onChange={(event) => setProfileForm((data) => ({ ...data, avatarUrl: event.target.value }))}
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
              placeholder="Avatar image URL"
            />
            <button onClick={submitProfile} className="w-full rounded-xl bg-emerald-500 py-2 text-sm font-black text-white hover:bg-emerald-600">
              Save profile
            </button>
          </div>
        </div>
      )}

      <div className="p-4">
        <div className="flex items-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
          <Search size={18} className="text-zinc-400" />
          <input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            className="w-full bg-transparent text-sm outline-none placeholder:text-zinc-400"
            placeholder={groupMode ? "Search users to add group members" : "Search users or chats"}
          />
        </div>
      </div>

      <div className="mb-3 grid grid-cols-3 gap-2 px-4">
        <button onClick={() => onFilterChange("chats")} className={filterButtonClass(chatFilter === "chats")}> 
          <MessageCircle className="mx-auto mb-1" size={16} /> Chats
        </button>
        <button onClick={() => onFilterChange("groups")} className={filterButtonClass(chatFilter === "groups")}> 
          <Users className="mx-auto mb-1" size={16} /> Groups
        </button>
        <button onClick={() => onFilterChange("archive")} className={filterButtonClass(chatFilter === "archive")}> 
          <Archive className="mx-auto mb-1" size={16} /> Archive
        </button>
      </div>

      {groupMode && (
        <div className="mx-4 mb-3 rounded-3xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/25">
          <div className="mb-2 flex items-center gap-2 text-sm font-black text-emerald-700 dark:text-emerald-300">
            <UserPlus size={16} /> Create group chat
          </div>
          <input
            value={groupTitle}
            onChange={(event) => setGroupTitle(event.target.value)}
            className="mb-2 w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-emerald-900 dark:bg-zinc-950"
            placeholder="Group name"
          />
          <div className="mb-2 flex flex-wrap gap-2">
            {selectedGroupUsers.map((user) => (
              <button
                key={user.id}
                onClick={() => onRemoveGroupUser(user.id)}
                className="rounded-full bg-emerald-500 px-3 py-1 text-xs font-black text-white"
              >
                {user.name} ×
              </button>
            ))}
          </div>
          <button
            onClick={submitGroup}
            disabled={!groupTitle.trim() || selectedGroupUsers.length === 0}
            className="w-full rounded-xl bg-zinc-950 py-2 text-xs font-black text-white disabled:cursor-not-allowed disabled:opacity-40 dark:bg-emerald-500 dark:text-zinc-950"
          >
            Create Group
          </button>
        </div>
      )}

      {search.trim() ? (
        <div className="flex-1 overflow-y-auto px-3 pb-4">
          <p className="mb-2 px-2 text-xs font-bold uppercase tracking-wide text-zinc-400">User search</p>
          {searchResults.length === 0 && <p className="px-2 text-sm text-zinc-400">No users found</p>}
          {searchResults.map((user) => {
            const selected = selectedGroupUsers.some((item) => item.id === user.id);
            return (
              <button
                key={user.id}
                onClick={() => (groupMode ? onAddGroupUser(user) : onStartDirectChat(user.id))}
                className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left transition hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
              >
                <Avatar name={user.name} image={user.avatarUrl} online={user.isOnline} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold text-zinc-900 dark:text-white">{user.name}</p>
                  <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{user.email}</p>
                </div>
                {groupMode && selected && <Check size={18} className="text-emerald-500" />}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-3 pb-4">
          {chats.length === 0 && <p className="px-2 pt-4 text-sm text-zinc-400">Search a user and start your first chat.</p>}

          {chats.map((chat) => {
            const display = getChatDisplay(chat, currentUser.id);
            const myMember = chat.members.find((member) => member.userId === currentUser.id);
            const isActive = selectedChatId === chat.id;

            return (
              <div
                key={chat.id}
                className={`group mb-1 flex w-full items-center gap-2 rounded-2xl px-3 py-3 transition ${
                  isActive ? "bg-emerald-500 text-white shadow-lg shadow-emerald-500/20" : "hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                }`}
              >
                <button onClick={() => onSelectChat(chat)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                  <Avatar name={display.title} image={display.image} online={display.subtitle === "Online"} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className={`truncate font-bold ${isActive ? "text-white" : "text-zinc-900 dark:text-white"}`}>{display.title}</p>
                      {myMember?.isPinned && <Pin size={13} />}
                    </div>
                    <p className={`truncate text-xs ${isActive ? "text-white/75" : "text-zinc-500 dark:text-zinc-400"}`}>
                      {chat.latestMessage?.deletedForEveryone ? "This message was deleted" : chat.latestMessage?.content || display.subtitle}
                    </p>
                  </div>
                  {!!myMember?.unreadCount && (
                    <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-emerald-400 px-2 text-xs font-black text-zinc-950">
                      {myMember.unreadCount}
                    </span>
                  )}
                </button>
                <div className="flex flex-col gap-1 opacity-100 lg:opacity-0 lg:transition lg:group-hover:opacity-100">
                  <button onClick={() => onTogglePin(chat)} className={`rounded-full p-1 ${isActive ? "hover:bg-white/20" : "hover:bg-zinc-100 dark:hover:bg-zinc-900"}`} title="Pin/unpin">
                    <Pin size={14} />
                  </button>
                  <button onClick={() => onToggleArchive(chat)} className={`rounded-full p-1 ${isActive ? "hover:bg-white/20" : "hover:bg-zinc-100 dark:hover:bg-zinc-900"}`} title="Archive/unarchive">
                    <Archive size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
