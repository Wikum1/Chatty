"use client";

import { useMemo, useRef } from "react";
import { Archive, ArchiveRestore, Bell, Bot, ContactRound, MessageCircle, Phone, Pin, PinOff, Search, Sparkles, SquarePen, Star, Users, X } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Brand } from "@/components/common/Brand";
import { EmptyState, ListSkeleton } from "@/components/common/Feedback";
import { ThemeToggle, useTheme } from "@/contexts/ThemeContext";
import { getChatDisplay, messagePreview } from "@/lib/chat";
import type { Chat, User } from "@/lib/types";
import { usePeopleSearch } from "./usePeopleSearch";

export type ChatFilter = "chats" | "groups" | "archive";

const views = [
  { id: "chats", label: "Chats", icon: MessageCircle },
  { id: "groups", label: "Groups", icon: Users },
  { id: "archive", label: "Archive", icon: Archive }
] as const;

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
  const { t } = useTheme();
  return (
    <nav className="workspace-rail" aria-label={t("Chatty navigation")}>
      <div className="rail-brand" aria-label="Chatty"><Brand markOnly /></div>
      <div className="rail-links">
        {views.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" className="rail-link" aria-pressed={!folderOpen && filter === id}
            onClick={() => onFilterChange(id)}>
            <Icon size={20} strokeWidth={1.8} /><span>{t(label)}</span>
          </button>
        ))}
        <button type="button" className="rail-link" onClick={onStarred} aria-label={t("Starred messages")} title={t("Starred messages")}>
          <Star size={19} /><span>{t("Stars")}</span>
        </button>
        <button type="button" className="rail-link notification-nav" onClick={onNotifications}
          aria-label={unread > 0 ? t("Notifications, {count} unread", { count: unread }) : t("Notifications")} title={t("Notifications")}>
          <Bell size={19} /><span>{t("Alerts")}</span>
          {unread > 0 && <span className="notification-dot" aria-hidden="true" />}
        </button>
        <button type="button" className="rail-link" onClick={onStories} aria-label={t("Status and stories")} title={t("Status and stories")}>
          <Sparkles size={19} /><span>{t("Stories")}</span>
        </button>
        <button type="button" className="rail-link notification-nav" onClick={onCalls}
          aria-label={missedCalls ? t("Call history, {count} missed", { count: missedCalls }) : t("Call history")} title={t("Call history")}>
          <Phone size={19} /><span>{t("Calls")}</span>
          {missedCalls > 0 && <span className="notification-dot" aria-hidden="true" />}
        </button>
        <button type="button" className="rail-link" onClick={onAssistant} aria-label={t("AI Assistant")} title={t("AI Assistant")}>
          <Bot size={19} /><span>AI</span>
        </button>
        <button type="button" className="rail-link" onClick={onContacts} aria-label={t("Contacts")} title={t("Contacts")}>
          <ContactRound size={19} /><span>{t("People")}</span>
        </button>
      </div>
      <div className="rail-account">
        <ThemeToggle />
        <button className="rail-profile icon-button" type="button" onClick={onSettings} aria-label={t("Profile and settings")} title={t("Profile and settings")}>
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
  const { t, language } = useTheme();
  const input = useRef<HTMLInputElement>(null);
  const people = usePeopleSearch(folderName ? "" : search);
  const query = search.trim().toLocaleLowerCase();
  const matching = query ? chats.filter((chat) => getChatDisplay(chat, currentUser.id, language).title.toLocaleLowerCase().includes(query)) : chats;
  const heading = folderName ?? t(chatFilter === "chats" ? "Chats" : chatFilter === "groups" ? "Groups" : "Archive");
  const dateFormats = useMemo(() => {
    const locale = language === "en" ? undefined : language;
    return { time: new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }),
      day: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }) };
  }, [language]);
  function previewTime(value: string) {
    const date = new Date(value);
    return (date.toDateString() === new Date().toDateString() ? dateFormats.time : dateFormats.day).format(date);
  }

  return (
    <aside className="workspace-sidebar" aria-labelledby="sidebar-title">
      <header className="sidebar-heading">
        <div><span className="mobile-brand"><Brand /></span><h1 id="sidebar-title">{heading}</h1></div>
        <button type="button" className="btn-primary sidebar-create" aria-label={t("Create group")} title={t("Create group")} onClick={onCreateGroup}>
          <SquarePen size={17} /><span>{t("New group")}</span>
        </button>
      </header>
      <div className="sidebar-shortcuts">
        <button className="btn-secondary" type="button" onClick={onFolders}>{t("Folders")}</button>
        {folderName && <button className="btn-secondary" type="button" onClick={onClearFolder}>{t("Close folder")}</button>}
        {!folderName && chatFilter === "groups" && <button className="btn-secondary" type="button" onClick={onCommunities}>{t("Communities")}</button>}
      </div>
      <div className="sidebar-search search-field">
        <Search size={17} aria-hidden="true" />
        <input ref={input} type="search" aria-label={t(folderName ? "Search folder" : "Search people and chats")}
          placeholder={t(folderName ? "Search folder" : "Search people or chats")} value={search} maxLength={191}
          onChange={(event) => onSearchChange(event.target.value)} />
        {search && <button type="button" className="icon-button" aria-label={t("Clear search")} onClick={() => { onSearchChange(""); input.current?.focus(); }}><X size={16} /></button>}
      </div>
      <div className="sidebar-scroll">
        {query && matching.length > 0 && <h2 className="list-label">{t("Matching conversations")}</h2>}
        {loading && <ListSkeleton />}
        {error && <EmptyState icon={MessageCircle} title={t("Couldn’t load chats")} description={error}>
          <button className="btn-secondary" type="button" onClick={onRetry}>{t("Try again")}</button>
        </EmptyState>}
        {matching.map((chat) => {
          const display = getChatDisplay(chat, currentUser.id, language);
          const membership = chat.members.find((member) => member.userId === currentUser.id);
          const active = selectedChatId === chat.id;
          const unread = membership?.unreadCount ?? 0;
          const PinIcon = membership?.isPinned ? PinOff : Pin;
          const ArchiveIcon = membership?.isArchived ? ArchiveRestore : Archive;
          const pinLabel = t(membership?.isPinned ? "Unpin" : "Pin");
          const archiveLabel = t(membership?.isArchived ? "Unarchive" : "Archive");
          return (
            <div className="conversation-row" data-active={active} key={chat.id}>
              <button type="button" className="conversation-select" aria-current={active ? "true" : undefined} onClick={() => onSelectChat(chat)}>
                <Avatar name={display.title} image={display.image} online={display.online} />
                <div className="conversation-summary">
                  <div><strong>{display.title}</strong>
                    {chat.latestMessage && <time dateTime={chat.latestMessage.createdAt}>{previewTime(chat.latestMessage.createdAt)}</time>}
                  </div>
                  <div><span className="conversation-preview">{messagePreview(chat.latestMessage, language) || display.subtitle}</span>
                    {membership?.isPinned && <Pin size={12} className="muted" aria-label={t("Pinned")} />}
                    {unread > 0 && <span className="unread-count" aria-label={t("{count} unread messages", { count: unread })}>{unread > 99 ? "99+" : unread}</span>}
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
          <EmptyState title={t(folderName ? "This folder is empty" : chatFilter === "archive" ? "Your archive is empty" : chatFilter === "groups" ? "No group chats yet" : "No chats yet")}
            icon={chatFilter === "archive" ? Archive : chatFilter === "groups" ? Users : MessageCircle}
            description={t(folderName ? "Choose conversations from Folders." : chatFilter === "archive" ? "Archived conversations appear here." : chatFilter === "groups" ? "Create a group to bring people together." : "Search for someone to start a conversation.")} />
        )}
        {query && folderName && !matching.length && <p className="sidebar-note">{t("No chats match your search.")}</p>}
        {query && !folderName && <>
          <h2 className="list-label">{t("People")}</h2>
          {people.busy && <ListSkeleton rows={2} label={t("Searching people")} />}
          {people.error && <p className="form-error mx-2" role="alert">{people.error}</p>}
          {!people.busy && !people.error && !people.users.length && <p className="sidebar-note">{t("No people found for “{query}”.", { query: search.trim() })}</p>}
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
