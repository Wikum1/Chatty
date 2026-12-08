"use client";

import { useRef } from "react";
import { Archive, ArchiveRestore, Bell, Bot, ContactRound, MessageCircle, Phone, Pin, PinOff, Search, Sparkles, SquarePen, Star, Users, X } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Brand } from "@/components/common/Brand";
import { EmptyState, ListSkeleton } from "@/components/common/Feedback";
import { ThemeToggle } from "@/contexts/ThemeContext";
import { getChatDisplay, messagePreview } from "@/lib/chat";
import type { Chat, User } from "@/lib/types";
import { usePeopleSearch } from "./usePeopleSearch";

export type ChatFilter = "chats" | "groups" | "archive";

const views = [
  { id: "chats", label: "Chats", icon: MessageCircle },
  { id: "groups", label: "Groups", icon: Users },
  { id: "archive", label: "Archive", icon: Archive }
] as const;

const messageTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const messageDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function previewTime(value: string) {
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString() ? messageTime.format(date) : messageDay.format(date);
}

export function WorkspaceNav({ currentUser, filter, folderOpen, onFilterChange, onSettings, onStarred, onNotifications, onStories, unread, onCalls, missedCalls, onAssistant, onContacts }: {
  currentUser: User;
  filter: ChatFilter;
  folderOpen: boolean;
  onFilterChange: (filter: ChatFilter) => void;
  onSettings: () => void;
  onStarred: () => void;
  onNotifications: () => void;
  onStories: () => void;
  unread: number;
  onCalls: () => void;
  missedCalls: number;
  onAssistant: () => void;
  onContacts: () => void;
}) {
  return (
    <nav className="workspace-rail" aria-label="Chatty navigation">
      <div className="rail-brand" aria-label="Chatty"><Brand markOnly /></div>
      <div className="rail-links">
        {views.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" className="rail-link" aria-pressed={!folderOpen && filter === id}
            onClick={() => onFilterChange(id)}>
            <Icon size={20} strokeWidth={1.8} /><span>{label}</span>
          </button>
        ))}
        <button type="button" className="rail-link" onClick={onStarred} aria-label="Starred messages" title="Starred messages">
          <Star size={19} /><span>Stars</span>
        </button>
        <button type="button" className="rail-link notification-nav" onClick={onNotifications}
          aria-label={unread > 0 ? "Notifications, " + unread + " unread" : "Notifications"} title="Notifications">
          <Bell size={19} /><span>Alerts</span>
          {unread > 0 && <span className="notification-dot" aria-hidden="true" />}
        </button>
        <button type="button" className="rail-link" onClick={onStories} aria-label="Status and stories" title="Status and stories">
          <Sparkles size={19} /><span>Stories</span>
        </button>
        <button type="button" className="rail-link notification-nav" onClick={onCalls}
          aria-label={missedCalls ? "Call history, " + missedCalls + " missed" : "Call history"} title="Call history">
          <Phone size={19} /><span>Calls</span>
          {missedCalls > 0 && <span className="notification-dot" aria-hidden="true" />}
        </button>
        <button type="button" className="rail-link" onClick={onAssistant} aria-label="AI Assistant" title="AI Assistant">
          <Bot size={19} /><span>AI</span>
        </button>
        <button type="button" className="rail-link" onClick={onContacts} aria-label="Contacts" title="Contacts">
          <ContactRound size={19} /><span>People</span>
        </button>
      </div>
      <div className="rail-account">
        <ThemeToggle />
        <button className="rail-profile icon-button" type="button" onClick={onSettings} aria-label="Profile and settings" title="Profile and settings">
          <Avatar name={currentUser.name} image={currentUser.avatarUrl} size="sm" />
        </button>
      </div>
    </nav>
  );
}

type Props = {
  currentUser: User;
  chats: Chat[];
  selectedChatId?: number;
  search: string;
  chatFilter: ChatFilter;
  folderName?: string;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onSearchChange: (value: string) => void;
  onSelectChat: (chat: Chat) => void;
  onStartDirectChat: (userId: number) => void;
  onCreateGroup: () => void;
  onCommunities: () => void;
  onFolders: () => void;
  onClearFolder: () => void;
  onTogglePin: (chat: Chat) => void;
  onToggleArchive: (chat: Chat) => void;
};

export function ChatSidebar({
  currentUser, chats, selectedChatId, search, chatFilter, folderName, loading, error, onRetry,
  onSearchChange, onSelectChat, onStartDirectChat, onCreateGroup, onCommunities, onFolders, onClearFolder, onTogglePin, onToggleArchive
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const people = usePeopleSearch(folderName ? "" : search);
  const query = search.trim().toLocaleLowerCase();
  const matching = query ? chats.filter((chat) => getChatDisplay(chat, currentUser.id).title.toLocaleLowerCase().includes(query)) : chats;
  const heading = folderName ?? (chatFilter === "chats" ? "Chats" : chatFilter === "groups" ? "Groups" : "Archive");

  return (
    <aside className="workspace-sidebar" aria-labelledby="sidebar-title">
      <header className="sidebar-heading">
        <div><span className="mobile-brand"><Brand /></span><h1 id="sidebar-title">{heading}</h1></div>
        <button type="button" className="btn-primary sidebar-create" aria-label="Create group" title="Create group" onClick={onCreateGroup}>
          <SquarePen size={17} /><span>New group</span>
        </button>
      </header>
      <div className="sidebar-shortcuts">
        <button className="btn-secondary" type="button" onClick={onFolders}>Folders</button>
        {folderName && <button className="btn-secondary" type="button" onClick={onClearFolder}>Close folder</button>}
        {!folderName && chatFilter === "groups" && <button className="btn-secondary" type="button" onClick={onCommunities}>Communities</button>}
      </div>
      <div className="sidebar-search search-field">
        <Search size={17} aria-hidden="true" />
        <input ref={input} type="search" aria-label={folderName ? "Search folder" : "Search people and chats"}
          placeholder={folderName ? "Search folder" : "Search people or chats"} value={search} maxLength={191}
          onChange={(event) => onSearchChange(event.target.value)} />
        {search && <button type="button" className="icon-button" aria-label="Clear search" onClick={() => { onSearchChange(""); input.current?.focus(); }}><X size={16} /></button>}
      </div>
      <div className="sidebar-scroll">
        {query && matching.length > 0 && <h2 className="list-label">Matching conversations</h2>}
        {loading && <ListSkeleton />}
        {error && <EmptyState icon={MessageCircle} title="Couldn’t load chats" description={error}>
          <button className="btn-secondary" type="button" onClick={onRetry}>Try again</button>
        </EmptyState>}
        {matching.map((chat) => {
          const display = getChatDisplay(chat, currentUser.id);
          const membership = chat.members.find((member) => member.userId === currentUser.id);
          const active = selectedChatId === chat.id;
          const unread = membership?.unreadCount ?? 0;
          const PinIcon = membership?.isPinned ? PinOff : Pin;
          const ArchiveIcon = membership?.isArchived ? ArchiveRestore : Archive;
          const pinLabel = membership?.isPinned ? "Unpin" : "Pin";
          const archiveLabel = membership?.isArchived ? "Unarchive" : "Archive";
          return (
            <div className="conversation-row" data-active={active} key={chat.id}>
              <button type="button" className="conversation-select" aria-current={active ? "true" : undefined} onClick={() => onSelectChat(chat)}>
                <Avatar name={display.title} image={display.image} online={display.subtitle === "Online"} />
                <div className="conversation-summary">
                  <div><strong>{display.title}</strong>
                    {chat.latestMessage && <time dateTime={chat.latestMessage.createdAt}>{previewTime(chat.latestMessage.createdAt)}</time>}
                  </div>
                  <div><span className="conversation-preview">{messagePreview(chat.latestMessage) || display.subtitle}</span>
                    {membership?.isPinned && <Pin size={12} className="muted" aria-label="Pinned" />}
                    {unread > 0 && <span className="unread-count" aria-label={unread + " unread messages"}>{unread > 99 ? "99+" : unread}</span>}
                  </div>
                </div>
              </button>
              <div className="conversation-actions">
                <button type="button" className="icon-button" aria-label={pinLabel + " " + display.title} title={pinLabel} onClick={() => onTogglePin(chat)}><PinIcon size={15} /></button>
                <button type="button" className="icon-button" aria-label={archiveLabel + " " + display.title} title={archiveLabel} onClick={() => onToggleArchive(chat)}><ArchiveIcon size={15} /></button>
              </div>
            </div>
          );
        })}
        {!query && !loading && !error && !chats.length && (
          <EmptyState title={folderName ? "This folder is empty" : chatFilter === "archive" ? "Your archive is empty" : chatFilter === "groups" ? "No group chats yet" : "No chats yet"}
            icon={chatFilter === "archive" ? Archive : chatFilter === "groups" ? Users : MessageCircle}
            description={folderName ? "Choose conversations from Folders." : chatFilter === "archive" ? "Archived conversations appear here." : chatFilter === "groups" ? "Create a group to bring people together." : "Search for someone to start a conversation."} />
        )}
        {query && folderName && !matching.length && <p className="sidebar-note">No chats match your search.</p>}
        {query && !folderName && <>
          <h2 className="list-label">People</h2>
          {people.busy && <ListSkeleton rows={2} label="Searching people" />}
          {people.error && <p className="form-error mx-2" role="alert">{people.error}</p>}
          {!people.busy && !people.error && !people.users.length && <p className="sidebar-note">No people found for “{search.trim()}”.</p>}
          {people.users.map((person) => (
            <button type="button" className="person-row" key={person.id} onClick={() => onStartDirectChat(person.id)}>
              <Avatar name={person.name} image={person.avatarUrl} online={person.isOnline} size="sm" />
              <span><strong>{person.name}</strong>{person.username && <span className="muted">@{person.username}</span>}</span>
            </button>
          ))}
        </>}
      </div>
    </aside>
  );
}
