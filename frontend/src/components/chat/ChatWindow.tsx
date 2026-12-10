"use client";

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  ArrowLeft,
  Archive,
  AtSign,
  BarChart3,
  CalendarDays,
  CalendarClock,
  Camera,
  CloudUpload,
  CircleAlert,
  CheckSquare,
  Copy,
  Forward,
  Info,
  ListChecks,
  ListTodo,
  Languages,
  MessageCircle,
  FileText,
  Flag,
  Headphones,
  Image as ImageIcon,
  Star,
  Trash2,
  Mic,
  MoreVertical,
  Paperclip,
  Phone,
  Pin,
  Search,
  Send,
  ShieldAlert,
  ShieldX,
  Smile,
  SmilePlus,
  Sparkles,
  User as UserIcon,
  Video,
  X,
} from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import { EmptyState } from "@/components/common/Feedback";
import { useTheme } from "@/contexts/ThemeContext";
import type { UploadKind } from "@/lib/api";
import { getChatDisplay } from "@/lib/chat";
import { emojiCategories, stickerPacks } from "@/lib/emojiData";
import type { Chat, ChatMember, Message, User } from "@/lib/types";
import type { ChatPreferences } from "@/lib/types";
import { MessageBubble } from "./MessageBubble";
import { useMessageSearch } from "./useMessageSearch";
import { useVoiceDraft } from "./useVoiceDraft";
import type { QueuedMessage } from "@/lib/messageQueue";
import { ForwardDialog } from "./AdvancedDialogs";
import { useMessageTools } from "./useMessageTools";
import { ScheduleDialog } from "./ScheduleDialog";
import { StickerPacks } from "./StickerPacks";
import { AiTaskDialog } from "./AiDialogs";
import { AdvancedAiDialog } from "./AdvancedAiDialog";
import { LiveTranslationDialog } from "./LiveTranslationDialog";
import { MeetingSummaryDialog } from "./MeetingSummaryDialog";
import { useLiveTranslation, type TranslationSetup } from "./useLiveTranslation";
import { ReportDialog, type ReportTarget } from "./ReportDialog";
import { aiTextLimit, canShareText, chooseAiText, type AiTextMessage } from "@/lib/ai";

type Props = {
  currentUser: User;
  selectedChat: Chat | null;
  chats: Chat[];
  preferences: ChatPreferences | null;
  saveEditHistory: boolean;
  onApplyMessages: (messages: Message[]) => void;
  messages: Message[];
  pendingMessages: QueuedMessage[];
  sendingMessageId: string | null;
  online: boolean;
  hasOlder: boolean;
  loadingOlder: boolean;
  loadingHistory: boolean;
  historyError: string;
  usingSavedHistory: boolean;
  onRetryHistory: () => void;
  onLoadOlder: () => Promise<void>;
  onVisibleMessages: (messages: Message[]) => void;
  getLatestMessage: (message: Message) => Message;
  onRecoverMessage: (id: string, retry: boolean) => Promise<void>;
  text: string;
  typingText: string;
  onTextChange: (value: string) => void;
  onSend: () => void;
  onUploadAndSendFile: (file: File, kind: UploadKind, optimize?: boolean) => Promise<boolean>;
  onSendStructuredMessage: (content: Record<string, unknown>) => Promise<boolean>;
  onSendStickerAsset: (sticker: { label: string; attachmentId: string }) => Promise<boolean>;
  onEditMessage: (messageId: number, content: string) => void;
  onDeleteMessage: (messageId: number) => void;
  onReactToMessage: (messageId: number, emoji: string) => void;
  onTogglePin?: () => void;
  onToggleArchive?: () => void;
  onBlockUser?: () => void;
  onBackToChats: () => void;
  onOpenDetails: () => void;
  onOpenBackups: () => void;
  onOpenPins: () => void;
  callBusy: boolean;
  onStartCall: (type: "voice" | "video") => void;
  onStartGroupCall: () => void;
};

const timelineDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function formatDay(value: string) {
  const day = new Date(value);
  return day.toDateString() === new Date().toDateString() ? "Today" : timelineDate.format(day);
}

function TimelineSkeleton() {
  return <div className="timeline-skeleton" role="status" aria-label="Loading messages" aria-busy="true">
    <i /><i /><i />
  </div>;
}

function formatRecordingSeconds(seconds: number) {
  const mins = Math.floor(seconds / 60).toString().padStart(2, "0");
  const secs = (seconds % 60).toString().padStart(2, "0");
  return `${mins}:${secs}`;
}

function droppedFileKind(file: File): UploadKind {
  if (file.type.startsWith("audio/")) return "audio";
  if (/^(image|video)\//.test(file.type)) return "media";
  if (!file.type || file.type === "application/octet-stream" || file.type === "application/ogg") {
    if (/\.(flac|m4a|mp3|ogg|oga|opus|wav|weba)$/i.test(file.name)) return "audio";
    if (/\.(bmp|gif|jpe?g|png|webp|mov|mp4|ogv|webm)$/i.test(file.name)) return "media";
  }
  return "document";
}

function queuedLabel(message: QueuedMessage) {
  if (message.kind === "voice") return "Voice message";
  if (message.file) return message.file.name;
  if (message.content.startsWith("{")) {
    try {
      const data = JSON.parse(message.content);
      if (data && typeof data === "object") {
        const label = data.title || data.question || data.name || data.sticker || data.label;
        if (typeof label === "string") return label;
      }
    } catch {}
  }
  return message.content;
}

function MentionPicker({ members, currentUserId, onChoose }: {
  members: ChatMember[]; currentUserId: number; onChoose: (username: string) => void;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLocaleLowerCase().replace(/^@/, "");
  const matches = members.filter(({ user }) => user.id !== currentUserId && user.username &&
    (user.username.includes(term) || user.name.toLocaleLowerCase().includes(term)));
  return <div className="dialog-fields">
    <label className="field-label">Find group members<input className="form-input" type="search" maxLength={100}
      value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="feature-list">
      {matches.slice(0, 30).map(({ user }) => <button key={user.id} type="button" className="btn-secondary justify-self-start"
        onClick={() => { if (user.username) onChoose(user.username); }}>{user.name} (@{user.username})</button>)}
      {!matches.length && <p className="muted">No matching group members with usernames.</p>}
      {matches.length > 30 && <p className="muted text-sm">Search by name or username to narrow the list.</p>}
    </div>
  </div>;
}

export function ChatWindow({
  currentUser,
  selectedChat,
  chats,
  preferences,
  saveEditHistory,
  onApplyMessages,
  messages,
  pendingMessages,
  sendingMessageId,
  online,
  hasOlder,
  loadingOlder,
  loadingHistory,
  historyError,
  usingSavedHistory,
  onRetryHistory,
  onLoadOlder,
  onVisibleMessages,
  getLatestMessage,
  onRecoverMessage,
  text,
  typingText,
  onTextChange,
  onSend,
  onUploadAndSendFile,
  onSendStructuredMessage,
  onSendStickerAsset,
  onEditMessage,
  onDeleteMessage,
  onReactToMessage,
  onTogglePin,
  onToggleArchive,
  onBlockUser,
  onBackToChats,
  onOpenDetails,
  onOpenBackups,
  onOpenPins,
  callBusy,
  onStartCall,
  onStartGroupCall,
}: Props) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [messageQuery, setMessageQuery] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [miniPanel, setMiniPanel] = useState<string | null>(null);
  const [toolPanel, setToolPanel] = useState<"contact" | "poll" | "event" | "sticker" | "sticker-packs" | "emoji" | "mention" | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [writing, setWriting] = useState<{ chatId: number; source: string } | null>(null);
  const [advancedAi, setAdvancedAi] = useState<{ chatId: number; kind: "summary" | "search"; messages: AiTextMessage[] } | null>(null);
  const [jump, setJump] = useState<number | null>(null);
  const [spamWarnings, setSpamWarnings] = useState(false);
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  const spamKey = `chatty:spam-warnings:${currentUser.id}`;
  useEffect(() => {
    function restore() {
      try { setSpamWarnings(localStorage.getItem(spamKey) === "true"); } catch {}
    }
    function sync(event: StorageEvent) { if (event.key === spamKey || event.key === null) restore(); }
    restore();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [spamKey]);
  const dragDepth = useRef(0);
  const fileBatches = useRef(new Set<number>());
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const attachTrigger = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const messageSearchInput = useRef<HTMLInputElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const [contactForm, setContactForm] = useState({ name: "", phone: "", email: "" });
  const [pollForm, setPollForm] = useState({ question: "", options: ["", ""] });
  const [eventForm, setEventForm] = useState({ title: "", date: "", time: "", location: "", notes: "" });
  const [emojiQuery, setEmojiQuery] = useState("");
  const [activeEmojiCategory, setActiveEmojiCategory] = useState(emojiCategories[0].id);
  const [activeStickerPack, setActiveStickerPack] = useState(stickerPacks[0].id);
  const [recentEmojis, setRecentEmojis] = useState<string[]>([]);

  const documentInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const gifInputRef = useRef<HTMLInputElement | null>(null);
  const optimizePicker = useRef(false);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const { t, language, lowData } = useTheme();
  const chatId = selectedChat?.id;
  const [translationSetup, setTranslationSetup] = useState<TranslationSetup | null>(null);
  const [translationDialog, setTranslationDialog] = useState<number>();
  const [meetingDialog, setMeetingDialog] = useState<{ chatId: number; notes?: AiTextMessage[] }>();
  const liveTranslation = useLiveTranslation(translationSetup, chatId, currentUser.id);
  const voice = useVoiceDraft(chatId, setMiniPanel);
  const search = useMessageSearch(chatId, searchOpen ? messageQuery : "", online);
  const list = useRef<HTMLDivElement | null>(null);
  const sticky = useRef(true);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const currentChat = useRef(chatId);
  const voiceSubmitting = useRef<File | null>(null);
  const sendingCardFor = useRef(new Set<number>());
  const searchChat = useRef(chatId);
  const filteredMessages = useMemo(() => {
    if (!search.searching) return messages;
    const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const query = fold(messageQuery.trim());
    return (search.results ?? []).flatMap((original) => {
      const message = getLatestMessage(original);
      if (message.deletedForEveryone) return [];
      if (message.content === original.content || fold(message.content).includes(query) ||
        fold(message.attachment?.fileName ?? "").includes(query)) return [message];
      return [];
    });
  }, [search.searching, search.results, messageQuery, messages, getLatestMessage]);
  const tools = useMessageTools(selectedChat, filteredMessages, onApplyMessages);
  const { clear: clearSelection } = tools;
  currentChat.current = chatId;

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
  const lastVisibleId = filteredMessages.at(-1)?.id;
  const firstVisibleId = filteredMessages[0]?.id;
  const latestPendingId = pendingMessages.at(-1)?.id;
  const paginating = search.searching ? search.loading : loadingOlder;

  useLayoutEffect(() => {
    if (searchChat.current !== chatId) {
      searchChat.current = chatId;
      sticky.current = true;
      anchor.current = null;
      setSearchOpen(false);
      setMessageQuery("");
      setMoreOpen(false);
      setAttachMenuOpen(false);
      setToolPanel(null);
      setMiniPanel(null);
      setUploading(false);
      setDragging(false);
      dragDepth.current = 0;
      setConfirmBlock(false);
      setWriting(null);
      setReportTarget(null);
      setAdvancedAi(null);
      setJump(null);
      setScheduling(false);
      setTranslationSetup(null);
      setTranslationDialog(undefined);
      setMeetingDialog(undefined);
      clearSelection();
      setContactForm({ name: "", phone: "", email: "" });
      setPollForm({ question: "", options: ["", ""] });
      setEventForm({ title: "", date: "", time: "", location: "", notes: "" });
    }
  }, [chatId, clearSelection]);

  useEffect(() => {
    if (jump === null || search.searching) return;
    const frame = requestAnimationFrame(() => {
      const target = list.current?.querySelector<HTMLElement>(`[data-message-id="${jump}"]`);
      if (target) {
        target.scrollIntoView({ block: "center" });
        target.querySelector<HTMLElement>(".message-actions")?.focus({ preventScroll: true });
      }
      setJump(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [jump, search.searching]);

  useLayoutEffect(() => {
    const container = list.current;
    if (!container) return;
    if (anchor.current) {
      const saved = anchor.current;
      const item = container.querySelector(`[data-message-id="${saved.id}"]`);
      if (!paginating) {
        if (item) container.scrollTop += item.getBoundingClientRect().top - saved.top;
        anchor.current = null;
      }
    } else if (!search.searching && sticky.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [chatId, firstVisibleId, lastVisibleId, latestPendingId, search.searching, paginating]);

  useLayoutEffect(() => {
    if (search.searching && list.current) list.current.scrollTop = 0;
    anchor.current = null;
  }, [search.searching, messageQuery]);

  useEffect(() => {
    const container = list.current;
    if (!container || !filteredMessages.length) return;
    const visible = new Map(filteredMessages.map((message) => [String(message.id), message]));
    const targets = container.querySelectorAll<HTMLElement>("[data-message-id]");
    function report(nodes: Element[]) {
      const entries = nodes.flatMap((node) => {
        const message = visible.get((node as HTMLElement).dataset.messageId ?? "");
        return message ? [message] : [];
      });
      if (entries.length) onVisibleMessages(entries);
    }
    function inspect() {
      if (!container) return;
      const viewport = container.getBoundingClientRect();
      report([...targets].filter((node) => {
        const bounds = node.getBoundingClientRect();
        return Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top) >= 8;
      }));
    }
    const observer = new IntersectionObserver((entries) => {
      report(entries.filter((entry) => entry.intersectionRect.height >= 8).map((entry) => entry.target));
    }, { root: container, threshold: [0, 0.05] });
    targets.forEach((node) => observer.observe(node));
    window.addEventListener("focus", inspect);
    document.addEventListener("visibilitychange", inspect);
    return () => {
      observer.disconnect();
      window.removeEventListener("focus", inspect);
      document.removeEventListener("visibilitychange", inspect);
    };
  }, [filteredMessages, onVisibleMessages]);

  useEffect(() => {
    if (searchOpen) messageSearchInput.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    if (!moreOpen && !attachMenuOpen) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Element && event.target.closest("[data-chat-popover]")) return;
      setMoreOpen(false);
      setAttachMenuOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [moreOpen, attachMenuOpen]);

  if (!selectedChat) {
    return <section className="chat-window workspace-empty" aria-label={t("Conversation")}>
      <div className="workspace-empty-card">
        <div className="empty-orbit" aria-hidden="true"><MessageCircle size={37} strokeWidth={1.6} /></div>
        <h2>{t("Open a conversation")}</h2>
        <p className="muted">{t("Pick a chat or search for someone to start messaging.")}</p>
      </div>
    </section>;
  }

  const display = getChatDisplay(selectedChat, currentUser.id, language);
  const activeAi = advancedAi?.chatId === selectedChat.id ? advancedAi : null;
  const selectedAiMessages = tools.selecting ? chooseAiText(tools.selected) : [];
  const staleAi = activeAi?.messages.some((snapshot) => {
    const latest = messages.find((message) => message.id === snapshot.id) ?? filteredMessages.find((message) => message.id === snapshot.id);
    return !latest || latest.content !== snapshot.content || !canShareText(latest);
  }) ?? false;

  function openAi(kind: "summary" | "search", candidates: Message[]) {
    if (!selectedChat) return;
    const sources = chooseAiText(candidates);
    if (sources.length) setAdvancedAi({ chatId: selectedChat.id, kind, messages: sources });
  }

  function toggleSpamWarnings() {
    const enabled = !spamWarnings;
    setSpamWarnings(enabled);
    try { localStorage.setItem(spamKey, String(enabled)); } catch {}
  }
  const membership = selectedChat.members.find((member) => member.userId === currentUser.id);
  const channel = !!selectedChat.communityId;
  const canPost = (!channel && selectedChat.membersCanSend !== false) || membership?.role === "ADMIN";
  const canPin = selectedChat.type === "DIRECT" || membership?.role === "ADMIN" || (!channel && !!selectedChat.membersCanPin);
  const reportPeer = selectedChat.type === "DIRECT" ? selectedChat.members.find((member) => member.userId !== currentUser.id) : undefined;

  async function uploadFiles(files: FileList | null, kind?: UploadKind, optimize = false) {
    const selectedFiles = Array.from(files ?? []);
    if (!selectedFiles.length || !chatId || fileBatches.current.has(chatId)) return;
    fileBatches.current.add(chatId);
    setUploading(true);
    try {
      for (const file of selectedFiles) {
        const category = kind ?? droppedFileKind(file);
        await onUploadAndSendFile(file, category, optimize);
      }
    } finally {
      fileBatches.current.delete(chatId);
      if (currentChat.current === chatId) setUploading(false);
    }
  }

  function handleDrag(event: DragEvent<HTMLElement>, phase: "enter" | "over" | "leave" | "drop") {
    if (!canPost) {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    if (phase === "enter") {
      dragDepth.current++;
      setDragging(true);
    } else if (phase === "leave") {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    } else if (phase === "drop") {
      dragDepth.current = 0;
      setDragging(false);
      if (uploading) setMiniPanel("Wait for the current attachments to finish queuing.");
      else void uploadFiles(event.dataTransfer.files);
    } else {
      event.dataTransfer.dropEffect = uploading ? "none" : "copy";
    }
  }

  async function handleDocumentChange(event: React.ChangeEvent<HTMLInputElement>) {
    await uploadFiles(event.target.files, "document");
    event.target.value = "";
  }

  async function handleMediaChange(event: React.ChangeEvent<HTMLInputElement>) {
    const optimize = optimizePicker.current;
    optimizePicker.current = false;
    await uploadFiles(event.target.files, "media", optimize);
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

  async function sendVoiceDraft() {
    const preview = voice.preview;
    if (!preview || voiceSubmitting.current) return;
    voiceSubmitting.current = preview.file;
    setUploading(true);
    try {
      if (await onUploadAndSendFile(preview.file, "voice")) voice.clearPreview(preview.file);
    } finally {
      voiceSubmitting.current = null;
      if (currentChat.current === preview.chatId) setUploading(false);
    }
  }

  async function loadMore() {
    const container = list.current;
    if (!container || anchor.current) return;
    const viewport = container.getBoundingClientRect();
    const first = [...container.querySelectorAll<HTMLElement>("[data-message-id]")]
      .find((item) => item.getBoundingClientRect().bottom > viewport.top);
    if (first?.dataset.messageId) anchor.current = { id: first.dataset.messageId, top: first.getBoundingClientRect().top };
    if (search.searching) await search.loadOlder();
    else await onLoadOlder();
    if (anchor.current && !first) anchor.current = null;
  }

  async function sendCard(content: Record<string, unknown>) {
    if (!chatId || sendingCardFor.current.has(chatId)) return false;
    sendingCardFor.current.add(chatId);
    try {
      return await onSendStructuredMessage(content) && currentChat.current === chatId;
    } finally {
      sendingCardFor.current.delete(chatId);
    }
  }

  async function submitContact(event: React.FormEvent) {
    event.preventDefault();
    if (!contactForm.name.trim() || !contactForm.phone.trim()) return;

    if (!await sendCard({
      kind: "contact",
      name: contactForm.name.trim(),
      phone: contactForm.phone.trim(),
      email: contactForm.email.trim() || undefined
    })) return;
    setContactForm({ name: "", phone: "", email: "" });
    setToolPanel(null);
  }

  async function submitPoll(event: React.FormEvent) {
    event.preventDefault();
    const options = pollForm.options.map((option) => option.trim()).filter(Boolean);
    if (!pollForm.question.trim() || options.length < 2) return;
    if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
      setMiniPanel("Use a different label for each poll option.");
      return;
    }

    if (!await sendCard({
      kind: "poll",
      question: pollForm.question.trim(),
      options
    })) return;
    setPollForm({ question: "", options: ["", ""] });
    setToolPanel(null);
  }

  async function submitEvent(event: React.FormEvent) {
    event.preventDefault();
    if (!eventForm.title.trim() || !eventForm.date) return;

    if (!await sendCard({
      kind: "event",
      title: eventForm.title.trim(),
      date: eventForm.date,
      time: eventForm.time || undefined,
      location: eventForm.location.trim() || undefined,
      notes: eventForm.notes.trim() || undefined
    })) return;
    setEventForm({ title: "", date: "", time: "", location: "", notes: "" });
    setToolPanel(null);
  }

  async function sendSticker(sticker: string) {
    if (await sendCard({ kind: "sticker", sticker })) setToolPanel(null);
  }

  function insertMention(username: string) {
    const field = composer.current;
    if (!field) return;
    const before = text.slice(0, field.selectionStart);
    const after = text.slice(field.selectionEnd);
    const addition = (before && !/\s$/.test(before) ? " " : "") + "@" + username + " ";
    onTextChange(before + addition + after);
    setToolPanel(null);
    requestAnimationFrame(() => {
      if (currentChat.current !== selectedChat?.id || composer.current !== field) return;
      field.focus();
      field.setSelectionRange(before.length + addition.length, before.length + addition.length);
    });
  }

  const attachmentOptions = [
    {
      label: t("Document"),
      icon: FileText,
      color: "text-violet-500",
      onClick: () => documentInputRef.current?.click(),
    },
    {
      label: t("Photos & videos"),
      icon: ImageIcon,
      color: "text-sky-500",
      onClick: () => { optimizePicker.current = false; mediaInputRef.current?.click(); },
    },
    {
      label: t("Optimize photos & videos"),
      icon: CloudUpload,
      color: "text-sky-500",
      onClick: () => { optimizePicker.current = true; mediaInputRef.current?.click(); },
    },
    {
      label: t("GIF from device"),
      icon: ImageIcon,
      color: "text-pink-500",
      onClick: () => gifInputRef.current?.click(),
    },
    {
      label: t("Camera"),
      icon: Camera,
      color: "text-pink-500",
      onClick: () => cameraInputRef.current?.click(),
    },
    {
      label: t("Audio"),
      icon: Headphones,
      color: "text-orange-500",
      onClick: () => audioInputRef.current?.click(),
    },
    {
      label: t("Contact"),
      icon: UserIcon,
      color: "text-cyan-500",
      onClick: () => setToolPanel("contact"),
    },
    {
      label: t("Poll"),
      icon: BarChart3,
      color: "text-yellow-500",
      onClick: () => setToolPanel("poll"),
    },
    {
      label: t("Event"),
      icon: CalendarDays,
      color: "text-pink-500",
      onClick: () => setToolPanel("event"),
    },
    {
      label: t("New sticker"),
      icon: SmilePlus,
      color: "text-emerald-500",
      onClick: () => setToolPanel("sticker"),
    },
  ];

  return (
    <section className="chat-window" data-bubble={preferences?.bubbleTheme ?? undefined} aria-label={t("{title} conversation", { title: display.title })}
      onDragEnter={(event) => handleDrag(event, "enter")} onDragOver={(event) => handleDrag(event, "over")}
      onDragLeave={(event) => handleDrag(event, "leave")} onDrop={(event) => handleDrag(event, "drop")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || toolPanel || confirmBlock || scheduling || writing?.chatId === chatId || activeAi || reportTarget || tools.modal) return;
        if (moreOpen) { setMoreOpen(false); moreTrigger.current?.focus(); }
        else if (attachMenuOpen) { setAttachMenuOpen(false); attachTrigger.current?.focus(); }
        else if (searchOpen) { setMessageQuery(""); setSearchOpen(false); searchTrigger.current?.focus(); }
        else if (tools.selecting) tools.clear();
      }}>
      {!lowData && preferences?.wallpaperUrl && <div className="chat-wallpaper-container">
        <img className="chat-wallpaper" src={preferences.wallpaperUrl} alt="" referrerPolicy="no-referrer" decoding="async" />
      </div>}
      <header className="chat-header">
        <button type="button" onClick={onBackToChats} className="icon-button chat-back" aria-label={t("Back to chats")} title={t("Back to chats")}><ArrowLeft size={19} /></button>
        <button type="button" className="chat-identity" onClick={onOpenDetails} aria-label={t(channel ? "Channel info" : selectedChat.type === "GROUP" ? "Group info" : "Contact info")}>
          <Avatar name={display.title} image={display.image} online={display.online} />
          <span>
            <span className="chat-title">{display.title}</span>
            <span className="chat-subtitle" data-online={display.online || !!typingText}>{typingText || display.subtitle}</span>
          </span>
        </button>
        <div className="chat-actions">
          {selectedChat.type === "DIRECT" && <>
            <button type="button" onClick={() => onStartCall("voice")} disabled={callBusy}
              className="icon-button" aria-label={t("Voice call")} title={t("Voice call")}><Phone size={18} /></button>
            <button type="button" onClick={() => onStartCall("video")} disabled={callBusy}
              className="icon-button" aria-label={t("Video call")} title={t("Video call")}><Video size={19} /></button>
          </>}
          {selectedChat.type === "GROUP" && !channel && <button type="button" onClick={onStartGroupCall} disabled={callBusy}
            className="icon-button" aria-label={t("Group call")} title={t("Group call")}><Phone size={18} /></button>}
          <button type="button" ref={searchTrigger} onClick={() => setSearchOpen((value) => !value)}
            className="icon-button" aria-label={t("Search messages")} title={t("Search messages")} aria-expanded={searchOpen}><Search size={19} /></button>
          <div className="chat-more" data-chat-popover>
            <button type="button" ref={moreTrigger} onClick={() => { setMoreOpen((value) => !value); setAttachMenuOpen(false); }}
              className="icon-button" aria-label={t("Conversation actions")} title={t("Conversation actions")} aria-expanded={moreOpen}><MoreVertical size={20} /></button>
            {moreOpen && <div className="floating-menu">
              <button type="button" onClick={() => { setMoreOpen(false); moreTrigger.current?.focus(); onOpenDetails(); }}>
                <Info size={17} /> {t(channel ? "Channel info" : selectedChat.type === "GROUP" ? "Group info" : "Contact info")}
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); moreTrigger.current?.focus(); onOpenPins(); }}>
                <Pin size={17} /> {t("Pinned messages")}
              </button>
              {canPost && <button type="button" onClick={() => { setMoreOpen(false); moreTrigger.current?.focus(); setScheduling(true); }}>
                <CalendarClock size={17} /> {t("Scheduled messages")}
              </button>}
              <button type="button" onClick={() => { setMoreOpen(false); moreTrigger.current?.focus(); onOpenBackups(); }}>
                <CloudUpload size={17} /> {t("Chat backups")}
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); moreTrigger.current?.focus(); setTranslationDialog(selectedChat.id); }}>
                <Languages size={17} /> {t(liveTranslation.active ? "Live translation on" : "Live translation")}
              </button>
              {selectedChat.type === "GROUP" && !channel && selectedChat.members.length >= 2 && selectedChat.members.length <= 20 &&
                <button type="button" onClick={() => {
                  setMoreOpen(false); moreTrigger.current?.focus(); setMeetingDialog({ chatId: selectedChat.id });
                }}><ListTodo size={17} /> {t("Meeting summaries")}</button>}
              <button type="button" onClick={() => { setMoreOpen(false); moreTrigger.current?.focus(); tools.start(); }}>
                <CheckSquare size={17} /> {t("Select messages")}
              </button>
              <button type="button" disabled={!messages.some(canShareText)} onClick={() => {
                setMoreOpen(false); moreTrigger.current?.focus(); openAi("summary", messages);
              }}><ListChecks size={17} /> {t("Summarize recent messages")}</button>
              <button type="button" role="switch" aria-checked={spamWarnings} onClick={() => {
                toggleSpamWarnings(); setMoreOpen(false); moreTrigger.current?.focus();
              }}><ShieldAlert size={17} /> Spam warnings {spamWarnings ? "on" : "off"}</button>
              <button type="button" onClick={() => { setMoreOpen(false); moreTrigger.current?.focus(); onTogglePin?.(); }}>
                <Pin size={17} />{membership?.isPinned ? "Unpin chat" : "Pin chat"}
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); moreTrigger.current?.focus(); onToggleArchive?.(); }}>
                <Archive size={17} />{membership?.isArchived ? "Unarchive chat" : "Archive chat"}
              </button>
              {selectedChat.type === "DIRECT" && <button type="button" className="danger-text" onClick={() => {
                setMoreOpen(false); moreTrigger.current?.focus(); setConfirmBlock(true);
              }}><ShieldX size={17} />Block user</button>}
              {reportPeer && <button type="button" onClick={() => {
                setMoreOpen(false); moreTrigger.current?.focus(); setReportTarget({ chatId: selectedChat.id, targetUserId: reportPeer.userId });
              }}><Flag size={17} /> Report account</button>}
            </div>}
          </div>
        </div>
      </header>

      {tools.selecting && <div className="selection-tray" role="group" aria-label="Bulk message actions">
        <strong role="status">{tools.selected.length}/{tools.limit} selected</strong>
        <button className="icon-button" aria-label="Copy selected" title="Copy selected" type="button" disabled={!tools.selected.length} onClick={tools.copySelection}><Copy size={17} /></button>
        <button className="icon-button" aria-label="Forward selected" title="Forward selected" type="button" disabled={!tools.selected.length} onClick={tools.forwardSelection}><Forward size={17} /></button>
        <button className="icon-button" aria-label="Summarize selected" type="button"
          title={selectedAiMessages.length !== tools.selected.length ? "Choose plain-text messages totaling up to 12,000 characters" : "Summarize selected"}
          disabled={!tools.selected.length || selectedAiMessages.length !== tools.selected.length}
          onClick={() => setAdvancedAi({ chatId: selectedChat.id, kind: "summary", messages: selectedAiMessages })}><ListChecks size={17} /></button>
        {selectedChat.type === "GROUP" && !channel && selectedChat.members.length >= 2 && selectedChat.members.length <= 20 &&
          <button type="button" className="icon-button" aria-label="Request consent for meeting notes"
            title={selectedAiMessages.length !== tools.selected.length || selectedAiMessages.some((message) => message.expiresAt)
              ? "Choose plain-text notes that do not disappear" : "Request consent for meeting notes"}
            disabled={!selectedAiMessages.length || selectedAiMessages.length !== tools.selected.length || selectedAiMessages.some((message) => message.expiresAt)}
            onClick={() => setMeetingDialog({ chatId: selectedChat.id, notes: selectedAiMessages })}><ListTodo size={17} /></button>}
        <button className="icon-button" aria-label="Star selected" title="Star selected" type="button" disabled={tools.busy || !tools.selected.length} onClick={() => tools.starSelection(true)}><Star size={17} /></button>
        <button className="icon-button" aria-label="Unstar selected" title="Unstar selected" type="button" disabled={tools.busy || !tools.selected.some((message) => tools.starred.has(message.id))} onClick={() => tools.starSelection(false)}><Star size={17} fill="currentColor" /></button>
        <button className="icon-button danger-text" aria-label="Delete selected" title="Delete selected" type="button"
          disabled={tools.busy || !tools.selected.length || tools.selected.some((message) => message.senderId !== currentUser.id)}
          onClick={tools.deleteSelection}><Trash2 size={17} /></button>
        <button className="icon-button" aria-label="Exit selection" title="Exit selection" type="button" onClick={tools.clear}><X size={17} /></button>
      </div>}
      {selectedChat.expirationSeconds && <div className="expiration-strip">
        <CalendarClock size={14} /> New messages disappear after {selectedChat.expirationSeconds < 86400
          ? "1 hour" : selectedChat.expirationSeconds / 86400 + (selectedChat.expirationSeconds === 86400 ? " day" : " days")}
      </div>}
      {liveTranslation.active && <div className="expiration-strip">
        <Languages size={14} /> <span role="status">{liveTranslation.error || "Live translation on"}</span>
        <button type="button" onClick={() => setTranslationSetup(null)}>Turn off</button>
      </div>}
      {translationDialog === selectedChat.id && <LiveTranslationDialog key={selectedChat.id} chatId={selectedChat.id}
        current={liveTranslation.active ? translationSetup : null} onChange={setTranslationSetup} onClose={() => setTranslationDialog(undefined)} />}
      {meetingDialog?.chatId === selectedChat.id && <MeetingSummaryDialog key={selectedChat.id} chatId={selectedChat.id}
        userId={currentUser.id} notes={meetingDialog.notes} onClose={() => setMeetingDialog(undefined)} />}
      {tools.modal?.kind === "forward" && <ForwardDialog messages={tools.modal.messages} chats={chats} user={currentUser}
        onClose={tools.close} onForwarded={tools.forwarded} />}
      {tools.modal?.kind === "delete" && <Dialog title={"Delete " + tools.modal.messages.length + " selected messages?"} onClose={tools.close}>
        <p className="muted">These messages will be deleted for everyone in the conversation.</p>
        <div className="dialog-actions">
          <button className="btn-secondary" type="button" disabled={tools.busy} onClick={tools.close}>Cancel</button>
          <button className="btn-secondary danger-text" type="button" disabled={tools.busy} onClick={() => void tools.removeSelection()}>Delete for everyone</button>
        </div>
      </Dialog>}
      {canPost && scheduling && <ScheduleDialog key={selectedChat.id} chatId={selectedChat.id} draft={text} onClose={() => setScheduling(false)}
        onScheduled={(content) => { if (content === text) onTextChange(""); }} />}
      {writing?.chatId === selectedChat.id && <AiTaskDialog kind="write" source={writing.source} currentDraft={text}
        onReplaceDraft={(replacement) => { if (text === writing.source) onTextChange(replacement); }} onClose={() => setWriting(null)} />}
      {reportTarget?.chatId === selectedChat.id && <ReportDialog target={reportTarget} onClose={() => setReportTarget(null)} />}
      {activeAi && <AdvancedAiDialog kind={activeAi.kind} chatId={activeAi.chatId} messages={activeAi.messages}
        initialQuery={activeAi.kind === "search" ? messageQuery : undefined} stale={staleAi} onClose={() => setAdvancedAi(null)}
        onJump={(id) => {
          setAdvancedAi(null); setMessageQuery(""); setSearchOpen(false); sticky.current = false; setJump(id);
        }} />}

      {confirmBlock && <Dialog title={"Block " + display.title + "?"}
        description="This contact will no longer be able to message or call you." onClose={() => setConfirmBlock(false)}>
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={() => setConfirmBlock(false)}>Cancel</button>
          <button type="button" className="btn-secondary danger-text" onClick={() => { setConfirmBlock(false); onBlockUser?.(); }}>Block user</button>
        </div>
      </Dialog>}

      {searchOpen && <div className="message-search">
        <div className="search-field">
          <Search size={16} aria-hidden="true" />
          <input type="search" ref={messageSearchInput} value={messageQuery} maxLength={200} aria-label="Search in this chat"
            onChange={(event) => setMessageQuery(event.target.value)} placeholder={t("Search in this chat")} />
        </div>
        <button type="button" className="icon-button" title={t("Search by meaning")} aria-label={t("Search by meaning")}
          disabled={!messages.some(canShareText)} onClick={() => openAi("search", messages)}><Sparkles size={18} /></button>
        <button type="button" className="icon-button" aria-label={t("Close message search")} onClick={() => {
          setMessageQuery(""); setSearchOpen(false); searchTrigger.current?.focus();
        }}><X size={18} /></button>
      </div>}

      {(!online || usingSavedHistory) && <div className="offline-strip" role="status">
        {t(usingSavedHistory ? "Showing saved history. Updates will sync when you reconnect." : "You’re offline. Messages will send when you reconnect.")}
      </div>}
      {dragging && <div className="drop-overlay" aria-hidden="true">
        <div><CloudUpload size={35} /><strong>Drop files to send to {display.title}</strong></div>
      </div>}

      {miniPanel && !toolPanel && (
        <div className="mx-2 mt-2 flex max-w-4xl items-center justify-between rounded-2xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300 sm:mx-auto sm:mt-3 sm:w-[92%] sm:px-4 sm:py-3">
          <span>{miniPanel}</span>
          <button
            aria-label="Dismiss message"
            onClick={() => setMiniPanel(null)}
            className="rounded-full p-1 hover:bg-emerald-500/10"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {uploading && (
        <div className="chat-feedback" role="status">
          Saving attachment…
        </div>
      )}

      {voice.recording && (
        <div className="voice-tray">
          <span className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" />
            Recording voice {formatRecordingSeconds(voice.seconds)}
          </span>
          <span className="flex items-center gap-2">
            <button
              type="button"
              onClick={voice.discard}
              className="btn-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={voice.stop}
              className="btn-primary"
            >
              Stop and preview
            </button>
          </span>
        </div>
      )}

      {voice.preview && (
        <div className="voice-tray">
          <span className="voice-preview-label"><Headphones size={17} /> Voice preview <span className="muted">{formatRecordingSeconds(voice.preview.seconds)}</span></span>
          <audio controls preload="metadata" src={voice.preview.url} aria-label="Voice message preview" className="voice-player" />
          <button type="button" onClick={voice.discard} disabled={uploading} className="btn-secondary">Discard</button>
          <button type="button" onClick={() => void sendVoiceDraft()} disabled={uploading}
            className="btn-primary">Send voice note</button>
        </div>
      )}

      {toolPanel && canPost && (
        <Dialog title={{ contact: "Share a contact", poll: "Create a poll", event: "Share an event",
          sticker: "Send a sticker", "sticker-packs": "Custom sticker packs", emoji: "Choose emoji",
          mention: "Mention a group member" }[toolPanel]} onClose={() => { setToolPanel(null); setMiniPanel(null); }}>
          {miniPanel && <p className="form-error mb-3" role="alert">{miniPanel}</p>}
          {toolPanel === "mention" && <MentionPicker members={selectedChat.members} currentUserId={currentUser.id} onChoose={insertMention} />}
          {toolPanel === "sticker-packs" && <StickerPacks onSend={async (sticker) => {
            const queued = await onSendStickerAsset(sticker);
            if (queued) setToolPanel(null);
            return queued;
          }} />}
          {toolPanel === "contact" && (
            <form onSubmit={submitContact} className="grid gap-2 sm:grid-cols-3">
              <input
                value={contactForm.name}
                onChange={(event) => setContactForm((form) => ({ ...form, name: event.target.value }))}
                className="form-input"
                placeholder="Contact name" aria-label="Contact name"
                required
              />
              <input
                value={contactForm.phone}
                onChange={(event) => setContactForm((form) => ({ ...form, phone: event.target.value }))}
                className="form-input"
                placeholder="Phone number" aria-label="Phone number" type="tel"
                required
              />
              <input
                value={contactForm.email}
                onChange={(event) => setContactForm((form) => ({ ...form, email: event.target.value }))}
                className="form-input"
                placeholder="Email optional" aria-label="Email optional" type="email"
              />
              <button className="btn-primary sm:col-span-3">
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
                className="form-input"
                placeholder="Poll question" aria-label="Poll question"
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
                  className="form-input"
                  placeholder={`Option ${index + 1}`} aria-label={`Option ${index + 1}`}
                  required={index < 2}
                />
              ))}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPollForm((form) => ({ ...form, options: [...form.options, ""] }))}
                  disabled={pollForm.options.length >= 20}
                  className="btn-secondary"
                >
                  Add option
                </button>
                <button className="btn-primary flex-1">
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
                className="form-input sm:col-span-2"
                placeholder="Event title" aria-label="Event title"
                required
              />
              <input
                value={eventForm.date}
                onChange={(event) => setEventForm((form) => ({ ...form, date: event.target.value }))}
                type="date" aria-label="Event date"
                className="form-input"
                required
              />
              <input
                value={eventForm.time}
                onChange={(event) => setEventForm((form) => ({ ...form, time: event.target.value }))}
                type="time" aria-label="Event time"
                className="form-input"
              />
              <input
                value={eventForm.location}
                onChange={(event) => setEventForm((form) => ({ ...form, location: event.target.value }))}
                className="form-input sm:col-span-2"
                placeholder="Location optional" aria-label="Location optional"
              />
              <input
                value={eventForm.notes}
                onChange={(event) => setEventForm((form) => ({ ...form, notes: event.target.value }))}
                className="form-input sm:col-span-2"
                placeholder="Notes optional" aria-label="Notes optional"
              />
              <button className="btn-primary sm:col-span-2">
                Send event
              </button>
            </form>
          )}

          {toolPanel === "sticker" && (
            <div className="space-y-3">
              <button type="button" className="btn-secondary" onClick={() => setToolPanel("sticker-packs")}>Custom sticker packs</button>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {stickerPacks.map((pack) => (
                  <button
                    key={pack.id} aria-pressed={activeStickerPack === pack.id}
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

              <div className="sticker-grid">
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
                className="form-input"
                placeholder="Search emojis by category or paste emoji" aria-label="Search emojis by category or paste emoji"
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
                    key={category.id} aria-pressed={activeEmojiCategory === category.id}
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

              <div className="emoji-grid">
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
        </Dialog>
      )}

      <div ref={list} onScroll={(event) => {
        if (search.searching) return;
        const container = event.currentTarget;
        sticky.current = container.scrollHeight - container.clientHeight - container.scrollTop < 100;
      }} className="chat-timeline" aria-label={t("Message history")}>
        <div className="chat-messages">
          {(search.searching ? search.hasOlder : hasOlder) && (
            <button type="button" onClick={() => void loadMore()} disabled={paginating}
              className="btn-secondary history-page">
              {paginating ? "Loading…" : search.searching ? "Older results" : "Load older messages"}
            </button>
          )}
          {search.searching && search.error && <p role="status" className="text-center text-sm text-zinc-500">{search.error}</p>}
          {filteredMessages.map((message, index) => (
            <Fragment key={message.id}>
              {!search.searching && (index === 0 ||
                new Date(filteredMessages[index - 1].createdAt).toDateString() !== new Date(message.createdAt).toDateString()) &&
                <div className="timeline-day"><time dateTime={message.createdAt}>{formatDay(message.createdAt)}</time></div>}
              <div data-message-id={message.id} className={tools.selecting ? "selectable-message" : undefined}>
                {tools.selecting && !message.deletedForEveryone && <input type="checkbox"
                  aria-label={"Select message " + message.id}
                  checked={tools.selected.some((item) => item.id === message.id)}
                  disabled={tools.selected.length >= tools.limit && !tools.selected.some((item) => item.id === message.id)}
                  onChange={() => tools.toggle(message)} />}
                <MessageBubble
                  message={message}
                  online={online}
                  liveTranslation={liveTranslation.translations?.get(message.id)}
                  translationLanguage={translationSetup?.language}
                  isMine={message.senderId === currentUser.id}
                  saveEditHistory={saveEditHistory}
                  currentUserId={currentUser.id}
                  group={selectedChat.type === "GROUP"}
                  starred={tools.starred.has(message.id)}
                  canPin={canPin}
                  canEdit={canPost}
                  onAction={(intent) => tools.action(intent, message)}
                  members={selectedChat.members}
                  onEdit={onEditMessage}
                  onDelete={onDeleteMessage}
                  onReact={onReactToMessage}
                  spamWarnings={spamWarnings}
                  onSummarize={() => openAi("summary", [message])}
                  onReport={() => setReportTarget({ chatId: selectedChat.id, targetUserId: message.senderId, messageId: message.id })}
                  draftLength={text.length}
                  onAddAiReply={(reply) => {
                    const updated = text ? `${text}\n${reply}` : reply;
                    if (updated.length <= aiTextLimit) onTextChange(updated);
                  }}
                />
              </div>
            </Fragment>
          ))}

          {filteredMessages.length === 0 && (
            search.searching ? (search.loading ? <TimelineSkeleton /> : !search.error && <EmptyState title="No matching messages" icon={Search} />)
              : loadingHistory && online ? <TimelineSkeleton />
              : historyError ? <EmptyState title="Couldn’t load messages" description={historyError} icon={CircleAlert}>
                <button type="button" className="btn-secondary" onClick={onRetryHistory}>Try again</button>
              </EmptyState>
              : !pendingMessages.length && <EmptyState title={online ? "Start the conversation" : "Message history unavailable"}
                description={online ? "Send a message to get things going." : "Connect to load previous messages. You can still queue a new message."} />
          )}

          {!search.searching && pendingMessages.map((entry) => (
            <div key={entry.id} data-queued-message={entry.id} className="queued-message">
              <p className="whitespace-pre-wrap break-words text-sm">{queuedLabel(entry)}</p>
              <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-xs text-white/90">
                <span role="status" title={entry.failure}>
                  {entry.failure ? `Failed · ${entry.failure}` : sendingMessageId === entry.id ? "Sending…" : online ? "Queued" : "Queued offline"}
                </span>
                {entry.failure && (
                  <>
                    <button type="button" className="font-semibold underline" onClick={() => void onRecoverMessage(entry.id, true)}>Retry</button>
                    <button type="button" className="underline" onClick={() => void onRecoverMessage(entry.id, false)}>Discard</button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {canPost ? <footer className="chat-footer">
        <div className="composer">
          <input
            key={`document:${chatId}`}
            ref={documentInputRef}
            type="file"
            className="hidden"
            accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt"
            multiple
            onChange={handleDocumentChange}
          />

          <input
            key={`media:${chatId}`}
            ref={mediaInputRef}
            type="file"
            className="hidden"
            accept="image/*,video/*"
            multiple
            onChange={handleMediaChange}
          />

          <input
            key={`camera:${chatId}`}
            ref={cameraInputRef}
            type="file"
            className="hidden"
            accept="image/*,video/*"
            capture="environment"
            onChange={handleCameraChange}
          />
          <input key={`gif:${chatId}`} ref={gifInputRef} type="file" className="hidden" accept=".gif,image/gif"
            multiple onChange={(event) => {
              const field = event.currentTarget;
              void uploadFiles(field.files, "media").finally(() => { field.value = ""; });
            }} />

          <input
            key={`audio:${chatId}`}
            ref={audioInputRef}
            type="file"
            className="hidden"
            accept="audio/*"
            onChange={handleAudioChange}
          />

          <button type="button" onClick={() => { setMiniPanel(null); setToolPanel("emoji"); }}
            className="icon-button" aria-label={t("Emoji")} title={t("Emoji")}><Smile size={20} /></button>

          <div className="composer-attachment" data-chat-popover>
            <button type="button" ref={attachTrigger} disabled={uploading}
              onClick={() => { setAttachMenuOpen((previous) => !previous); setMoreOpen(false); }}
              className="icon-button" aria-label={t("Attach")} title={t("Attach")} aria-expanded={attachMenuOpen}><Paperclip size={20} /></button>
            {attachMenuOpen && <div className="floating-menu attachment-menu">
              {selectedChat.type === "GROUP" && <button type="button" onClick={() => {
                setMiniPanel(null); setAttachMenuOpen(false); setToolPanel("mention");
              }}><AtSign size={19} /><span>{t("Mention member")}</span></button>}
              {attachmentOptions.map(({ label, icon: Icon, color, onClick }) => (
                <button key={label} type="button" onClick={() => {
                  attachTrigger.current?.focus(); setMiniPanel(null); setAttachMenuOpen(false); onClick();
                }}><Icon size={19} className={color} /><span>{label}</span></button>
              ))}
            </div>}
          </div>

          <textarea ref={composer} rows={1} value={text} aria-label={t("Message")}
            onChange={(event) => onTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!uploading) onSend();
              }
            }} className="composer-input" placeholder={t("Type a message")} />

          {text.trim() && <button type="button" className="icon-button" aria-label={t("Writing Assistant")}
            title={text.length > aiTextLimit ? "Writing Assistant supports drafts up to 4,000 characters" : "Writing Assistant"}
            disabled={text.length > aiTextLimit} onClick={() => setWriting({ chatId: selectedChat.id, source: text })}>
            <Sparkles size={19} />
          </button>}

          {text.trim() ? (
            <button
              type="button"
              onClick={() => { onSend(); composer.current?.focus(); }}
              disabled={uploading}
              className="btn-primary composer-send"
              title={t("Send")} aria-label={t("Send")}
            >
              <Send size={20} />
            </button>
          ) : (
            <button
              onClick={() => voice.recording ? voice.stop() : void voice.start()}
              disabled={uploading || voice.starting || !!voice.preview}
              type="button"
              className="btn-primary composer-send" data-recording={voice.recording}
              aria-label={t(voice.recording ? "Stop recording and preview" : "Record voice message")}
              title={t(voice.recording ? "Stop recording and preview" : "Record voice message")}
            >
              <Mic size={20} />
            </button>
          )}
        </div>
      </footer> : <footer className="chat-footer"><p className="channel-read-only muted">{t(channel ? "Only channel admins can post." : "Only group admins can post.")}</p></footer>}
    </section>
  );
}
