"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, uploadChatFile, type UploadKind } from "@/lib/api";
import type { Chat, Message, User } from "@/lib/types";
import { useAuth } from "@/contexts/AuthContext";
import { useSocket } from "@/contexts/SocketContext";
import { ChatSidebar, type ChatFilter } from "./ChatSidebar";
import { ChatWindow } from "./ChatWindow";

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
  const { user, isLoading, logout, setUser } = useAuth();
  const { socket } = useSocket();

  const [chats, setChats] = useState<Chat[]>([]);
  const [selectedChat, setSelectedChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<User[]>([]);
  const [messageText, setMessageText] = useState("");
  const [typingText, setTypingText] = useState("");
  const [chatFilter, setChatFilter] = useState<ChatFilter>("chats");
  const [groupMode, setGroupMode] = useState(false);
  const [selectedGroupUsers, setSelectedGroupUsers] = useState<User[]>([]);
  const [error, setError] = useState("");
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
  const messagesReloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadChatsPromiseRef = useRef<Promise<void> | null>(null);
  const messagesRequestRef = useRef(0);
  const viewedChatRef = useRef<number | undefined>(undefined);
  const selectedChatId = selectedChat?.id;

  useEffect(() => {
    if (!isLoading && !user) router.push("/login");
  }, [isLoading, user, router]);

  const loadChats = useCallback(async () => {
    if (loadChatsPromiseRef.current) return loadChatsPromiseRef.current;

    const task = (async () => {
      const data = await apiFetch<{ chats: Chat[] }>("/chats");
      setChats(data.chats);
      setSelectedChat((current) => {
        if (!current) return current;
        return data.chats.find((chat) => chat.id === current.id) || current;
      });
    })();

    loadChatsPromiseRef.current = task;

    try {
      await task;
    } finally {
      if (loadChatsPromiseRef.current === task) loadChatsPromiseRef.current = null;
    }
  }, []);

  const loadMessages = useCallback(async (chatId: number) => {
    const requestId = ++messagesRequestRef.current;
    const data = await apiFetch<{ messages: Message[] }>(`/messages/${chatId}`);
    if (messagesRequestRef.current !== requestId) return;
    setMessages(data.messages);
  }, []);

  const scheduleLoadChats = useCallback(
    (delay = 250) => {
      if (chatsReloadTimeoutRef.current) clearTimeout(chatsReloadTimeoutRef.current);
      chatsReloadTimeoutRef.current = setTimeout(() => {
        chatsReloadTimeoutRef.current = null;
        void loadChats();
      }, delay);
    },
    [loadChats]
  );

  const scheduleLoadMessages = useCallback(
    (chatId: number, delay = 250) => {
      if (messagesReloadTimeoutRef.current) clearTimeout(messagesReloadTimeoutRef.current);
      messagesReloadTimeoutRef.current = setTimeout(() => {
        messagesReloadTimeoutRef.current = null;
        void loadMessages(chatId);
      }, delay);
    },
    [loadMessages]
  );

  const selectChat = useCallback((chat: Chat) => {
    if (messagesReloadTimeoutRef.current) {
      clearTimeout(messagesReloadTimeoutRef.current);
      messagesReloadTimeoutRef.current = null;
    }

    messagesRequestRef.current += 1;
    viewedChatRef.current = chat.id;
    setSelectedChat(chat);
    setMessages([]);
    setTypingText("");
  }, []);

  useEffect(() => {
    return () => {
      if (chatsReloadTimeoutRef.current) clearTimeout(chatsReloadTimeoutRef.current);
      if (messagesReloadTimeoutRef.current) clearTimeout(messagesReloadTimeoutRef.current);
    };
  }, []);

  const findCallPeer = useCallback(
    (chatId: number, peerUserId?: number) => {
      const chat = chats.find((item) => item.id === chatId) || selectedChat;
      const member = chat?.members.find((item) => item.userId === peerUserId || item.userId !== user?.id);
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

  useEffect(() => {
    if (user) loadChats();
  }, [user, loadChats]);

  useEffect(() => {
    if (!search.trim()) {
      setSearchResults([]);
      return;
    }

    const timeout = setTimeout(async () => {
      try {
        const data = await apiFetch<{ users: User[] }>(`/users/search?q=${encodeURIComponent(search)}`);
        setSearchResults(data.users);
      } catch (err) {
        setError(err instanceof Error ? err.message : "User search failed");
      }
    }, 300);

    return () => clearTimeout(timeout);
  }, [search]);

  useEffect(() => {
    if (!socket || !selectedChatId) return;

    socket.emit("join_chat", selectedChatId);
    socket.emit("mark_seen", { chatId: selectedChatId });
    void loadMessages(selectedChatId).catch((error: unknown) => {
      if (viewedChatRef.current === selectedChatId) {
        setError(error instanceof Error ? error.message : "Could not load messages");
      }
    });
    return () => { socket.emit("leave_chat", selectedChatId); };
  }, [socket, selectedChatId, loadMessages]);

  useEffect(() => {
    if (!socket) return;

    function receiveMessage(message: Message) {
      setMessages((current) => {
        if (current.some((item) => item.id === message.id)) return current;
        if (selectedChat?.id !== message.chatId) return current;
        return [...current, message];
      });
    }

    function replaceMessage(message: Message) {
      setMessages((current) => current.map((item) => (item.id === message.id ? message : item)));
      scheduleLoadChats();
    }

    function updateChat() {
      scheduleLoadChats();
    }

    function handleChatRemoved({ chatId }: { chatId: number }) {
      setChats((current) => current.filter((chat) => chat.id !== chatId));
      if (viewedChatRef.current === chatId) {
        viewedChatRef.current = undefined;
        messagesRequestRef.current++;
        if (messagesReloadTimeoutRef.current) clearTimeout(messagesReloadTimeoutRef.current);
        messagesReloadTimeoutRef.current = null;
        setSelectedChat(null);
        setMessages([]);
        setTypingText("");
      }
      scheduleLoadChats();
    }

    function handleTyping(payload: { chatId: number; userId: number }) {
      if (payload.chatId === selectedChat?.id && payload.userId !== user?.id) {
        setTypingText("typing...");
      }
    }

    function handleStopTyping(payload: { chatId: number; userId: number }) {
      if (payload.chatId === selectedChat?.id && payload.userId !== user?.id) {
        setTypingText("");
      }
    }

    function handleSeen(payload: { chatId: number }) {
      if (payload.chatId === selectedChat?.id) scheduleLoadMessages(payload.chatId);
      scheduleLoadChats();
    }

    function refreshOnline() {
      scheduleLoadChats(500);
    }

    socket.on("receive_message", receiveMessage);
    socket.on("message_edited", replaceMessage);
    socket.on("message_deleted", replaceMessage);
    socket.on("message_reacted", replaceMessage);
    socket.on("chat_updated", updateChat);
    socket.on("chat_removed", handleChatRemoved);
    socket.on("typing", handleTyping);
    socket.on("stop_typing", handleStopTyping);
    socket.on("message_seen", handleSeen);
    socket.on("user_online", refreshOnline);
    socket.on("user_offline", refreshOnline);

    return () => {
      socket.off("receive_message", receiveMessage);
      socket.off("message_edited", replaceMessage);
      socket.off("message_deleted", replaceMessage);
      socket.off("message_reacted", replaceMessage);
      socket.off("chat_updated", updateChat);
      socket.off("chat_removed", handleChatRemoved);
      socket.off("typing", handleTyping);
      socket.off("stop_typing", handleStopTyping);
      socket.off("message_seen", handleSeen);
      socket.off("user_online", refreshOnline);
      socket.off("user_offline", refreshOnline);
    };
  }, [socket, selectedChat?.id, user?.id, scheduleLoadChats, scheduleLoadMessages]);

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
  }, [socket, callState, chats, cleanupCall, findCallPeer, selectChat]);

  async function startDirectChat(userId: number) {
    try {
      const data = await apiFetch<{ chat: Chat }>("/chats/direct", {
        method: "POST",
        body: JSON.stringify({ userId })
      });

      setChats((current) => [data.chat, ...current.filter((chat) => chat.id !== data.chat.id)]);
      setSearch("");
      setSearchResults([]);
      selectChat(data.chat);
      setChatFilter("chats");
      setGroupMode(false);
      await loadChats();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start chat");
    }
  }

  function addGroupUser(nextUser: User) {
    if (selectedGroupUsers.some((item) => item.id === nextUser.id)) return;
    setSelectedGroupUsers((current) => [...current, nextUser]);
  }

  function removeGroupUser(userId: number) {
    setSelectedGroupUsers((current) => current.filter((item) => item.id !== userId));
  }

  async function createGroup(title: string) {
    try {
      const data = await apiFetch<{ chat: Chat }>("/chats/group", {
        method: "POST",
        body: JSON.stringify({ title, memberIds: selectedGroupUsers.map((item) => item.id) })
      });

      setGroupMode(false);
      setSearch("");
      setSearchResults([]);
      setSelectedGroupUsers([]);
      setChats((current) => [data.chat, ...current.filter((chat) => chat.id !== data.chat.id)]);
      selectChat(data.chat);
      setChatFilter("groups");
      await loadChats();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create group");
    }
  }

  function handleTextChange(value: string) {
    setMessageText(value);

    if (!socket || !selectedChat) return;

    socket.emit("typing", { chatId: selectedChat.id });

    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socket.emit("stop_typing", { chatId: selectedChat.id });
    }, 700);
  }

  async function sendSocketMessage(payload: { content: string; type?: Message["type"]; attachmentId?: string }) {
    if (!socket || !selectedChat || !payload.content.trim()) return;
    const chatId = selectedChat.id;
    socket.emit("stop_typing", { chatId });
    try {
      const response: { ok: boolean; message?: Message; messageText?: string } = await socket.timeout(10000)
        .emitWithAck("send_message", { chatId, content: payload.content.trim(), type: payload.type || "TEXT", attachmentId: payload.attachmentId });
      if (!response.ok || !response.message) {
        setError(response.messageText || "Message could not be sent");
        return;
      }
      const message = response.message;
      setMessages((current) => viewedChatRef.current === chatId && !current.some((item) => item.id === message.id)
        ? [...current, message]
        : current);
    } catch {
      setError("Message delivery could not be confirmed");
    }
  }

  function sendMessage() {
    if (!messageText.trim()) return;
    const content = messageText.trim();
    setMessageText("");
    void sendSocketMessage({ content, type: "TEXT" });
  }

  async function uploadAndSendFile(file: File, kind: UploadKind) {
    if (!selectedChat || !socket) {
      setError("Open a chat and connect before sending an attachment");
      return;
    }
    try {
      const { file: { id, fileName, mimeType, size } } = await uploadChatFile(file, kind);
      const type = mimeType.startsWith("image/") ? "IMAGE" : mimeType.startsWith("audio/") ? "AUDIO" : "FILE";
      const content = type === "FILE" ? JSON.stringify({
        kind: mimeType.startsWith("video/") ? "video" : "document",
        title: fileName, fileName, mimeType, size
      }) : kind === "voice" ? "Voice message" : fileName;
      await sendSocketMessage({ content, type, attachmentId: id });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    }
  }

  function sendStructuredMessage(content: Record<string, unknown>) {
    void sendSocketMessage({ content: JSON.stringify(content), type: "TEXT" });
  }

  function editMessage(messageId: number, content: string) {
    if (!socket || !content.trim()) return;
    socket.emit("edit_message", { messageId, content: content.trim() }, (response: { ok: boolean; message?: Message }) => {
      if (!response.ok || !response.message) {
        setError("Message could not be edited");
        return;
      }
      setMessages((current) => current.map((item) => (item.id === response.message!.id ? response.message! : item)));
    });
  }

  function deleteMessage(messageId: number) {
    if (!socket) return;
    socket.emit("delete_message_everyone", { messageId }, (response: { ok: boolean; message?: Message }) => {
      if (!response.ok || !response.message) {
        setError("Message could not be deleted");
        return;
      }
      setMessages((current) => current.map((item) => (item.id === response.message!.id ? response.message! : item)));
    });
  }

  async function reactToMessage(messageId: number, emoji: string) {
    try {
      await apiFetch(`/messages/${messageId}/reactions`, {
        method: "POST",
        body: JSON.stringify({ emoji })
      });
      if (selectedChat) await loadMessages(selectedChat.id);
      await loadChats();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reaction failed");
    }
  }

  async function togglePin(chat: Chat) {
    const myMember = chat.members.find((member) => member.userId === user?.id);
    await apiFetch(`/chats/${chat.id}/pin`, {
      method: "PATCH",
      body: JSON.stringify({ isPinned: !myMember?.isPinned })
    });
    await loadChats();
  }

  async function toggleArchive(chat: Chat) {
    const myMember = chat.members.find((member) => member.userId === user?.id);
    await apiFetch(`/chats/${chat.id}/archive`, {
      method: "PATCH",
      body: JSON.stringify({ isArchived: !myMember?.isArchived })
    });
    if (selectedChat?.id === chat.id) {
      viewedChatRef.current = undefined;
      setSelectedChat(null);
    }
    await loadChats();
  }

  async function blockSelectedUser() {
    if (!selectedChat || !user || selectedChat.type !== "DIRECT") return;
    const otherMember = selectedChat.members.find((member) => member.userId !== user.id);
    if (!otherMember) return;
    await apiFetch(`/users/block/${otherMember.userId}`, { method: "POST" });
    setError(`${otherMember.user.name} blocked. You cannot send messages until unblocked.`);
  }

  async function updateProfile(data: { name: string; about: string; avatarUrl: string }) {
    const response = await apiFetch<{ user: User }>("/users/profile", {
      method: "PATCH",
      body: JSON.stringify(data)
    });
    setUser(response.user);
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

  if (isLoading || !user) {
    return <main className="flex min-h-screen items-center justify-center bg-zinc-950 text-emerald-400">Loading Chatty...</main>;
  }

  return (
    <main className="h-screen overflow-hidden bg-zinc-950 text-zinc-900 dark:text-white">
      {error && (
        <button
          onClick={() => setError("")}
          className="fixed left-1/2 top-4 z-50 -translate-x-1/2 rounded-2xl bg-zinc-950 px-4 py-3 text-sm font-bold text-white shadow-2xl dark:bg-emerald-500 dark:text-zinc-950"
        >
          {error}
        </button>
      )}
      <div className="mx-auto flex h-[100dvh] max-w-[1600px] overflow-hidden border-x border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
        <div className={`${selectedChat ? "hidden lg:block" : "block"} h-full w-full shrink-0 lg:w-[390px]`}>
          <ChatSidebar
            currentUser={user}
            chats={filteredChats}
            selectedChatId={selectedChat?.id}
            search={search}
            searchResults={searchResults}
            chatFilter={chatFilter}
            groupMode={groupMode}
            selectedGroupUsers={selectedGroupUsers}
            onSearchChange={setSearch}
            onSelectChat={selectChat}
            onStartDirectChat={startDirectChat}
            onFilterChange={(filter) => {
              setChatFilter(filter);
              setGroupMode(filter === "groups");
            }}
            onAddGroupUser={addGroupUser}
            onRemoveGroupUser={removeGroupUser}
            onCreateGroup={createGroup}
            onTogglePin={togglePin}
            onToggleArchive={toggleArchive}
            onUpdateProfile={updateProfile}
            onLogout={() => {
              void logout().catch(() => setError("Could not sign out. Please try again."));
            }}
          />
        </div>
        <ChatWindow
          currentUser={user}
          selectedChat={selectedChat}
          messages={messages}
          text={messageText}
          typingText={typingText}
          onTextChange={handleTextChange}
          onSend={sendMessage}
          onUploadAndSendFile={uploadAndSendFile}
          onSendStructuredMessage={sendStructuredMessage}
          onEditMessage={editMessage}
          onDeleteMessage={deleteMessage}
          onReactToMessage={reactToMessage}
          onTogglePin={selectedChat ? () => togglePin(selectedChat) : undefined}
          onToggleArchive={selectedChat ? () => toggleArchive(selectedChat) : undefined}
          onBlockUser={blockSelectedUser}
          onBackToChats={() => {
            viewedChatRef.current = undefined;
            setSelectedChat(null);
            setMessages([]);
          }}
          callState={callState}
          localCallStream={localCallStream}
          remoteCallStream={remoteCallStream}
          callMuted={callMuted}
          callCameraOff={callCameraOff}
          callScreenSharing={callScreenSharing}
          onStartCall={startCall}
          onAcceptCall={acceptCall}
          onRejectCall={rejectCall}
          onEndCall={endCall}
          onToggleCallMute={toggleCallMute}
          onToggleCallCamera={toggleCallCamera}
          onToggleScreenShare={toggleScreenShare}
        />
      </div>
    </main>
  );
}
