"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiRequestError, apiFetch, getSessionId, type UploadKind } from "@/lib/api";
import { OfflineUnlock } from "./OfflineUnlock";
import { Dialog } from "@/components/common/Dialog";
import { forgetChat, offlineEnabled, rememberChats, restoreChats } from "@/lib/offline-store";
import type { Chat, ChatPreferences, Message, User } from "@/lib/types";
import { useAuth } from "@/contexts/AuthContext";
import { useSocket } from "@/contexts/SocketContext";
import { useToast } from "@/contexts/ToastContext";
import { useTheme } from "@/contexts/ThemeContext";
import { WorkspaceSkeleton } from "@/components/common/Feedback";
import { CallPanel } from "./CallPanel";
import { useCalling } from "./useCalling";
import { GroupCallLauncher, GroupCallPanel, useGroupCalling } from "./GroupCallPanel";
import { CallHistoryDialog, useMissedCalls } from "./CallHistoryDialog";
import { ChatSidebar, WorkspaceNav, type ChatFilter } from "./ChatSidebar";
import { ChatWindow } from "./ChatWindow";
import { AiAssistantDialog } from "./AiDialogs";
import { AiMediaDialog } from "./AiMediaDialog";
import { ContactsDialog } from "./ContactsDialog";
import { CommunitiesDialog } from "./CommunitiesDialog";
import { ChatFoldersDialog, useChatFolders } from "./ChatFoldersDialog";
import { ChatBackupsDialog } from "./ChatBackupsDialog";
import { contactQuery, readContactLink } from "@/lib/contact-link";
import { lookupCallWhenConnected, notificationQuery, readNotificationLink } from "@/lib/notification-link";
import { syncPushDevice } from "@/lib/push-device";
import { ConversationDetails, GroupDialog, ProfileDialog, type ProfileFields } from "./WorkspaceDialogs";
import { useChatDraft } from "./useChatDraft";
import { useChatTimeline } from "./useChatTimeline";
import { useMessageOutbox } from "./useMessageOutbox";
import { StarredDialog, type ConversationTab } from "./AdvancedDialogs";
import { AccountSettings, NotificationCenter, StoriesDialog } from "./AccountDialogs";
import { useNotifications } from "./useNotifications";
import { useServiceStatus } from "./useServiceStatus";

function getChatSortTime(chat: Chat) {
  return new Date(chat.latestMessage?.createdAt || chat.updatedAt || chat.createdAt).getTime();
}

export function ChatLayout() {
  const { user } = useAuth();
  return <AccountWorkspace key={user?.id ?? "signed-out"} />;
}

function AccountWorkspace() {
  const router = useRouter();
  const { user, token, isLoading, logout, setUser, offlineSession, offlineHistory, offlineUnlocked,
    offlineAvailable, legacyPending, recoveryNotice } = useAuth();
  const userId = user?.id;
  const { socket } = useSocket();
  const { t } = useTheme();
  const { status: serviceStatus, adminAccess } = useServiceStatus(user?.id, socket);
  const notify = useToast();
  useEffect(() => {
    function showAlert() { notify("Your account just signed in from an unfamiliar browser. Check Sessions if this wasn’t you."); }
    socket?.on("account:login-alert", showAlert);
    return () => { socket?.off("account:login-alert", showAlert); };
  }, [socket, notify]);
  const setError = useCallback((message: string) => notify(message, "error"), [notify]);

  const [chats, setChats] = useState<Chat[]>([]);
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [listError, setListError] = useState("");
  const [selectedChat, setSelectedChat] = useState<Chat | null>(null);
  const [search, setSearch] = useState("");
  const [typingText, setTypingText] = useState("");
  const [chatFilter, setChatFilter] = useState<ChatFilter>("chats");
  const [dialog, setDialog] = useState<"profile" | "account" | "group" | "details" | "stars" | "notifications" | "stories" | "calls" |
    "assistant" | "ai-media" | "contacts" | "communities" | "folders" | "backups" | "outbox" | null>(null);
  const [assistantDraft, setAssistantDraft] = useState("");
  const [folderId, setFolderId] = useState<number | null>(null);
  const [contactLink, setContactLink] = useState<ReturnType<typeof readContactLink>>(null);
  const [initialTab, setInitialTab] = useState<ConversationTab>("about");
  const [chatPreferences, setChatPreferences] = useState<{ id: number; value: ChatPreferences } | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatsReloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatRequestRef = useRef(0);
  const latestLiveChats = useRef<{ token: string; chats: Chat[] } | null>(null);
  const lastTypingAt = useRef(0);
  const pendingDrafts = useRef(new Set<number>());
  const viewedChatRef = useRef<number | undefined>(undefined);
  const pendingNotificationRef = useRef<ReturnType<typeof readNotificationLink>>(null);
  const [pendingGroupCall, setPendingGroupCall] = useState<{ chatId: number; token: string } | null>(null);
  const selectedChatId = selectedChat?.id;
  const preferences = chatPreferences?.id === selectedChatId ? chatPreferences?.value ?? null : null;
  const notifications = useNotifications(user?.id, socket, chats, selectedChatId);
  const folderDirectory = useChatFolders(user?.id);
  const folder = folderDirectory.folders.find((entry) => entry.id === folderId);
  const { view: call, session: calling } = useCalling(socket, user?.id);
  const { current: groupCall, invite: groupInvite, groupSession } = useGroupCalling(socket, user?.id);
  const [callLauncher, setCallLauncher] = useState<number | null>(null);
  const launchChat = chats.find((item) => item.id === callLauncher);
  const missedCalls = useMissedCalls(socket, user?.id);
  const peer = call && chats.find((chat) => chat.id === call.chatId)?.members.find((member) => member.userId === call.peerId)?.user;

  useEffect(() => {
    if (!selectedChatId || !token) return;
    const controller = new AbortController();
    void apiFetch<ChatPreferences>("/chats/" + selectedChatId + "/preferences", {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
    }).then((value) => {
      if (!controller.signal.aborted) setChatPreferences({ id: selectedChatId, value });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load chat preferences.");
    });
    return () => controller.abort();
  }, [selectedChatId, token, setError]);

  useEffect(() => {
    if (isLoading) return;
    const link = readContactLink(window.location.search);
    const notice = readNotificationLink(window.location.search);
    if (!user && !offlineAvailable) router.replace("/login" + (notificationQuery(window.location.search) || contactQuery(link)));
    else if (user && (link || notice)) {
      if (notice) pendingNotificationRef.current = notice;
      if (link) {
        setContactLink(link);
        setDialog("contacts");
      }
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }, [isLoading, user, router, offlineAvailable]);

  useEffect(() => {
    if (!userId || !token || offlineSession) return;
    const controller = new AbortController();
    const sync = () => {
      void syncPushDevice(userId, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])).catch(() => {});
    };
    const onWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === "CHATTY_PUSH_SUBSCRIPTION_CHANGED") sync();
    };
    sync();
    socket?.on("connect", sync);
    window.addEventListener("online", sync);
    navigator.serviceWorker?.addEventListener("message", onWorkerMessage);
    navigator.serviceWorker?.addEventListener("controllerchange", sync);
    return () => {
      controller.abort();
      socket?.off("connect", sync);
      window.removeEventListener("online", sync);
      navigator.serviceWorker?.removeEventListener("message", onWorkerMessage);
      navigator.serviceWorker?.removeEventListener("controllerchange", sync);
    };
  }, [userId, token, offlineSession, socket]);

  const loadChats = useCallback(async () => {
    const session = getSessionId();
    if (!session) return;
    const requestId = ++chatRequestRef.current;
    const owner = user?.id;
    let list: Chat[];
    try {
      if (!navigator.onLine) throw new Error("Offline");
      const { chats } = await apiFetch<{ chats: Chat[] }>("/chats", { signal: AbortSignal.timeout(8000) });
      if (chatRequestRef.current !== requestId || getSessionId() !== session) return;
      latestLiveChats.current = { token: session, chats };
      if (owner && offlineEnabled(owner)) void rememberChats({ id: owner, token: session }, chats).catch(() => {});
      list = chats;
    } catch (cause) {
      if (chatRequestRef.current !== requestId || getSessionId() !== session) return;
      if (!owner || !offlineEnabled(owner) || (cause instanceof ApiRequestError && cause.status < 500)) throw cause;
      list = await restoreChats({ id: owner, token: session });
      if (!list.length && latestLiveChats.current?.token === session) list = latestLiveChats.current.chats;
    }
    if (chatRequestRef.current !== requestId || getSessionId() !== session) return;
    setChats(list);
    setListStatus("ready");
    const selectedId = viewedChatRef.current;
    if (selectedId !== undefined) {
      const selected = list.find((chat) => chat.id === selectedId) ?? null;
      if (!selected) viewedChatRef.current = undefined;
      setSelectedChat(selected);
    }
    return list;
  }, [user?.id]);

  useEffect(() => {
    const known = latestLiveChats.current;
    if (offlineHistory && user?.id && token && known?.token === token) {
      void rememberChats({ id: user.id, token }, known.chats).catch(() => {});
    }
  }, [offlineHistory, user?.id, token]);

  const scheduleLoadChats = useCallback(
    (delay = 250) => {
      if (chatsReloadTimeoutRef.current) clearTimeout(chatsReloadTimeoutRef.current);
      chatsReloadTimeoutRef.current = setTimeout(() => {
        chatsReloadTimeoutRef.current = null;
        void loadChats().catch(() => {});
      }, delay);
    },
    [loadChats]
  );

  const selectChat = useCallback((chat: Chat) => {
    viewedChatRef.current = chat.id;
    setSelectedChat(chat);
    setDialog((current) => current === "details" ? null : current);
    setTypingText("");
  }, []);

  const closeChat = useCallback(() => {
    viewedChatRef.current = undefined;
    setSelectedChat(null);
    setDialog((current) => current === "details" ? null : current);
    setTypingText("");
  }, []);

  const handleAccessLost = useCallback((chatId: number) => {
    chatRequestRef.current++;
    setChats((current) => current.filter((chat) => chat.id !== chatId));
    if (userId && token) {
      const owner = userId;
      const known = latestLiveChats.current;
      if (known?.token === token) {
        known.chats = known.chats.filter((chat) => chat.id !== chatId);
        void rememberChats({ id: owner, token }, known.chats).catch(() => {});
      }
      void forgetChat(owner, chatId).catch(() => {});
    }
    if (viewedChatRef.current === chatId) closeChat();
    scheduleLoadChats();
  }, [closeChat, scheduleLoadChats, userId, token]);

  useEffect(() => {
    if (offlineSession && !offlineHistory) { setChats([]); closeChat(); }
  }, [offlineHistory, offlineSession, closeChat]);

  const { messages, applyMessages, hasOlder, loadingOlder, loadingHistory, historyError,
    usingSavedHistory, retryHistory, loadOlder, reportVisible, getLatestMessage } = useChatTimeline({
    chatId: selectedChatId, socket, userId: user?.id, token, offlineHistory, onError: setError,
    onChatsChanged: scheduleLoadChats, onAccessLost: handleAccessLost
  });
  const draft = useChatDraft(user?.id, selectedChatId, token, offlineUnlocked, setError);
  const onAccepted = useCallback((message: Message) => {
    applyMessages([message]);
    scheduleLoadChats();
  }, [applyMessages, scheduleLoadChats]);
  const outbox = useMessageOutbox(user?.id, token, offlineUnlocked, offlineSession, onAccepted, setError);
  const pendingMessages = outbox.pending.filter((message) => message.chatId === selectedChatId &&
    !messages.some((saved) => saved.clientMessageId === message.id && saved.senderId === user?.id));

  useEffect(() => {
    return () => {
      if (chatsReloadTimeoutRef.current) clearTimeout(chatsReloadTimeoutRef.current);
    };
  }, []);

  const reloadChatList = useCallback(() => {
    setListStatus("loading");
    void loadChats().catch((error: unknown) => {
      setListStatus((status) => status === "ready" ? status : "error");
      setListError(error instanceof Error ? error.message : "Please try again.");
    });
  }, [loadChats]);

  useEffect(() => {
    if (user?.id) reloadChatList();
  }, [user?.id, reloadChatList]);

  useEffect(() => {
    lastTypingAt.current = 0;
    return () => {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      if (socket?.connected && selectedChatId) socket.volatile.emit("stop_typing", { chatId: selectedChatId });
    };
  }, [socket, selectedChatId]);

  useEffect(() => {
    const typers = new Map<number, ReturnType<typeof setTimeout>>();
    const updateChat = () => scheduleLoadChats();
    const reconnect = () => scheduleLoadChats(0);
    const handleChatRemoved = ({ chatId }: { chatId: number }) => handleAccessLost(chatId);

    function stop(userId: number) {
      const timer = typers.get(userId);
      if (timer) clearTimeout(timer);
      typers.delete(userId);
      setTypingText(typers.size ? "typing..." : "");
    }

    function handleTyping(payload: { chatId: number; userId: number }) {
      if (payload.chatId === viewedChatRef.current && payload.userId !== user?.id) {
        stop(payload.userId);
        typers.set(payload.userId, setTimeout(() => stop(payload.userId), 5000));
        setTypingText("typing...");
      }
    }

    function handleStopTyping(payload: { chatId: number; userId: number }) {
      if (payload.chatId === viewedChatRef.current) stop(payload.userId);
    }

    function refreshOnline() {
      scheduleLoadChats(500);
    }

    socket?.on("connect", reconnect);
    socket?.on("message_edited", updateChat);
    socket?.on("message_deleted", updateChat);
    socket?.on("chat_updated", updateChat);
    socket?.on("chat_removed", handleChatRemoved);
    socket?.on("typing", handleTyping);
    socket?.on("stop_typing", handleStopTyping);
    socket?.on("user_online", refreshOnline);
    socket?.on("user_offline", refreshOnline);
    socket?.on("presence_changed", refreshOnline);
    window.addEventListener("online", reconnect);

    return () => {
      for (const timer of typers.values()) clearTimeout(timer);
      socket?.off("connect", reconnect);
      socket?.off("message_edited", updateChat);
      socket?.off("message_deleted", updateChat);
      socket?.off("chat_updated", updateChat);
      socket?.off("chat_removed", handleChatRemoved);
      socket?.off("typing", handleTyping);
      socket?.off("stop_typing", handleStopTyping);
      socket?.off("user_online", refreshOnline);
      socket?.off("user_offline", refreshOnline);
      socket?.off("presence_changed", refreshOnline);
      window.removeEventListener("online", reconnect);
    };
  }, [socket, selectedChatId, user?.id, scheduleLoadChats, handleAccessLost]);

  async function startDirectChat(userId: number) {
    try {
      const data = await apiFetch<{ chat: Chat }>("/chats/direct", {
        method: "POST",
        body: JSON.stringify({ userId })
      });

      setChats((current) => [data.chat, ...current.filter((chat) => chat.id !== data.chat.id)]);
      setSearch("");
      selectChat(data.chat);
      setChatFilter("chats");
      setFolderId(null);
      scheduleLoadChats();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start chat");
    }
  }

  async function createGroup(title: string, memberIds: number[]) {
    const data = await apiFetch<{ chat: Chat }>("/chats/group", {
      method: "POST",
      body: JSON.stringify({ title, memberIds })
    });
    setSearch("");
    setChats((current) => [data.chat, ...current.filter((chat) => chat.id !== data.chat.id)]);
    selectChat(data.chat);
    setChatFilter("groups");
    setFolderId(null);
    scheduleLoadChats();
    notify("Group created", "success");
  }

  function handleTextChange(value: string) {
    draft.change(value);

    if (!socket?.connected || !selectedChat) return;

    if (Date.now() - lastTypingAt.current > 2000) {
      socket.volatile.emit("typing", { chatId: selectedChat.id });
      lastTypingAt.current = Date.now();
    }

    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      if (socket.connected) socket.volatile.emit("stop_typing", { chatId: selectedChat.id });
      lastTypingAt.current = 0;
    }, 700);
  }

  async function sendMessage() {
    const original = draft.text;
    const content = original.trim();
    const chatId = selectedChat?.id;
    if (!chatId || !content || pendingDrafts.current.has(chatId)) return;
    pendingDrafts.current.add(chatId);
    try {
      if (await outbox.enqueue({ chatId, content })) {
        draft.clearIfUnchanged(original);
        if (socket?.connected) socket.volatile.emit("stop_typing", { chatId });
      }
    } finally {
      pendingDrafts.current.delete(chatId);
    }
  }

  async function uploadAndSendFile(file: File, kind: UploadKind, optimize = false) {
    const chatId = selectedChat?.id;
    if (!chatId) return false;
    const media = optimize ? await import("@/lib/media-compression").then(({ optimizeChatMedia }) => optimizeChatMedia(file)).catch(() => file) : file;
    return outbox.enqueue({ chatId, content: kind === "voice" ? "Voice message" : media.name, file: media, kind });
  }

  function sendStickerAsset(sticker: { label: string; attachmentId: string }) {
    return selectedChat ? outbox.enqueue({ chatId: selectedChat.id, content: JSON.stringify({ kind: "image-sticker", label: sticker.label }),
      type: "IMAGE", attachmentId: sticker.attachmentId }) : Promise.resolve(false);
  }

  function sendStructuredMessage(content: Record<string, unknown>) {
    return selectedChat ? outbox.enqueue({ chatId: selectedChat.id, content: JSON.stringify(content) }) : Promise.resolve(false);
  }

  async function editMessage(messageId: number, content: string) {
    if (!content.trim()) return;
    try {
      const { message } = await apiFetch<{ message: Message }>(`/messages/${messageId}`, {
        method: "PUT", body: JSON.stringify({ content: content.trim() })
      });
      onAccepted(message);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Message could not be edited");
    }
  }

  async function deleteMessage(messageId: number) {
    try {
      const { message } = await apiFetch<{ message: Message }>(`/messages/${messageId}/everyone`, { method: "DELETE" });
      onAccepted(message);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Message could not be deleted");
    }
  }

  async function reactToMessage(messageId: number, emoji: string) {
    try {
      const { message } = await apiFetch<{ message: Message }>(`/messages/${messageId}/reactions`, {
        method: "POST",
        body: JSON.stringify({ emoji })
      });
      applyMessages([message]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reaction failed");
    }
  }

  async function togglePin(chat: Chat) {
    await changeChatFlag(chat, "pin");
  }

  async function toggleArchive(chat: Chat) {
    await changeChatFlag(chat, "archive");
  }

  async function changeChatFlag(chat: Chat, flag: "pin" | "archive") {
    const myMember = chat.members.find((member) => member.userId === user?.id);
    try {
      await apiFetch(`/chats/${chat.id}/${flag}`, {
        method: "PATCH",
        body: JSON.stringify(flag === "pin" ? { isPinned: !myMember?.isPinned } : { isArchived: !myMember?.isArchived })
      });
      if (flag === "archive" && viewedChatRef.current === chat.id) closeChat();
      await loadChats();
      if (flag === "archive") notify(myMember?.isArchived ? "Conversation restored" : "Conversation archived", "success");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the conversation.");
    }
  }

  async function blockSelectedUser() {
    if (!selectedChat || !user || selectedChat.type !== "DIRECT") return;
    const otherMember = selectedChat.members.find((member) => member.userId !== user.id);
    if (!otherMember) return;
    try {
      await apiFetch(`/users/block/${otherMember.userId}`, { method: "POST" });
      notify(`${otherMember.user.name} blocked`, "success");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not block the contact.");
    }
  }

  async function updateProfile(data: ProfileFields) {
    const response = await apiFetch<{ user: User }>("/users/profile", {
      method: "PATCH",
      body: JSON.stringify(data)
    });
    setUser(response.user);
    notify("Profile saved", "success");
  }

  const filteredChats = useMemo(() => {
    if (!user) return [];
    return [...chats]
      .filter((chat) => {
        if (folder) return folder.chatIds.includes(chat.id);
        const myMember = chat.members.find((member) => member.userId === user.id);
        if (chatFilter === "archive") return !!myMember?.isArchived;
        if (chatFilter === "groups") return chat.type === "GROUP" && !myMember?.isArchived;
        return chat.type === "DIRECT" && !myMember?.isArchived;
      })
      .sort((a, b) => {
        const aPinned = a.members.find((member) => member.userId === user.id)?.isPinned ? 1 : 0;
        const bPinned = b.members.find((member) => member.userId === user.id)?.isPinned ? 1 : 0;
        if (bPinned !== aPinned) return bPinned - aPinned;
        return getChatSortTime(b) - getChatSortTime(a);
      });
  }, [chats, user, chatFilter, folder]);

  const openChat = useCallback((chatId: number, list: Chat[]) => {
    const chat = list.find((item) => item.id === chatId);
    if (!chat || !user) {
      setError("This conversation is no longer available.");
      scheduleLoadChats();
      return;
    }
    const member = chat.members.find((item) => item.userId === user.id);
    setChatFilter(member?.isArchived ? "archive" : chat.type === "GROUP" ? "groups" : "chats");
    setFolderId(null);
    setSearch("");
    setDialog(null);
    selectChat(chat);
  }, [user, setError, scheduleLoadChats, selectChat]);

  useEffect(() => {
    if (isLoading || !user || listStatus !== "ready" || !pendingNotificationRef.current) return;
    const notice = pendingNotificationRef.current;
    pendingNotificationRef.current = null;
    openChat(notice.chatId, chats);
    const target = chats.find((item) => item.id === notice.chatId);
    setPendingGroupCall(notice.via === "call" && target?.type === "GROUP" && token ? { chatId: target.id, token } : null);
  }, [isLoading, user, token, listStatus, chats, openChat]);

  useEffect(() => {
    if (!pendingGroupCall) return;
    const { chatId, token: linkedToken } = pendingGroupCall;
    if (linkedToken !== token || selectedChatId !== chatId || call || groupCall) {
      setPendingGroupCall(null);
      return;
    }
    const session = groupSession.current;
    if (!socket || !session) return;
    return lookupCallWhenConnected(socket, () => session.lookup(chatId), (active) => {
      setPendingGroupCall((current) => current === pendingGroupCall ? null : current);
      if (active && viewedChatRef.current === chatId && getSessionId() === linkedToken) setCallLauncher(chatId);
    });
  }, [pendingGroupCall, token, selectedChatId, socket, groupSession, call, groupCall]);

  if (!isLoading && !user && offlineAvailable) {
    return <main className="auth-shell"><div className="auth-content"><h1>Open saved conversations</h1><OfflineUnlock /></div></main>;
  }
  if (isLoading || !user) return <WorkspaceSkeleton />;

  function openDialogChat(chatId: number, list = chats) {
    openChat(chatId, list);
  }

  function openDetails(tab: ConversationTab) {
    setInitialTab(tab);
    setDialog("details");
  }

  const unsavedDraft = Boolean(draft.text && !offlineUnlocked);
  const showNotice = Boolean(offlineSession || serviceStatus?.maintenance || serviceStatus?.announcement ||
    legacyPending || recoveryNotice || unsavedDraft || outbox.pending.length);
  return (
    <main className="workspace" data-service-notice={showNotice}>
      {showNotice && <div className="service-notice" role="status">
        {offlineSession && <strong>{t("Offline. Showing saved conversations.")}</strong>}
        {serviceStatus?.maintenance && <strong>{t("Maintenance in progress")}</strong>}
        {serviceStatus?.announcement && <span dir="auto">{serviceStatus.announcement}</span>}
        {legacyPending && <button className="btn-secondary" type="button" onClick={() => setDialog("profile")}>Recover drafts and unsent messages</button>}
        {unsavedDraft && <button className="btn-secondary" type="button" onClick={() => setDialog("profile")}>Unlock storage to save this draft</button>}
        {outbox.pending.length > 0 && <button className="btn-secondary" type="button" onClick={() => setDialog("outbox")}>Review unsent messages</button>}
        {recoveryNotice && <span>{recoveryNotice}</span>}
      </div>}
      <div className="workspace-frame" data-conversation-open={!!selectedChat}>
        <WorkspaceNav currentUser={user} filter={chatFilter} folderOpen={!!folder}
          onFilterChange={(value) => { setChatFilter(value); setFolderId(null); }} onSettings={() => setDialog("profile")}
          onStarred={() => setDialog("stars")} onNotifications={() => setDialog("notifications")}
          onStories={() => setDialog("stories")} unread={notifications.unread}
          onCalls={() => setDialog("calls")} missedCalls={missedCalls}
          onAssistant={() => { setAssistantDraft(""); setDialog("assistant"); }} onContacts={() => setDialog("contacts")} />
          <ChatSidebar
            currentUser={user}
            chats={filteredChats}
            selectedChatId={selectedChat?.id}
            search={search}
            chatFilter={chatFilter}
            folderName={folder?.name}
            onFolders={() => setDialog("folders")}
            onClearFolder={() => setFolderId(null)}
            loading={listStatus === "loading"}
            error={listStatus === "error" ? listError : ""}
            onRetry={reloadChatList}
            onSearchChange={setSearch}
            onSelectChat={selectChat}
            onStartDirectChat={startDirectChat}
            onCreateGroup={() => setDialog("group")}
            onCommunities={() => setDialog("communities")}
            onTogglePin={togglePin}
            onToggleArchive={toggleArchive}
          />
        <ChatWindow
          key={user.id}
          currentUser={user}
          selectedChat={selectedChat}
          chats={chats}
          preferences={preferences}
          saveEditHistory={!!notifications.preferences?.saveEditHistory}
          onApplyMessages={(entries) => { applyMessages(entries); scheduleLoadChats(); }}
          messages={messages}
          text={draft.text}
          typingText={typingText}
          onTextChange={handleTextChange}
          onSend={sendMessage}
          onUploadAndSendFile={uploadAndSendFile}
          onSendStructuredMessage={sendStructuredMessage}
          onSendStickerAsset={sendStickerAsset}
          onEditMessage={editMessage}
          onDeleteMessage={deleteMessage}
          onReactToMessage={reactToMessage}
          pendingMessages={pendingMessages}
          sendingMessageId={outbox.sending}
          online={outbox.online && !offlineSession}
          hasOlder={hasOlder}
          loadingOlder={loadingOlder}
          loadingHistory={loadingHistory}
            historyError={historyError}
            usingSavedHistory={usingSavedHistory}
          onRetryHistory={retryHistory}
          onLoadOlder={loadOlder}
          onVisibleMessages={reportVisible}
          getLatestMessage={getLatestMessage}
          onRecoverMessage={outbox.recover}
          onTogglePin={selectedChat ? () => togglePin(selectedChat) : undefined}
          onToggleArchive={selectedChat ? () => toggleArchive(selectedChat) : undefined}
          onBlockUser={blockSelectedUser}
          onBackToChats={closeChat}
          onOpenDetails={() => openDetails("about")}
          onOpenBackups={() => setDialog("backups")}
          onOpenPins={() => openDetails("pins")}
          callBusy={!!call || !!groupCall}
          onStartGroupCall={() => { if (selectedChat) setCallLauncher(selectedChat.id); }}
          onStartCall={(mode) => {
            if (!selectedChat || selectedChat.type !== "DIRECT") return;
            const peer = selectedChat.members.find((member) => member.userId !== user.id);
            if (peer) void calling.current?.start(selectedChat.id, peer.userId, mode);
          }}
        />
      </div>
      {call && calling.current && <CallPanel key={call.id} call={call} session={calling.current} peer={peer || undefined} />}
      {groupCall && groupSession.current && <GroupCallPanel key={groupCall.call.id} view={groupCall}
        chat={chats.find((item) => item.id === groupCall.call.chatId)} userId={user.id} session={groupSession.current} />}
      {groupInvite && !groupCall && !call && groupSession.current && !launchChat && <aside className="call-panel group-call-invite" aria-label="Group call invitation">
        <strong>{chats.find((item) => item.id === groupInvite.chatId)?.title || "Group call"}</strong>
        <p className="muted">Incoming group {groupInvite.mode} call</p>
        <div className="feature-actions">
          <button type="button" className="btn-primary" onClick={() => setCallLauncher(groupInvite.chatId)}>View call</button>
          <button type="button" className="btn-secondary" onClick={() => void groupSession.current?.decline(groupInvite.id)}>Dismiss</button>
        </div>
      </aside>}
      {launchChat && !groupCall && !call && groupSession.current && <GroupCallLauncher key={launchChat.id} chat={launchChat}
        session={groupSession.current} invite={groupInvite?.chatId === launchChat.id ? groupInvite : undefined} onClose={() => setCallLauncher(null)} />}
      {dialog === "calls" && <CallHistoryDialog user={user} onClose={() => setDialog(null)} onOpen={openDialogChat} />}
      {dialog === "assistant" && <AiAssistantDialog key={user.id} userId={user.id} initialDraft={assistantDraft}
        onMedia={() => setDialog("ai-media")} onClose={() => setDialog(null)} />}
      {dialog === "ai-media" && <AiMediaDialog onUseVoice={(value) => { setAssistantDraft(value); setDialog("assistant"); }}
        onClose={() => setDialog("assistant")} />}
      {dialog === "contacts" && <ContactsDialog initialContact={contactLink} onChat={startDirectChat}
        onClose={() => { setContactLink(null); setDialog(null); }} />}
      {dialog === "communities" && <CommunitiesDialog userId={user.id} onClose={() => setDialog(null)} onOpen={async (id) => {
        openDialogChat(id, await loadChats());
      }} />}
      {dialog === "folders" && <ChatFoldersDialog directory={folderDirectory} chats={chats} userId={user.id}
        onClose={() => setDialog(null)} onSelect={(id) => { setFolderId(id); setSearch(""); setDialog(null); }} />}
      {dialog === "backups" && <ChatBackupsDialog key={user.id} chats={chats} currentChatId={selectedChatId} user={user}
        onClose={() => setDialog(null)} />}
      {dialog === "outbox" && <Dialog title="Unsent messages" onClose={() => setDialog(null)}>
        {outbox.pending.length === 0 && <p>No unsent messages.</p>}
        {outbox.pending.map((entry) => <div key={entry.id} className="queued-message">
          <p className="whitespace-pre-wrap break-words">{entry.file?.name ?? entry.content}</p>
          <p className="muted text-sm">{entry.failure ?? (outbox.sending === entry.id ? "Sending" : "Waiting to send")}</p>
          <div className="feature-actions">
            {entry.file && <button type="button" className="btn-secondary" onClick={() => {
              const url = URL.createObjectURL(entry.file!);
              const download = document.createElement("a");
              download.href = url;
              download.download = entry.file!.name;
              download.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}>Save attachment</button>}
            {entry.failure && <button type="button" className="btn-secondary" onClick={() => void outbox.recover(entry.id, true)}>Retry</button>}
            <button type="button" className="btn-secondary" disabled={outbox.sending === entry.id} onClick={() => {
              if (window.confirm("Discard this unsent message from this device?")) void outbox.recover(entry.id, false);
            }}>Discard</button>
          </div>
        </div>)}
      </Dialog>}
      {dialog === "profile" && <ProfileDialog user={user} onSave={updateProfile} onLogout={logout}
        onClose={() => setDialog(null)} onAccountSettings={() => setDialog("account")} onBackups={() => setDialog("backups")} adminAccess={adminAccess} />}
      {dialog === "account" && <AccountSettings preferences={notifications.preferences} onSave={notifications.save} onClose={() => setDialog(null)} />}
      {dialog === "stars" && <StarredDialog chats={chats} user={user} onOpenChat={openDialogChat} onClose={() => setDialog(null)} />}
      {dialog === "notifications" && <NotificationCenter chats={chats} user={user} onOpen={openDialogChat} onClose={() => setDialog(null)} />}
      {dialog === "stories" && <StoriesDialog user={user} onClose={() => setDialog(null)} />}
      {dialog === "group" && <GroupDialog onCreate={createGroup} onClose={() => setDialog(null)} />}
      {dialog === "details" && selectedChat && <ConversationDetails key={selectedChat.id}
        chat={selectedChat} user={user} onClose={() => setDialog(null)} onRefresh={async () => { await loadChats(); }}
        onCommunities={() => setDialog("communities")}
        onLeave={() => handleAccessLost(selectedChat.id)} initialTab={initialTab} preferences={preferences}
        onPreferences={(value) => { setChatPreferences({ id: selectedChat.id, value }); scheduleLoadChats(0); }} />}
    </main>
  );
}
