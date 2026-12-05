"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, getToken, type UploadKind } from "@/lib/api";
import type { Chat, ChatPreferences, Message, User } from "@/lib/types";
import { useAuth } from "@/contexts/AuthContext";
import { useSocket } from "@/contexts/SocketContext";
import { useToast } from "@/contexts/ToastContext";
import { WorkspaceSkeleton } from "@/components/common/Feedback";
import { CallPanel } from "./CallPanel";
import { ChatSidebar, WorkspaceNav, type ChatFilter } from "./ChatSidebar";
import { ChatWindow } from "./ChatWindow";
import { ConversationDetails, GroupDialog, ProfileDialog, type ProfileFields } from "./WorkspaceDialogs";
import { useChatDraft } from "./useChatDraft";
import { useChatTimeline } from "./useChatTimeline";
import { useMessageOutbox } from "./useMessageOutbox";
import { StarredDialog, type ConversationTab } from "./AdvancedDialogs";
import { AccountSettings, NotificationCenter, StoriesDialog } from "./AccountDialogs";
import { useNotifications } from "./useNotifications";

export type CallType = "voice" | "video";

export type CallState = {
  status: "calling" | "incoming" | "active";
  type: CallType;
  chatId: number;
  peerUser: User | null;
};

const rtcConfig: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

function getChatSortTime(chat: Chat) {
  return new Date(chat.latestMessage?.createdAt || chat.updatedAt || chat.createdAt).getTime();
}

export function ChatLayout() {
  const router = useRouter();
  const { user, token, isLoading, logout, setUser } = useAuth();
  const { socket } = useSocket();
  const notify = useToast();
  const setError = useCallback((message: string) => notify(message, "error"), [notify]);

  const [chats, setChats] = useState<Chat[]>([]);
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [listError, setListError] = useState("");
  const [selectedChat, setSelectedChat] = useState<Chat | null>(null);
  const [search, setSearch] = useState("");
  const [typingText, setTypingText] = useState("");
  const [chatFilter, setChatFilter] = useState<ChatFilter>("chats");
  const [dialog, setDialog] = useState<"profile" | "account" | "group" | "details" | "stars" | "notifications" | "stories" | null>(null);
  const [initialTab, setInitialTab] = useState<ConversationTab>("about");
  const [chatPreferences, setChatPreferences] = useState<{ id: number; value: ChatPreferences } | null>(null);
  const [callState, setCallState] = useState<CallState | null>(null);
  const [localCallStream, setLocalCallStream] = useState<MediaStream | null>(null);
  const [remoteCallStream, setRemoteCallStream] = useState<MediaStream | null>(null);
  const [callMuted, setCallMuted] = useState(false);
  const [callCameraOff, setCallCameraOff] = useState(false);
  const [callScreenSharing, setCallScreenSharing] = useState(false);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const pendingOfferRef = useRef<RTCSessionDescriptionInit | null>(null);
  const cameraVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const screenVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const chatsReloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatRequestRef = useRef(0);
  const lastTypingAt = useRef(0);
  const pendingDrafts = useRef(new Set<number>());
  const viewedChatRef = useRef<number | undefined>(undefined);
  const selectedChatId = selectedChat?.id;
  const preferences = chatPreferences?.id === selectedChatId ? chatPreferences?.value ?? null : null;
  const notifications = useNotifications(user?.id, socket, chats, selectedChatId);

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
    if (!isLoading && !user) router.push("/login");
  }, [isLoading, user, router]);

  const loadChats = useCallback(async () => {
    const session = getToken();
    if (!session) return;
    const requestId = ++chatRequestRef.current;
    const data = await apiFetch<{ chats: Chat[] }>("/chats", { signal: AbortSignal.timeout(12000) });
    if (chatRequestRef.current !== requestId || getToken() !== session) return;
    setChats(data.chats);
    setListStatus("ready");
    const selectedId = viewedChatRef.current;
    if (selectedId === undefined) return;
    const selected = data.chats.find((chat) => chat.id === selectedId) ?? null;
    if (!selected) viewedChatRef.current = undefined;
    setSelectedChat(selected);
  }, []);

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
    if (viewedChatRef.current === chatId) closeChat();
    scheduleLoadChats();
  }, [closeChat, scheduleLoadChats]);

  const { messages, applyMessages, hasOlder, loadingOlder, loadingHistory, historyError,
    retryHistory, loadOlder, reportVisible, getLatestMessage } = useChatTimeline({
    chatId: selectedChatId, socket, userId: user?.id, token, onError: setError,
    onChatsChanged: scheduleLoadChats, onAccessLost: handleAccessLost
  });
  const draft = useChatDraft(user?.id, selectedChatId);
  const onAccepted = useCallback((message: Message) => {
    applyMessages([message]);
    scheduleLoadChats();
  }, [applyMessages, scheduleLoadChats]);
  const outbox = useMessageOutbox(user?.id, token, onAccepted, setError);
  const pendingMessages = outbox.pending.filter((message) => message.chatId === selectedChatId &&
    !messages.some((saved) => saved.clientMessageId === message.id && saved.senderId === user?.id));

  useEffect(() => {
    return () => {
      if (chatsReloadTimeoutRef.current) clearTimeout(chatsReloadTimeoutRef.current);
    };
  }, []);

  const findCallPeer = useCallback(
    (chatId: number, peerUserId?: number) => {
      const chat = chats.find((item) => item.id === chatId) ?? (selectedChat?.id === chatId ? selectedChat : null);
      const member = chat?.members.find((item) => peerUserId ? item.userId === peerUserId : item.userId !== user?.id);
      return member?.user || null;
    },
    [chats, selectedChat, user?.id]
  );

  const stopCallStreams = useCallback(() => {
    localCallStream?.getTracks().forEach((track) => track.stop());
    remoteCallStream?.getTracks().forEach((track) => track.stop());
  }, [localCallStream, remoteCallStream]);

  const cleanupCall = useCallback(() => {
    peerConnectionRef.current?.close();
    peerConnectionRef.current = null;
    pendingOfferRef.current = null;
    cameraVideoTrackRef.current = null;
    screenVideoTrackRef.current?.stop();
    screenVideoTrackRef.current = null;
    stopCallStreams();
    setLocalCallStream(null);
    setRemoteCallStream(null);
    setCallState(null);
    setCallMuted(false);
    setCallCameraOff(false);
    setCallScreenSharing(false);
  }, [stopCallStreams]);

  function replaceOutgoingVideoTrack(track: MediaStreamTrack | null) {
    const sender = peerConnectionRef.current
      ?.getSenders()
      .find((item) => item.track?.kind === "video");

    if (sender) void sender.replaceTrack(track);
  }

  function rebuildLocalPreview(videoTrack: MediaStreamTrack | null) {
    setLocalCallStream((current) => {
      if (!current) return current;
      const audioTracks = current.getAudioTracks();
      return new MediaStream(videoTrack ? [...audioTracks, videoTrack] : audioTracks);
    });
  }

  const createPeerConnection = useCallback(
    (chatId: number) => {
      const connection = new RTCPeerConnection(rtcConfig);

      connection.onicecandidate = (event) => {
        if (event.candidate && socket) {
          socket.emit("call_ice_candidate", { chatId, candidate: event.candidate });
        }
      };

      connection.ontrack = (event) => {
        setRemoteCallStream(event.streams[0]);
      };

      connection.onconnectionstatechange = () => {
        if (["failed", "disconnected", "closed"].includes(connection.connectionState)) {
          setCallState((current) => (current?.chatId === chatId ? null : current));
        }
      };

      peerConnectionRef.current = connection;
      return connection;
    },
    [socket]
  );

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

  useEffect(() => {
    if (!socket) return;
    const activeSocket = socket;

    function handleCallOffer(payload: {
      chatId: number;
      fromUserId: number;
      type: CallType;
      offer: RTCSessionDescriptionInit;
    }) {
      if (peerConnectionRef.current || callState) {
        activeSocket.emit("call_reject", { chatId: payload.chatId });
        return;
      }

      pendingOfferRef.current = payload.offer;
      const incomingChat = chats.find((chat) => chat.id === payload.chatId);
      if (incomingChat) selectChat(incomingChat);
      setCallState({
        status: "incoming",
        type: payload.type,
        chatId: payload.chatId,
        peerUser: findCallPeer(payload.chatId, payload.fromUserId)
      });
    }

    async function handleCallAnswer(payload: { chatId: number; answer: RTCSessionDescriptionInit }) {
      const connection = peerConnectionRef.current;
      if (!connection || callState?.chatId !== payload.chatId) return;

      await connection.setRemoteDescription(new RTCSessionDescription(payload.answer));
      setCallState((current) => (current?.chatId === payload.chatId ? { ...current, status: "active" } : current));
    }

    async function handleIceCandidate(payload: { chatId: number; candidate: RTCIceCandidateInit }) {
      const connection = peerConnectionRef.current;
      if (!connection || callState?.chatId !== payload.chatId || !payload.candidate) return;

      try {
        await connection.addIceCandidate(new RTCIceCandidate(payload.candidate));
      } catch {
        // Candidate can arrive after a peer closes the call.
      }
    }

    function handleCallRejected(payload: { chatId: number }) {
      if (callState?.chatId !== payload.chatId) return;
      setError("Call declined");
      cleanupCall();
    }

    function handleCallEnded(payload: { chatId: number }) {
      if (callState?.chatId !== payload.chatId) return;
      cleanupCall();
    }

    activeSocket.on("call_offer", handleCallOffer);
    activeSocket.on("call_answer", handleCallAnswer);
    activeSocket.on("call_ice_candidate", handleIceCandidate);
    activeSocket.on("call_rejected", handleCallRejected);
    activeSocket.on("call_ended", handleCallEnded);

    return () => {
      activeSocket.off("call_offer", handleCallOffer);
      activeSocket.off("call_answer", handleCallAnswer);
      activeSocket.off("call_ice_candidate", handleIceCandidate);
      activeSocket.off("call_rejected", handleCallRejected);
      activeSocket.off("call_ended", handleCallEnded);
    };
  }, [socket, callState, chats, cleanupCall, findCallPeer, selectChat, setError]);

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

  async function uploadAndSendFile(file: File, kind: UploadKind) {
    if (!selectedChat) return false;
    return outbox.enqueue({ chatId: selectedChat.id, content: kind === "voice" ? "Voice message" : file.name, file, kind });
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

  async function startCall(type: CallType) {
    if (!socket || !selectedChat || selectedChat.type !== "DIRECT") {
      setError("Calls are available in direct chats only");
      return;
    }

    if (callState) {
      setError("You already have a call in progress");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: type === "video"
      });
      const connection = createPeerConnection(selectedChat.id);

      stream.getTracks().forEach((track) => connection.addTrack(track, stream));
      cameraVideoTrackRef.current = stream.getVideoTracks()[0] || null;
      setLocalCallStream(stream);

      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);

      const peerUser = selectedChat.members.find((member) => member.userId !== user?.id)?.user || null;
      setCallState({ status: "calling", type, chatId: selectedChat.id, peerUser });

      socket.emit(
        "call_offer",
        { chatId: selectedChat.id, type, offer },
        (response: { ok: boolean }) => {
          if (!response.ok) {
            setError("Could not start call");
            cleanupCall();
          }
        }
      );
    } catch {
      setError("Camera or microphone permission is needed for calls");
      cleanupCall();
    }
  }

  async function acceptCall() {
    if (!socket || !callState || callState.status !== "incoming" || !pendingOfferRef.current) return;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: callState.type === "video"
      });
      const connection = createPeerConnection(callState.chatId);

      stream.getTracks().forEach((track) => connection.addTrack(track, stream));
      cameraVideoTrackRef.current = stream.getVideoTracks()[0] || null;
      setLocalCallStream(stream);

      await connection.setRemoteDescription(new RTCSessionDescription(pendingOfferRef.current));
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);

      socket.emit("call_answer", { chatId: callState.chatId, answer });
      pendingOfferRef.current = null;
      setCallState((current) => (current ? { ...current, status: "active" } : current));
    } catch {
      setError("Camera or microphone permission is needed to answer");
      socket.emit("call_reject", { chatId: callState.chatId });
      cleanupCall();
    }
  }

  function rejectCall() {
    if (socket && callState) socket.emit("call_reject", { chatId: callState.chatId });
    cleanupCall();
  }

  function endCall() {
    if (socket && callState) socket.emit("call_end", { chatId: callState.chatId });
    cleanupCall();
  }

  function toggleCallMute() {
    setLocalCallStream((stream) => {
      stream?.getAudioTracks().forEach((track) => {
        track.enabled = callMuted;
      });
      return stream;
    });
    setCallMuted((muted) => !muted);
  }

  function toggleCallCamera() {
    if (callState?.type !== "video" || callScreenSharing) return;

    setLocalCallStream((stream) => {
      stream?.getVideoTracks().forEach((track) => {
        track.enabled = callCameraOff;
      });
      return stream;
    });
    setCallCameraOff((off) => !off);
  }

  async function stopScreenShare() {
    if (!callScreenSharing && !screenVideoTrackRef.current) return;

    screenVideoTrackRef.current?.stop();
    screenVideoTrackRef.current = null;

    const cameraTrack = cameraVideoTrackRef.current;
    if (cameraTrack) {
      cameraTrack.enabled = !callCameraOff;
    }

    replaceOutgoingVideoTrack(cameraTrack);
    rebuildLocalPreview(cameraTrack);
    setCallScreenSharing(false);
  }

  async function toggleScreenShare() {
    if (callState?.type !== "video" || callState.status !== "active") return;

    if (callScreenSharing) {
      await stopScreenShare();
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) return;

      screenVideoTrackRef.current = screenTrack;
      replaceOutgoingVideoTrack(screenTrack);
      rebuildLocalPreview(screenTrack);
      setCallScreenSharing(true);

      screenTrack.onended = () => {
        void stopScreenShare();
      };
    } catch {
      setError("Screen sharing could not start");
    }
  }

  const filteredChats = useMemo(() => {
    if (!user) return [];
    return [...chats]
      .filter((chat) => {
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
  }, [chats, user, chatFilter]);

  if (isLoading || !user) return <WorkspaceSkeleton />;

  function openChat(chatId: number) {
    const chat = chats.find((item) => item.id === chatId);
    if (!chat || !user) {
      setError("This conversation is no longer available.");
      scheduleLoadChats();
      return;
    }
    const member = chat.members.find((item) => item.userId === user.id);
    setChatFilter(member?.isArchived ? "archive" : chat.type === "GROUP" ? "groups" : "chats");
    setSearch("");
    setDialog(null);
    selectChat(chat);
  }

  function openDetails(tab: ConversationTab) {
    setInitialTab(tab);
    setDialog("details");
  }

  return (
    <main className="workspace">
      <div className="workspace-frame" data-conversation-open={!!selectedChat}>
        <WorkspaceNav currentUser={user} filter={chatFilter} onFilterChange={setChatFilter} onSettings={() => setDialog("profile")}
          onStarred={() => setDialog("stars")} onNotifications={() => setDialog("notifications")}
          onStories={() => setDialog("stories")} unread={notifications.unread} />
          <ChatSidebar
            currentUser={user}
            chats={filteredChats}
            selectedChatId={selectedChat?.id}
            search={search}
            chatFilter={chatFilter}
            loading={listStatus === "loading"}
            error={listStatus === "error" ? listError : ""}
            onRetry={reloadChatList}
            onSearchChange={setSearch}
            onSelectChat={selectChat}
            onStartDirectChat={startDirectChat}
            onCreateGroup={() => setDialog("group")}
            onTogglePin={togglePin}
            onToggleArchive={toggleArchive}
          />
        <ChatWindow
          key={user.id}
          currentUser={user}
          selectedChat={selectedChat}
          chats={chats}
          preferences={preferences}
          onApplyMessages={(entries) => { applyMessages(entries); scheduleLoadChats(); }}
          messages={messages}
          text={draft.text}
          typingText={typingText}
          onTextChange={handleTextChange}
          onSend={sendMessage}
          onUploadAndSendFile={uploadAndSendFile}
          onSendStructuredMessage={sendStructuredMessage}
          onEditMessage={editMessage}
          onDeleteMessage={deleteMessage}
          onReactToMessage={reactToMessage}
          pendingMessages={pendingMessages}
          sendingMessageId={outbox.sending}
          online={outbox.online}
          hasOlder={hasOlder}
          loadingOlder={loadingOlder}
          loadingHistory={loadingHistory}
          historyError={historyError}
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
          onOpenPins={() => openDetails("pins")}
          callBusy={!!callState}
          onStartCall={startCall}
        />
      </div>
      {callState && <CallPanel key={callState.chatId} call={callState} localStream={localCallStream} remoteStream={remoteCallStream}
        muted={callMuted} cameraOff={callCameraOff} sharing={callScreenSharing} onAccept={acceptCall} onDecline={rejectCall}
        onHangUp={endCall} onMute={toggleCallMute} onCamera={toggleCallCamera} onShare={toggleScreenShare} />}
      {dialog === "profile" && <ProfileDialog user={user} onSave={updateProfile} onLogout={logout}
        onClose={() => setDialog(null)} onAccountSettings={() => setDialog("account")} />}
      {dialog === "account" && <AccountSettings preferences={notifications.preferences} onSave={notifications.save} onClose={() => setDialog(null)} />}
      {dialog === "stars" && <StarredDialog chats={chats} user={user} onOpenChat={openChat} onClose={() => setDialog(null)} />}
      {dialog === "notifications" && <NotificationCenter chats={chats} user={user} onOpen={openChat} onClose={() => setDialog(null)} />}
      {dialog === "stories" && <StoriesDialog user={user} onClose={() => setDialog(null)} />}
      {dialog === "group" && <GroupDialog onCreate={createGroup} onClose={() => setDialog(null)} />}
      {dialog === "details" && selectedChat && <ConversationDetails key={selectedChat.id}
        chat={selectedChat} user={user} onClose={() => setDialog(null)} onRefresh={loadChats}
        onLeave={() => handleAccessLost(selectedChat.id)} initialTab={initialTab} preferences={preferences}
        onPreferences={(value) => { setChatPreferences({ id: selectedChat.id, value }); scheduleLoadChats(0); }} />}
    </main>
  );
}
