"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Archive,
  BarChart3,
  CalendarDays,
  Camera,
  FileText,
  Headphones,
  Image as ImageIcon,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  MoreVertical,
  Paperclip,
  Phone,
  PhoneCall,
  PhoneOff,
  Pin,
  Search,
  Send,
  ShieldX,
  Smile,
  SmilePlus,
  User as UserIcon,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import type { UploadKind } from "@/lib/api";
import { getChatDisplay } from "@/lib/chat";
import { emojiCategories, stickerPacks } from "@/lib/emojiData";
import type { Chat, Message, User } from "@/lib/types";
import { MessageBubble } from "./MessageBubble";

type Props = {
  currentUser: User;
  selectedChat: Chat | null;
  messages: Message[];
  text: string;
  typingText: string;
  onTextChange: (value: string) => void;
  onSend: () => void;
  onUploadAndSendFile: (file: File, kind: UploadKind) => Promise<void>;
  onSendStructuredMessage: (content: Record<string, unknown>) => void;
  onEditMessage: (messageId: number, content: string) => void;
  onDeleteMessage: (messageId: number) => void;
  onReactToMessage: (messageId: number, emoji: string) => void;
  onTogglePin?: () => void;
  onToggleArchive?: () => void;
  onBlockUser?: () => void;
  onBackToChats: () => void;
  callState: {
    status: "calling" | "incoming" | "active";
    type: "voice" | "video";
    chatId: number;
    peerUser: User | null;
  } | null;
  localCallStream: MediaStream | null;
  remoteCallStream: MediaStream | null;
  callMuted: boolean;
  callCameraOff: boolean;
  callScreenSharing: boolean;
  onStartCall: (type: "voice" | "video") => void;
  onAcceptCall: () => void;
  onRejectCall: () => void;
  onEndCall: () => void;
  onToggleCallMute: () => void;
  onToggleCallCamera: () => void;
  onToggleScreenShare: () => void;
};

function getSupportedAudioMimeType() {
  if (typeof MediaRecorder === "undefined") return "";

  const mimeTypes = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/ogg",
    "audio/mp4"
  ];

  return mimeTypes.find((mimeType) => MediaRecorder.isTypeSupported(mimeType)) || "";
}

function formatRecordingSeconds(seconds: number) {
  const mins = Math.floor(seconds / 60).toString().padStart(2, "0");
  const secs = (seconds % 60).toString().padStart(2, "0");
  return `${mins}:${secs}`;
}

export function ChatWindow({
  currentUser,
  selectedChat,
  messages,
  text,
  typingText,
  onTextChange,
  onSend,
  onUploadAndSendFile,
  onSendStructuredMessage,
  onEditMessage,
  onDeleteMessage,
  onReactToMessage,
  onTogglePin,
  onToggleArchive,
  onBlockUser,
  onBackToChats,
  callState,
  localCallStream,
  remoteCallStream,
  callMuted,
  callCameraOff,
  callScreenSharing,
  onStartCall,
  onAcceptCall,
  onRejectCall,
  onEndCall,
  onToggleCallMute,
  onToggleCallCamera,
  onToggleScreenShare,
}: Props) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [messageQuery, setMessageQuery] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [miniPanel, setMiniPanel] = useState<string | null>(null);
  const [toolPanel, setToolPanel] = useState<"contact" | "poll" | "event" | "sticker" | "emoji" | null>(null);
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [callSeconds, setCallSeconds] = useState(0);
  const [contactForm, setContactForm] = useState({ name: "", phone: "", email: "" });
  const [pollForm, setPollForm] = useState({ question: "", options: ["", ""] });
  const [eventForm, setEventForm] = useState({ title: "", date: "", time: "", location: "", notes: "" });
  const [emojiQuery, setEmojiQuery] = useState("");
  const [activeEmojiCategory, setActiveEmojiCategory] = useState(emojiCategories[0].id);
  const [activeStickerPack, setActiveStickerPack] = useState(stickerPacks[0].id);
  const [recentEmojis, setRecentEmojis] = useState<string[]>([]);

  const documentInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const cancelVoiceRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const filteredMessages = useMemo(() => {
    if (!messageQuery.trim()) return messages;

    return messages.filter((message) =>
      message.content.toLowerCase().includes(messageQuery.trim().toLowerCase())
    );
  }, [messages, messageQuery]);

  const emojiOptions = useMemo(() => {
    const activeEmojiList =
      activeEmojiCategory === "recent"
        ? recentEmojis
        : emojiCategories.find((category) => category.id === activeEmojiCategory)?.emojis || emojiCategories[0].emojis;
    const emojiSearch = emojiQuery.trim().toLowerCase();

    if (!emojiSearch) return activeEmojiList;

    return emojiCategories
      .filter(
        (category) =>
          category.id.includes(emojiSearch) ||
          category.label.toLowerCase().includes(emojiSearch) ||
          category.emojis.some((emoji) => emoji.includes(emojiQuery.trim()))
      )
      .flatMap((category) => category.emojis);
  }, [activeEmojiCategory, emojiQuery, recentEmojis]);

  const stickerOptions = useMemo(
    () => stickerPacks.find((pack) => pack.id === activeStickerPack)?.stickers || stickerPacks[0].stickers,
    [activeStickerPack]
  );
  const latestMessageId = messages[messages.length - 1]?.id;

  useEffect(() => {
    if (!selectedChat) return;

    const frame = window.requestAnimationFrame(() => {
      messagesEndRef.current?.scrollIntoView({ block: "end" });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [selectedChat, latestMessageId, filteredMessages.length]);

  useEffect(() => {
    if (!recording) return;

    setRecordingSeconds(0);
    const timer = window.setInterval(() => {
      setRecordingSeconds((seconds) => seconds + 1);
    }, 1000);

    return () => window.clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    if (callState?.status !== "active") {
      setCallSeconds(0);
      return;
    }

    const timer = window.setInterval(() => {
      setCallSeconds((seconds) => seconds + 1);
    }, 1000);

    return () => window.clearInterval(timer);
  }, [callState?.status, callState?.chatId]);

  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current?.state === "recording") {
        mediaRecorderRef.current.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localCallStream;
    }
  }, [localCallStream]);

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteCallStream;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = remoteCallStream;
    }
  }, [remoteCallStream]);

  if (!selectedChat) {
    return (
      <section className="chatty-grid hidden h-full flex-1 items-center justify-center bg-emerald-50 dark:bg-zinc-950 lg:flex">
        <div className="max-w-md text-center">
          <div className="mx-auto mb-5 flex h-24 w-24 items-center justify-center rounded-[2rem] bg-emerald-500 text-white shadow-2xl shadow-emerald-500/25">
            <Send size={42} />
          </div>
          <h1 className="text-4xl font-black text-zinc-950 dark:text-white">
            Welcome to Chatty
          </h1>
          <p className="mt-3 text-zinc-500 dark:text-zinc-400">
            Search a user, start a conversation, and send real-time messages
            with online status and typing indicators.
          </p>
        </div>
      </section>
    );
  }

  const display = getChatDisplay(selectedChat, currentUser.id);

  async function uploadFiles(files: FileList | null, kind: UploadKind) {
    const selectedFiles = Array.from(files || []);
    if (selectedFiles.length === 0) return;

    setUploading(true);
    try {
      for (const file of selectedFiles) {
        await onUploadAndSendFile(file, kind);
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleDocumentChange(event: React.ChangeEvent<HTMLInputElement>) {
    await uploadFiles(event.target.files, "document");
    event.target.value = "";
  }

  async function handleMediaChange(event: React.ChangeEvent<HTMLInputElement>) {
    await uploadFiles(event.target.files, "media");
    event.target.value = "";
  }

  async function handleCameraChange(event: React.ChangeEvent<HTMLInputElement>) {
    await uploadFiles(event.target.files, "camera");
    event.target.value = "";
  }

  async function handleAudioChange(event: React.ChangeEvent<HTMLInputElement>) {
    await uploadFiles(event.target.files, "audio");
    event.target.value = "";
  }

  function appendEmoji(emoji: string) {
    onTextChange(`${text}${emoji}`);
    setRecentEmojis((current) => [emoji, ...current.filter((item) => item !== emoji)].slice(0, 24));
  }

  async function startVoiceRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setMiniPanel("Voice recording is not supported in this browser.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = getSupportedAudioMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      cancelVoiceRef.current = false;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };

      recorder.onstop = async () => {
        setRecording(false);
        setRecordingSeconds(0);
        stream.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;

        if (cancelVoiceRef.current) {
          audioChunksRef.current = [];
          cancelVoiceRef.current = false;
          return;
        }

        const recordedMimeType = recorder.mimeType || mimeType || "audio/webm";
        const blob = new Blob(audioChunksRef.current, { type: recordedMimeType });
        audioChunksRef.current = [];

        if (!blob.size) {
          setMiniPanel("No voice audio was captured. Try recording a little longer.");
          return;
        }

        const extension = recordedMimeType.includes("mp4")
          ? "m4a"
          : recordedMimeType.includes("ogg")
            ? "ogg"
            : recordedMimeType.includes("mpeg")
              ? "mp3"
              : "webm";
        const file = new File([blob], `voice-message-${Date.now()}.${extension}`, { type: recordedMimeType });
        setUploading(true);
        try {
          await onUploadAndSendFile(file, "voice");
        } catch {
          setMiniPanel("Voice message could not be sent. Please try again.");
        } finally {
          setUploading(false);
        }
      };

      recorder.onerror = () => {
        setMiniPanel("Voice recording failed. Please try again.");
        cancelVoiceRef.current = true;
        if (recorder.state !== "inactive") recorder.stop();
      };

      mediaRecorderRef.current = recorder;
      recorder.start(500);
      setRecording(true);
    } catch {
      setMiniPanel("Microphone permission is needed to record a voice message.");
    }
  }

  function stopVoiceRecording() {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === "inactive") return;

    try {
      recorder.requestData();
    } catch {
      // Some browsers throw when no chunk is ready yet.
    }
    recorder.stop();
  }

  function cancelVoiceRecording() {
    cancelVoiceRef.current = true;
    stopVoiceRecording();
    setRecording(false);
    setRecordingSeconds(0);
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
  }

  function toggleVoiceRecording() {
    if (recording) {
      stopVoiceRecording();
      return;
    }

    void startVoiceRecording();
  }

  function submitContact(event: React.FormEvent) {
    event.preventDefault();
    if (!contactForm.name.trim() || !contactForm.phone.trim()) return;

    onSendStructuredMessage({
      kind: "contact",
      name: contactForm.name.trim(),
      phone: contactForm.phone.trim(),
      email: contactForm.email.trim() || undefined
    });
    setContactForm({ name: "", phone: "", email: "" });
    setToolPanel(null);
  }

  function submitPoll(event: React.FormEvent) {
    event.preventDefault();
    const options = pollForm.options.map((option) => option.trim()).filter(Boolean);
    if (!pollForm.question.trim() || options.length < 2) return;
    if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
      setMiniPanel("Use a different label for each poll option.");
      return;
    }

    onSendStructuredMessage({
      kind: "poll",
      question: pollForm.question.trim(),
      options
    });
    setPollForm({ question: "", options: ["", ""] });
    setToolPanel(null);
  }

  function submitEvent(event: React.FormEvent) {
    event.preventDefault();
    if (!eventForm.title.trim() || !eventForm.date) return;

    onSendStructuredMessage({
      kind: "event",
      title: eventForm.title.trim(),
      date: eventForm.date,
      time: eventForm.time || undefined,
      location: eventForm.location.trim() || undefined,
      notes: eventForm.notes.trim() || undefined
    });
    setEventForm({ title: "", date: "", time: "", location: "", notes: "" });
    setToolPanel(null);
  }

  function sendSticker(sticker: string) {
    onSendStructuredMessage({ kind: "sticker", sticker });
    setToolPanel(null);
  }

  const attachmentOptions = [
    {
      label: "Document",
      icon: FileText,
      color: "text-violet-500",
      onClick: () => documentInputRef.current?.click(),
    },
    {
      label: "Photos & videos",
      icon: ImageIcon,
      color: "text-sky-500",
      onClick: () => mediaInputRef.current?.click(),
    },
    {
      label: "Camera",
      icon: Camera,
      color: "text-pink-500",
      onClick: () => cameraInputRef.current?.click(),
    },
    {
      label: "Audio",
      icon: Headphones,
      color: "text-orange-500",
      onClick: () => audioInputRef.current?.click(),
    },
    {
      label: "Contact",
      icon: UserIcon,
      color: "text-cyan-500",
      onClick: () => setToolPanel("contact"),
    },
    {
      label: "Poll",
      icon: BarChart3,
      color: "text-yellow-500",
      onClick: () => setToolPanel("poll"),
    },
    {
      label: "Event",
      icon: CalendarDays,
      color: "text-pink-500",
      onClick: () => setToolPanel("event"),
    },
    {
      label: "New sticker",
      icon: SmilePlus,
      color: "text-emerald-500",
      onClick: () => setToolPanel("sticker"),
    },
  ];

  return (
    <section className="flex h-full min-w-0 flex-1 flex-col bg-emerald-50 dark:bg-zinc-950">
      <header className="relative flex min-h-16 items-center justify-between gap-2 border-b border-zinc-200 bg-white px-2 py-2 dark:border-zinc-800 dark:bg-zinc-950 sm:px-4 sm:py-3">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <button
            onClick={onBackToChats}
            className="rounded-full p-2 text-zinc-500 transition hover:bg-zinc-100 dark:hover:bg-zinc-900 lg:hidden"
            title="Back to chats"
          >
            <ArrowLeft size={20} />
          </button>

          <Avatar
            name={display.title}
            image={display.image}
            online={display.subtitle === "Online"}
          />

          <div className="min-w-0">
            <h2 className="truncate font-black text-zinc-950 dark:text-white">
              {display.title}
            </h2>
            <p className="truncate text-xs text-emerald-600 dark:text-emerald-400">
              {typingText || display.subtitle}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5 text-zinc-500 sm:gap-1">
          <button
            onClick={() => onStartCall("voice")}
            disabled={selectedChat.type !== "DIRECT" || !!callState}
            className="rounded-full p-2 transition hover:bg-zinc-100 dark:hover:bg-zinc-900"
            title="Voice call"
          >
            <Phone size={19} />
          </button>

          <button
            onClick={() => onStartCall("video")}
            disabled={selectedChat.type !== "DIRECT" || !!callState}
            className="rounded-full p-2 transition hover:bg-zinc-100 dark:hover:bg-zinc-900"
            title="Video call"
          >
            <Video size={19} />
          </button>

          <button
            onClick={() => setSearchOpen((value) => !value)}
            className="rounded-full p-2 transition hover:bg-zinc-100 dark:hover:bg-zinc-900"
            title="Search messages"
          >
            <Search size={19} />
          </button>

          <button
            onClick={() => setMoreOpen((value) => !value)}
            className="rounded-full p-2 transition hover:bg-zinc-100 dark:hover:bg-zinc-900"
            title="More"
          >
            <MoreVertical size={19} />
          </button>
        </div>

        {moreOpen && (
          <div className="absolute right-4 top-14 z-20 w-56 overflow-hidden rounded-2xl border border-zinc-200 bg-white p-2 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <button
              onClick={() => {
                onTogglePin?.();
                setMoreOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-bold hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            >
              <Pin size={16} /> Pin / unpin chat
            </button>

            <button
              onClick={() => {
                onToggleArchive?.();
                setMoreOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-bold hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            >
              <Archive size={16} /> Archive chat
            </button>

            {selectedChat.type === "DIRECT" && (
              <button
                onClick={() => {
                  onBlockUser?.();
                  setMoreOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-bold text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30"
              >
                <ShieldX size={16} /> Block user
              </button>
            )}
          </div>
        )}
      </header>

      {searchOpen && (
        <div className="flex items-center gap-2 border-b border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950">
          <Search size={18} className="text-zinc-400" />

          <input
            value={messageQuery}
            onChange={(event) => setMessageQuery(event.target.value)}
            className="flex-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-900"
            placeholder="Search in this chat"
          />

          <button
            onClick={() => {
              setMessageQuery("");
              setSearchOpen(false);
            }}
            className="rounded-full p-2 hover:bg-zinc-100 dark:hover:bg-zinc-900"
          >
            <X size={18} />
          </button>
        </div>
      )}

      {miniPanel && (
        <div className="mx-2 mt-2 flex max-w-4xl items-center justify-between rounded-2xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300 sm:mx-auto sm:mt-3 sm:w-[92%] sm:px-4 sm:py-3">
          <span>{miniPanel}</span>
          <button
            onClick={() => setMiniPanel(null)}
            className="rounded-full p-1 hover:bg-emerald-500/10"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {uploading && (
        <div className="mx-2 mt-2 max-w-4xl rounded-2xl border border-emerald-500/20 bg-white px-3 py-2 text-sm font-black text-emerald-600 shadow-sm dark:bg-zinc-900 dark:text-emerald-300 sm:mx-auto sm:mt-3 sm:w-[92%] sm:px-4 sm:py-3">
          Uploading and sending...
        </div>
      )}

      {recording && (
        <div className="mx-2 mt-2 flex max-w-4xl flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/20 bg-red-50 px-3 py-2 text-sm font-black text-red-600 shadow-sm dark:bg-red-950/20 dark:text-red-300 sm:mx-auto sm:mt-3 sm:w-[92%] sm:gap-3 sm:px-4 sm:py-3">
          <span className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" />
            Recording voice {formatRecordingSeconds(recordingSeconds)}
          </span>
          <span className="flex items-center gap-2">
            <button
              type="button"
              onClick={cancelVoiceRecording}
              className="rounded-full border border-red-500/30 px-3 py-1.5 text-xs hover:bg-red-100 dark:hover:bg-red-950/40"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={stopVoiceRecording}
              className="rounded-full bg-red-500 px-3 py-1.5 text-xs text-white hover:bg-red-600"
            >
              Stop & send
            </button>
          </span>
        </div>
      )}

      {callState && (
        <div
          className={`mx-2 mt-2 max-w-4xl overflow-hidden rounded-2xl border border-emerald-500/20 bg-zinc-950 text-white shadow-2xl sm:mx-auto sm:mt-3 sm:w-[92%] ${
            callState.type === "video" ? "flex h-[min(48dvh,520px)] min-h-[300px] flex-col sm:h-[min(62vh,560px)] sm:min-h-[360px]" : ""
          }`}
        >
          <audio ref={remoteAudioRef} autoPlay />

          {callState.type === "video" ? (
            <div className="relative min-h-0 flex-1 bg-zinc-900">
              {remoteCallStream ? (
                <video ref={remoteVideoRef} autoPlay playsInline className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full items-center justify-center">
                  <div className="text-center">
                    <Avatar name={callState.peerUser?.name || "Caller"} image={callState.peerUser?.avatarUrl} size="lg" />
                    <p className="mt-3 text-sm font-black">{callState.peerUser?.name || "Connecting..."}</p>
                    <p className="text-xs text-zinc-400">{callState.status === "incoming" ? "Incoming video call" : "Waiting for video..."}</p>
                  </div>
                </div>
              )}

              {localCallStream && (
                <div className="absolute bottom-4 right-4 overflow-hidden rounded-2xl border border-white/20 bg-zinc-800 shadow-xl">
                  <video
                    ref={localVideoRef}
                    autoPlay
                    muted
                    playsInline
                    className="h-28 w-20 object-cover sm:h-36 sm:w-28"
                  />
                  <div className="absolute inset-x-0 bottom-0 bg-black/60 px-2 py-1 text-center text-[10px] font-black">
                    {callScreenSharing ? "Screen" : callCameraOff ? "Camera off" : "You"}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-4 bg-zinc-900 p-5">
              <Avatar name={callState.peerUser?.name || "Caller"} image={callState.peerUser?.avatarUrl} size="lg" />
              <div>
                <p className="font-black">{callState.peerUser?.name || "Unknown user"}</p>
                <p className="text-sm text-zinc-400">
                  {callState.status === "incoming" && "Incoming voice call"}
                  {callState.status === "calling" && "Calling..."}
                  {callState.status === "active" && "Voice call active"}
                </p>
              </div>
            </div>
          )}

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-zinc-950/95 p-2 sm:gap-3 sm:p-4">
            <div className="flex items-center gap-2 text-xs font-black sm:text-sm">
              {callState.type === "video" ? <Video size={18} /> : <PhoneCall size={18} />}
              <span>
                {callState.status === "incoming" && "Incoming call"}
                {callState.status === "calling" && "Calling"}
                {callState.status === "active" && "Connected"}
              </span>
              {callState.status === "active" && (
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-zinc-300">
                  {formatRecordingSeconds(callSeconds)}
                </span>
              )}
            </div>

            {callState.status === "incoming" ? (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onRejectCall}
                  className="rounded-full bg-red-500 px-4 py-2 text-sm font-black text-white hover:bg-red-600"
                >
                  Decline
                </button>
                <button
                  type="button"
                  onClick={onAcceptCall}
                  className="rounded-full bg-emerald-500 px-4 py-2 text-sm font-black text-white hover:bg-emerald-600"
                >
                  Accept
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={onToggleCallMute}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-2 text-xs font-black transition sm:gap-2 sm:px-3 sm:text-sm ${
                    callMuted ? "bg-red-500 text-white hover:bg-red-600" : "bg-white/10 text-white hover:bg-white/15"
                  }`}
                  title={callMuted ? "Unmute microphone" : "Mute microphone"}
                >
                  {callMuted ? <MicOff size={16} /> : <Mic size={16} />}
                  {callMuted ? "Muted" : "Mute"}
                </button>

                {callState.type === "video" && (
                  <>
                    <button
                      type="button"
                      onClick={onToggleCallCamera}
                      disabled={callScreenSharing}
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-2 text-xs font-black transition disabled:cursor-not-allowed disabled:opacity-50 sm:gap-2 sm:px-3 sm:text-sm ${
                        callCameraOff ? "bg-red-500 text-white hover:bg-red-600" : "bg-white/10 text-white hover:bg-white/15"
                      }`}
                      title={callScreenSharing ? "Stop screen sharing before changing camera" : callCameraOff ? "Turn camera on" : "Turn camera off"}
                    >
                      {callCameraOff ? <VideoOff size={16} /> : <Video size={16} />}
                      {callCameraOff ? "Camera off" : "Camera"}
                    </button>

                    <button
                      type="button"
                      onClick={onToggleScreenShare}
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-2 text-xs font-black transition sm:gap-2 sm:px-3 sm:text-sm ${
                        callScreenSharing ? "bg-emerald-500 text-white hover:bg-emerald-600" : "bg-white/10 text-white hover:bg-white/15"
                      }`}
                      title={callScreenSharing ? "Stop sharing screen" : "Share screen"}
                    >
                      {callScreenSharing ? <MonitorOff size={16} /> : <Monitor size={16} />}
                      {callScreenSharing ? "Stop share" : "Share"}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={onEndCall}
                  className="inline-flex items-center gap-1.5 rounded-full bg-red-500 px-3 py-2 text-xs font-black text-white hover:bg-red-600 sm:gap-2 sm:px-4 sm:text-sm"
                >
                  <PhoneOff size={16} /> Hang up
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {toolPanel && (
        <div className="mx-2 mt-2 max-h-[45dvh] max-w-4xl overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-3 shadow-xl dark:border-zinc-800 dark:bg-zinc-900 sm:mx-auto sm:mt-3 sm:w-[92%] sm:p-4">
          <div className="mb-3 flex items-center justify-between">
            <p className="font-black text-zinc-950 dark:text-white">
              {toolPanel === "contact" && "Send contact"}
              {toolPanel === "poll" && "Create poll"}
              {toolPanel === "event" && "Add event"}
              {toolPanel === "sticker" && "Send sticker"}
              {toolPanel === "emoji" && "Pick emoji"}
            </p>
            <button onClick={() => setToolPanel(null)} className="rounded-full p-1 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
              <X size={18} />
            </button>
          </div>

          {toolPanel === "contact" && (
            <form onSubmit={submitContact} className="grid gap-2 sm:grid-cols-3">
              <input
                value={contactForm.name}
                onChange={(event) => setContactForm((form) => ({ ...form, name: event.target.value }))}
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
                placeholder="Contact name"
                required
              />
              <input
                value={contactForm.phone}
                onChange={(event) => setContactForm((form) => ({ ...form, phone: event.target.value }))}
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
                placeholder="Phone number"
                required
              />
              <input
                value={contactForm.email}
                onChange={(event) => setContactForm((form) => ({ ...form, email: event.target.value }))}
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
                placeholder="Email optional"
              />
              <button className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-black text-white sm:col-span-3">
                Send contact
              </button>
            </form>
          )}

          {toolPanel === "poll" && (
            <form onSubmit={submitPoll} className="space-y-2">
              <input
                value={pollForm.question}
                maxLength={300}
                onChange={(event) => setPollForm((form) => ({ ...form, question: event.target.value }))}
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
                placeholder="Poll question"
                required
              />
              {pollForm.options.map((option, index) => (
                <input
                  key={index}
                  value={option}
                  onChange={(event) =>
                    setPollForm((form) => ({
                      ...form,
                      options: form.options.map((item, itemIndex) => (itemIndex === index ? event.target.value : item))
                    }))
                  }
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
                  placeholder={`Option ${index + 1}`}
                  required={index < 2}
                />
              ))}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPollForm((form) => ({ ...form, options: [...form.options, ""] }))}
                  disabled={pollForm.options.length >= 20}
                  className="rounded-xl border border-zinc-200 px-4 py-2 text-sm font-black text-zinc-600 dark:border-zinc-800 dark:text-zinc-200"
                >
                  Add option
                </button>
                <button className="flex-1 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-black text-white">
                  Send poll
                </button>
              </div>
            </form>
          )}

          {toolPanel === "event" && (
            <form onSubmit={submitEvent} className="grid gap-2 sm:grid-cols-2">
              <input
                value={eventForm.title}
                onChange={(event) => setEventForm((form) => ({ ...form, title: event.target.value }))}
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950 sm:col-span-2"
                placeholder="Event title"
                required
              />
              <input
                value={eventForm.date}
                onChange={(event) => setEventForm((form) => ({ ...form, date: event.target.value }))}
                type="date"
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
                required
              />
              <input
                value={eventForm.time}
                onChange={(event) => setEventForm((form) => ({ ...form, time: event.target.value }))}
                type="time"
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
              />
              <input
                value={eventForm.location}
                onChange={(event) => setEventForm((form) => ({ ...form, location: event.target.value }))}
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950 sm:col-span-2"
                placeholder="Location optional"
              />
              <input
                value={eventForm.notes}
                onChange={(event) => setEventForm((form) => ({ ...form, notes: event.target.value }))}
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950 sm:col-span-2"
                placeholder="Notes optional"
              />
              <button className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-black text-white sm:col-span-2">
                Send event
              </button>
            </form>
          )}

          {toolPanel === "sticker" && (
            <div className="space-y-3">
              <div className="flex gap-2 overflow-x-auto pb-1">
                {stickerPacks.map((pack) => (
                  <button
                    key={pack.id}
                    onClick={() => setActiveStickerPack(pack.id)}
                    className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-black transition ${
                      activeStickerPack === pack.id
                        ? "bg-emerald-500 text-white"
                        : "border border-zinc-200 text-zinc-500 hover:border-emerald-300 dark:border-zinc-800 dark:text-zinc-300"
                    }`}
                  >
                    {pack.label}
                  </button>
                ))}
              </div>

              <div className="grid max-h-72 grid-cols-4 gap-2 overflow-y-auto sm:grid-cols-8">
                {stickerOptions.map((sticker) => (
                  <button
                    key={sticker}
                    onClick={() => sendSticker(sticker)}
                    className="flex min-h-16 items-center justify-center rounded-2xl border border-zinc-200 bg-zinc-50 p-3 text-center text-3xl transition hover:border-emerald-500 hover:bg-emerald-50 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-emerald-950/30"
                  >
                    <span className={sticker.length > 4 ? "text-xs font-black" : ""}>{sticker}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {toolPanel === "emoji" && (
            <div className="space-y-3">
              <input
                value={emojiQuery}
                onChange={(event) => setEmojiQuery(event.target.value)}
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-zinc-800 dark:bg-zinc-950"
                placeholder="Search emojis by category or paste emoji"
              />

              <div className="flex gap-2 overflow-x-auto pb-1">
                {recentEmojis.length > 0 && (
                  <button
                    onClick={() => {
                      setActiveEmojiCategory("recent");
                      setEmojiQuery("");
                    }}
                    className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-black transition ${
                      activeEmojiCategory === "recent"
                        ? "bg-emerald-500 text-white"
                        : "border border-zinc-200 text-zinc-500 hover:border-emerald-300 dark:border-zinc-800 dark:text-zinc-300"
                    }`}
                  >
                    Recent
                  </button>
                )}

                {emojiCategories.map((category) => (
                  <button
                    key={category.id}
                    onClick={() => {
                      setActiveEmojiCategory(category.id);
                      setEmojiQuery("");
                    }}
                    className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-black transition ${
                      activeEmojiCategory === category.id
                        ? "bg-emerald-500 text-white"
                        : "border border-zinc-200 text-zinc-500 hover:border-emerald-300 dark:border-zinc-800 dark:text-zinc-300"
                    }`}
                  >
                    {category.label}
                  </button>
                ))}
              </div>

              <div className="grid max-h-72 grid-cols-8 gap-1 overflow-y-auto sm:grid-cols-12">
                {emojiOptions.map((emoji) => (
                  <button
                    key={emoji}
                    onClick={() => appendEmoji(emoji)}
                    className="rounded-xl p-2 text-2xl transition hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              {emojiOptions.length === 0 && (
                <p className="py-8 text-center text-sm text-zinc-400">No emojis found.</p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="chatty-grid min-h-0 flex-1 overflow-y-auto px-2 py-3 sm:px-4 sm:py-5">
        <div className="mx-auto flex max-w-4xl flex-col gap-2 sm:gap-3">
          {filteredMessages.map((message) => (
            <MessageBubble
              key={message.id}
              message={message}
              isMine={message.senderId === currentUser.id}
              currentUserId={currentUser.id}
              onEdit={onEditMessage}
              onDelete={onDeleteMessage}
              onReact={onReactToMessage}
            />
          ))}

          {filteredMessages.length === 0 && (
            <p className="mt-10 text-center text-sm text-zinc-400">
              No messages found.
            </p>
          )}

          <div ref={messagesEndRef} />
        </div>
      </div>

      <footer className="border-t border-zinc-200 bg-white px-2 py-2 dark:border-zinc-800 dark:bg-zinc-950 sm:px-4 sm:py-3">
        <div className="mx-auto flex max-w-4xl items-center gap-1.5 sm:gap-2">
          <input
            ref={documentInputRef}
            type="file"
            className="hidden"
            accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt"
            multiple
            onChange={handleDocumentChange}
          />

          <input
            ref={mediaInputRef}
            type="file"
            className="hidden"
            accept="image/*,video/*"
            multiple
            onChange={handleMediaChange}
          />

          <input
            ref={cameraInputRef}
            type="file"
            className="hidden"
            accept="image/*,video/*"
            capture="environment"
            onChange={handleCameraChange}
          />

          <input
            ref={audioInputRef}
            type="file"
            className="hidden"
            accept="audio/*"
            onChange={handleAudioChange}
          />

          <button
            onClick={() => setToolPanel((panel) => (panel === "emoji" ? null : "emoji"))}
            className="rounded-full p-2.5 text-zinc-500 transition hover:bg-zinc-100 dark:hover:bg-zinc-900 sm:p-3"
            title="Emoji"
          >
            <Smile size={20} />
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setAttachMenuOpen((prev) => !prev)}
              className="rounded-full p-2.5 text-zinc-500 transition hover:bg-zinc-100 dark:hover:bg-zinc-900 sm:p-3"
              title="Attach"
            >
              <Paperclip size={20} />
            </button>

            {attachMenuOpen && (
              <div className="absolute bottom-12 left-0 z-50 w-72 max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl border border-zinc-200 bg-white p-2 shadow-2xl dark:border-zinc-800 dark:bg-[#111111] sm:bottom-14 sm:w-64">
                {attachmentOptions.map((item) => {
                  const Icon = item.icon;

                  return (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => {
                        item.onClick();
                        setAttachMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-4 rounded-xl px-4 py-3 text-left text-sm font-semibold text-zinc-800 transition hover:bg-zinc-100 dark:text-zinc-100 dark:hover:bg-zinc-900"
                    >
                      <Icon size={22} className={item.color} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <input
            value={text}
            onChange={(event) => onTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                onSend();
              }
            }}
            className="min-h-11 min-w-0 flex-1 rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm outline-none transition focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 dark:border-zinc-800 dark:bg-zinc-900 sm:min-h-12 sm:px-4 sm:py-3"
            placeholder="Type a message"
          />

          {text.trim() ? (
            <button
              onClick={onSend}
              disabled={uploading}
              className="rounded-full bg-emerald-500 p-2.5 text-white shadow-lg shadow-emerald-500/25 transition hover:bg-emerald-600 sm:p-3"
              title="Send"
            >
              <Send size={20} />
            </button>
          ) : (
            <button
              onClick={toggleVoiceRecording}
              disabled={uploading}
              className={`rounded-full p-2.5 text-white shadow-lg transition sm:p-3 ${
                recording
                  ? "bg-red-500 shadow-red-500/25 hover:bg-red-600"
                  : "bg-emerald-500 shadow-emerald-500/25 hover:bg-emerald-600"
              } disabled:cursor-not-allowed disabled:opacity-60`}
              title={recording ? "Stop and send voice message" : "Record voice message"}
            >
              <Mic size={20} />
            </button>
          )}
        </div>
      </footer>
    </section>
  );
}
