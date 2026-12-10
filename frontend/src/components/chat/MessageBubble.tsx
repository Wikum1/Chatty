import { format } from "date-fns";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useTheme } from "@/contexts/ThemeContext";
import { useOfflineMedia } from "./useOfflineMedia";
import { Dialog } from "@/components/common/Dialog";
import {
  BarChart3,
  CalendarDays,
  Check,
  CheckCheck,
  CheckSquare,
  Clock3,
  Copy,
  Edit3,
  FileText,
  Flag,
  Forward,
  Languages,
  ListChecks,
  AudioLines,
  MoreHorizontal,
  Pin,
  PinOff,
  ShieldAlert,
  SmilePlus,
  Sparkles,
  Star,
  Trash2,
  UserRound
} from "lucide-react";
import type { ChatMember, Message } from "@/lib/types";
import type { MessageIntent } from "./useMessageTools";
import { canShareText } from "@/lib/ai";
import { spamWarning } from "@/lib/spam";
import { AiTaskDialog } from "./AiDialogs";
import { AdvancedAiDialog } from "./AdvancedAiDialog";
import { AiMediaDialog } from "./AiMediaDialog";
import { usePaged } from "./usePaged";

type StructuredContent =
  | {
      kind: "document" | "video";
      title: string;
      fileName: string;
      mimeType?: string;
      size?: number;
    }
  | {
      kind: "contact";
      name: string;
      phone: string;
      email?: string;
    }
  | {
      kind: "poll";
      question: string;
      options: string[];
    }
  | {
      kind: "event";
      title: string;
      date: string;
      time?: string;
      location?: string;
      notes?: string;
    }
  | {
      kind: "image-sticker";
      label: string;
    }
  | {
      kind: "sticker";
      sticker: string;
      label?: string;
    };

function parseStructuredContent(content: string): StructuredContent | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || !("kind" in parsed)) return null;
    const fields = parsed as Record<string, unknown>;
    const hasText = (...keys: string[]) => keys.every((key) => typeof fields[key] === "string");
    const optionalText = (...keys: string[]) => keys.every((key) => fields[key] === undefined || typeof fields[key] === "string");
    switch (parsed.kind) {
      case "contact":
        return hasText("name", "phone") && optionalText("email") ? parsed as StructuredContent : null;
      case "poll":
        return hasText("question") && Array.isArray(fields.options) && fields.options.length >= 2 &&
          fields.options.every((option) => typeof option === "string") ? parsed as StructuredContent : null;
      case "event":
        return hasText("title", "date") && optionalText("time", "location", "notes") ? parsed as StructuredContent : null;
      case "sticker":
        return hasText("sticker") ? parsed as StructuredContent : null;
      case "image-sticker":
        return hasText("label") ? parsed as StructuredContent : null;
      case "document":
      case "video":
        return hasText("title", "fileName") && optionalText("mimeType") &&
          (fields.size === undefined || typeof fields.size === "number" && Number.isFinite(fields.size)) ?
          parsed as StructuredContent : null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

function formatBytes(size?: number) {
  if (!size) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function receiptStatus(message: Message, members: ChatMember[]) {
  const receipts = new Map(message.receipts?.filter(({ userId }) => userId !== message.senderId)
    .map((receipt) => [receipt.userId, receipt]));
  const originalAudience = message.clientMessageId ? [...receipts.keys()] : members
    .filter(({ userId, joinedAt }) => userId !== message.senderId && (!joinedAt || joinedAt <= message.createdAt))
    .map(({ userId }) => userId);
  if (!originalAudience.length) return "Sent";
  if (originalAudience.every((userId) => receipts.get(userId)?.seenAt)) return "Seen";
  if (originalAudience.every((userId) => receipts.get(userId)?.deliveredAt)) return "Delivered";
  return "Sent";
}

function EditHistory({ messageId }: { messageId: number }) {
  const page = usePaged<{ id: number; content: string; replacedAt: string }>(`/messages/${messageId}/revisions`);
  return <div className="feature-list">
    {page.busy && <p className="muted" role="status">Loading previous versions…</p>}
    {page.error && <p className="form-error" role="alert">{page.error}</p>}
    {!page.busy && !page.error && !page.entries.length && <p className="muted">No previous versions were saved.</p>}
    {page.entries.map((entry) => <article className="feature-entry" key={entry.id}>
      <time className="muted text-sm" dateTime={entry.replacedAt}>{new Date(entry.replacedAt).toLocaleString()}</time>
      <p className="whitespace-pre-wrap break-words" dir="auto">{entry.content}</p>
    </article>)}
  </div>;
}

function renderMessageText(message: Message) {
  const names = new Set(message.mentions?.map(({ username }) => username));
  if (!names.size) return message.content;
  const parts = [];
  let start = 0;
  for (const match of message.content.matchAll(/(?<![\p{L}\p{N}_.@])@([a-z0-9_]{3,24})(?![\p{L}\p{N}_])/giu)) {
    if (!names.has(match[1].toLowerCase())) continue;
    const index = match.index;
    parts.push(message.content.slice(start, index), <strong className="message-mention" key={index}>{match[0]}</strong>);
    start = index + match[0].length;
  }
  parts.push(message.content.slice(start));
  return parts;
}

export function MessageBubble({
  message,
  online,
  isMine,
  saveEditHistory,
  currentUserId,
  group,
  starred,
  canPin,
  canEdit,
  onAction,
  members,
  onEdit,
  onDelete,
  onReact,
  onAddAiReply,
  draftLength,
  spamWarnings,
  liveTranslation,
  translationLanguage,
  onSummarize,
  onReport
}: {
  message: Message;
  online: boolean;
  isMine: boolean;
  saveEditHistory: boolean;
  currentUserId: number;
  group: boolean;
  starred: boolean;
  canPin: boolean;
  canEdit: boolean;
  onAction: (action: MessageIntent) => void;
  members: ChatMember[];
  onEdit: (messageId: number, content: string) => void;
  onDelete: (messageId: number) => void;
  onReact: (messageId: number, emoji: string) => void;
  onAddAiReply: (text: string) => void;
  draftLength: number;
  spamWarnings: boolean;
  liveTranslation?: { source: string; text: string };
  translationLanguage?: string;
  onSummarize: () => void;
  onReport: () => void;
}) {
  const structured = useMemo(() => parseStructuredContent(message.content), [message.content]);
  const status = isMine ? receiptStatus(message, members) : undefined;
  const { mediaReady } = useAuth();
  const { lowData, t, language } = useTheme();
  const [failedAttachment, setFailedAttachment] = useState<string | null>(null);
  const [revealedAttachment, setRevealedAttachment] = useState<string | null>(null);
  const [action, setAction] = useState<"actions" | "edit" | "history" | "delete" | "react" | "reply" | "translate" | "transcribe" | "ai-file" | null>(null);
  const [expired, setExpired] = useState<string | null>(null);
  const aiFileTask = message.type === "IMAGE" && ["image/jpeg", "image/png", "image/webp"].includes(message.attachment?.mimeType ?? "") ? "image"
    : message.type === "FILE" && ["application/pdf", "text/plain"].includes(message.attachment?.mimeType ?? "") ? "document" : null;
  useEffect(() => {
    const timestamp = message.expiresAt;
    if (!timestamp) return;
    const end = Date.parse(timestamp);
    let timer: ReturnType<typeof setTimeout>;
    function check() {
      const remaining = end - Date.now();
      if (remaining <= 0) setExpired(timestamp ?? null);
      else timer = setTimeout(check, Math.min(remaining, 2147483647));
    }
    check();
    return () => clearTimeout(timer);
  }, [message.expiresAt]);
  const gone = message.deletedForEveryone || Boolean(message.expiresAt && expired === message.expiresAt);
  const canUseAi = !gone && !structured && canShareText(message);
  const warning = useMemo(() => spamWarnings && !isMine && !gone && !structured && message.type === "TEXT" &&
    !message.attachment && !message.attachmentUrl ? spamWarning(message.content) : null,
  [spamWarnings, isMine, gone, structured, message.type, message.attachment, message.attachmentUrl, message.content]);
  function run(intent: MessageIntent) {
    setAction(null);
    onAction(intent);
  }
  const attachmentKind = structured?.kind === "video" || structured?.kind === "document" ? structured : null;
  const attachmentUrl = message.attachment || message.attachmentUrl ? `/api/media/messages/${message.id}` : null;
  const offlineMedia = useOfflineMedia(message, attachmentUrl, online);
  const attachmentName = message.attachment?.fileName || attachmentKind?.fileName || "Document";
  const attachmentSize = message.attachment?.size ?? attachmentKind?.size;
  const video = message.attachment ? message.attachment.mimeType.startsWith("video/") : attachmentKind?.kind === "video";
  const remoteAttachment = online && mediaReady && attachmentUrl && failedAttachment !== attachmentUrl ? attachmentUrl : null;
  const visibleAttachment = remoteAttachment ?? (offlineMedia.available !== failedAttachment ? offlineMedia.available : null);
  const deferredMedia = lowData && !!visibleAttachment && revealedAttachment !== visibleAttachment &&
    (message.type === "IMAGE" || message.type === "AUDIO" || video);
  const optionCount = structured?.kind === "poll" ? structured.options.length : 0;
  const { pollVotes, myPollVote, groupedReactions, pollCounts } = useMemo(() => {
    const reactions = message.reactions || [];
    const byVoter = new Map<number, (typeof reactions)[number]>();
    const grouped: Record<string, number> = Object.create(null);
    for (const reaction of reactions) {
      if (!reaction.emoji.startsWith("poll:")) {
        grouped[reaction.emoji] = (grouped[reaction.emoji] ?? 0) + 1;
        continue;
      }
      const option = /^poll:(0|[1-9]\d*)$/.exec(reaction.emoji);
      if (!option || Number(option[1]) >= optionCount) continue;
      const previous = byVoter.get(reaction.userId);
      if (!previous || previous.id < reaction.id) byVoter.set(reaction.userId, reaction);
    }
    const votes = [...byVoter.values()];
    const counts: Record<string, number> = Object.create(null);
    for (const vote of votes) counts[vote.emoji] = (counts[vote.emoji] ?? 0) + 1;

    return {
      pollVotes: votes,
      myPollVote: votes.find((reaction) => reaction.userId === currentUserId)?.emoji,
      groupedReactions: grouped,
      pollCounts: counts
    };
  }, [message.reactions, currentUserId, optionCount]);

  function pollCount(index: number) {
    return pollCounts[`poll:${index}`] || 0;
  }

  return (
    <div className="message-row" data-mine={isMine}>
      <div className="message-unit">
        {!gone && <button type="button" className="icon-button message-actions"
          onClick={() => setAction("actions")} aria-label={t("Message actions")} title={t("Message actions")}>
          <MoreHorizontal size={18} />
        </button>}
        <div className="message-card">
          {!isMine && group && <p className="message-sender">{message.sender.name}</p>}
          {gone ? (
            <p className="text-sm italic opacity-70">{t(message.expiresAt ? "This message has expired" : "This message was deleted")}</p>
          ) : (
            <>
              {message.forwarded && <p className="message-forwarded"><Forward size={13} />{t("Forwarded")}</p>}
              {attachmentUrl && !visibleAttachment && (
                <p className="mb-2 text-sm opacity-80">{t(!online ? "Reconnect to open this attachment." : mediaReady ? "Attachment unavailable" : "Connecting to attachments…")}</p>
              )}
              {deferredMedia && <button type="button" className="btn-secondary media-load" onClick={() => setRevealedAttachment(visibleAttachment)}>
                {t("Load media")}{attachmentSize ? " · " + new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(attachmentSize / 1024) + " KiB" : ""}
              </button>}

              {message.type === "IMAGE" && visibleAttachment && !deferredMedia && (
                <img src={visibleAttachment}
                  alt={structured?.kind === "image-sticker" ? structured.label : message.attachment?.fileName || t("Shared photo")}
                  className={structured?.kind === "image-sticker" ? "message-media sticker-image" : "message-media"}
                  loading="lazy" decoding="async" onError={() => setFailedAttachment(visibleAttachment)} />
              )}

              {message.type === "AUDIO" && visibleAttachment && !deferredMedia && (
                <audio src={visibleAttachment} controls preload={lowData ? "none" : "metadata"} className="message-media" aria-label={message.attachment?.fileName || t("Shared audio")}
                  onError={() => setFailedAttachment(visibleAttachment)} />
              )}

              {message.type === "FILE" && visibleAttachment && video && !deferredMedia && (
                <video src={visibleAttachment} controls preload={lowData ? "none" : "metadata"} playsInline className="message-media" aria-label={attachmentName}
                  onError={() => setFailedAttachment(visibleAttachment)} />
              )}

              {message.type === "FILE" && visibleAttachment && !video && (
                <a
                  href={visibleAttachment}
                  download={attachmentName}
                  rel="noreferrer"
                  className="rich-card document-card"
                >
                  <FileText size={24} />
                  <span className="min-w-0">
                    <span className="block truncate">{attachmentName}</span>
                    <span className="block text-xs opacity-70">{formatBytes(attachmentSize) || "Document"}</span>
                  </span>
                </a>
              )}

              {structured?.kind === "contact" && (
                <div className="rich-card">
                  <div className="mb-2 flex items-center gap-2 font-black">
                    <UserRound size={18} /> Contact
                  </div>
                  <p className="text-sm font-bold">{structured.name}</p>
                  <p className="text-sm opacity-80">{structured.phone}</p>
                  {structured.email && <p className="text-xs opacity-70">{structured.email}</p>}
                </div>
              )}

              {structured?.kind === "poll" && (
                <div className="rich-card">
                  <div className="mb-2 flex items-center gap-2 font-black">
                    <BarChart3 size={18} /> Poll
                  </div>
                  <p className="mb-2 text-sm font-bold">{structured.question}</p>
                  <div className="space-y-1">
                    {structured.options.map((option, index) => {
                      const voteKey = `poll:${index}`;
                      const selected = myPollVote === voteKey;
                      const count = pollCount(index);

                      return (
                        <button
                          key={`${option}-${index}`}
                          type="button"
                          onClick={() => onReact(message.id, voteKey)}
                          className="poll-option"
                          aria-pressed={selected}
                        >
                          <span>{option}</span>
                          <span className="text-xs font-black opacity-80">
                            {selected ? "✓ " : ""}
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs opacity-70">{pollVotes.length} vote{pollVotes.length === 1 ? "" : "s"}</p>
                </div>
              )}

              {structured?.kind === "event" && (
                <div className="rich-card">
                  <div className="mb-2 flex items-center gap-2 font-black">
                    <CalendarDays size={18} /> Event
                  </div>
                  <p className="text-sm font-bold">{structured.title}</p>
                  <p className="text-sm opacity-80">
                    {structured.date}
                    {structured.time ? ` at ${structured.time}` : ""}
                  </p>
                  {structured.location && <p className="text-xs opacity-70">{structured.location}</p>}
                  {structured.notes && <p className="mt-2 text-sm opacity-80">{structured.notes}</p>}
                </div>
              )}

              {structured?.kind === "sticker" && (
                <p className="sticker-message">{structured.sticker}</p>
              )}

              {!structured && (!attachmentUrl || message.content !== attachmentName) && (
                <p className="message-text">{renderMessageText(message)}</p>
              )}
            </>
          )}

          {!gone && liveTranslation?.source === message.content && <div className="message-text mt-2 border-t border-current/20 pt-2">
            <small>AI translation</small>
            <p lang={translationLanguage}>{liveTranslation.text}</p>
          </div>}
          {warning && <div className="spam-warning"><ShieldAlert size={16} aria-hidden="true" />
            <p><strong>Possible spam</strong> {warning}</p>
          </div>}

          {!gone && Object.keys(groupedReactions).length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {Object.entries(groupedReactions).map(([emoji, count]) => (
                <span key={emoji} className="reaction-chip">
                  {emoji} {count > 1 ? count : ""}
                </span>
              ))}
            </div>
          )}

          <div className="message-meta">
            {!gone && starred && <Star size={12} fill="currentColor" aria-label="Starred" />}
            {!gone && message.pinnedAt && <Pin size={12} aria-label="Pinned" />}
            {!gone && message.expiresAt && <span title={"Expires " + new Date(message.expiresAt).toLocaleString()}>
              <Clock3 size={13} aria-label="Disappearing message" />
            </span>}
            <time dateTime={message.createdAt}>{format(new Date(message.createdAt), "h:mm a")}</time>
            {message.isEdited && <span>edited</span>}
            {status && !gone && (
              <span title={status} role="img" aria-label={status} className={status === "Seen" ? "receipt-seen" : ""}>
                {status === "Sent" ? <Check size={13} /> : <CheckCheck size={13} />}
              </span>
            )}
          </div>
        </div>

      </div>
      {canUseAi && (action === "reply" || action === "translate") && <AiTaskDialog key={message.content}
        kind={action} source={message.content} chatId={message.chatId} messageId={message.id}
        draftLength={draftLength} onAddToDraft={onAddAiReply} onClose={() => setAction(null)} />}
      {!gone && action === "transcribe" && message.type === "AUDIO" && attachmentUrl && <AdvancedAiDialog kind="transcribe"
        chatId={message.chatId} messageId={message.id} label={message.attachment?.fileName || "Voice message"}
        audioUrl={attachmentUrl} onClose={() => setAction(null)} />}
      {!gone && action === "ai-file" && aiFileTask && visibleAttachment && <AiMediaDialog
        file={{ chatId: message.chatId, messageId: message.id, label: attachmentName, url: visibleAttachment, task: aiFileTask }}
        onUseVoice={() => {}} onClose={() => setAction(null)} />}
      {action && !gone && action !== "reply" && action !== "translate" && action !== "transcribe" && action !== "ai-file" && <Dialog title={{
        actions: "Message actions", edit: "Edit message", history: "Edit history", delete: "Delete message?", react: "React to message"
      }[action]} onClose={() => setAction(null)}>
        {action === "actions" && <div className="message-action-list">
          <button type="button" className="btn-secondary" onClick={() => setAction("react")}><SmilePlus size={17} /> Add reaction</button>
          <button type="button" className="btn-secondary" onClick={() => run("copy")}><Copy size={17} /> Copy message</button>
          {canUseAi && <button type="button" className="btn-secondary" onClick={() => setAction("translate")}><Languages size={17} /> Translate message</button>}
          {canUseAi && !isMine && <button type="button" className="btn-secondary" onClick={() => setAction("reply")}><Sparkles size={17} /> Smart Reply</button>}
          {canUseAi && <button type="button" className="btn-secondary" onClick={() => { setAction(null); onSummarize(); }}><ListChecks size={17} /> Summarize message</button>}
          {offlineMedia.allowed && <button type="button" className="btn-secondary" disabled={offlineMedia.busy || (!offlineMedia.available && !offlineMedia.canSave)}
            onClick={() => void offlineMedia.toggle()}>{t(offlineMedia.busy ? "Working…" : offlineMedia.available ? "Remove offline copy" : "Save for offline")}</button>}
          {offlineMedia.error && <p className="form-error" role="alert">{t("Could not update the offline copy.")}</p>}
          {message.type === "AUDIO" && attachmentUrl && <button type="button" className="btn-secondary" onClick={() => setAction("transcribe")}>
            <AudioLines size={17} /> Voice-to-text
          </button>}
          {aiFileTask && visibleAttachment && <button type="button" className="btn-secondary" onClick={() => setAction("ai-file")}>
            <Sparkles size={17} />{aiFileTask === "image" ? "Describe image" : "Summarize document"}
          </button>}
          <button type="button" className="btn-secondary" onClick={() => run("forward")}><Forward size={17} /> Forward message</button>
          <button type="button" className="btn-secondary" onClick={() => run("star")}><Star size={17} /> {starred ? "Remove star" : "Star message"}</button>
          {canPin && <button type="button" className="btn-secondary" onClick={() => run("pin")}>
            {message.pinnedAt ? <PinOff size={17} /> : <Pin size={17} />}{message.pinnedAt ? "Unpin message" : "Pin message"}
          </button>}
          <button type="button" className="btn-secondary" onClick={() => run("select")}><CheckSquare size={17} /> Select message</button>
          {!isMine && <button type="button" className="btn-secondary" onClick={() => { setAction(null); onReport(); }}><Flag size={17} /> Report message</button>}
          {isMine && canEdit && !structured && <button type="button" className="btn-secondary" onClick={() => setAction("edit")}><Edit3 size={17} /> Edit</button>}
          {isMine && message.type === "TEXT" && message.isEdited && saveEditHistory &&
            <button type="button" className="btn-secondary" onClick={() => setAction("history")}><Clock3 size={17} /> Edit history</button>}
          {isMine && <button type="button" className="btn-secondary danger-text" onClick={() => setAction("delete")}><Trash2 size={17} /> Delete for everyone</button>}
        </div>}
        {action === "history" && (isMine && saveEditHistory
          ? <EditHistory key={message.editedAt} messageId={message.id} />
          : <p className="muted">Edit history has been turned off.</p>)}
        {action === "edit" && !canEdit && <p className="muted">Posting permissions have changed.</p>}
        {action === "edit" && canEdit && <form className="dialog-fields" onSubmit={(event) => {
          event.preventDefault();
          const value = String(new FormData(event.currentTarget).get("message") ?? "");
          if (value.trim()) { onEdit(message.id, value); setAction(null); }
        }}>
          <label className="field-label">Message<textarea key={message.id} name="message" className="form-input" rows={4}
            defaultValue={message.content} required /></label>
          <button type="submit" className="btn-primary">Save changes</button>
        </form>}
        {action === "delete" && <>
          <p className="muted">This will delete the message for everyone in the conversation.</p>
          <div className="dialog-actions">
            <button type="button" className="btn-secondary" onClick={() => setAction(null)}>Cancel</button>
            <button type="button" className="btn-secondary danger-text" onClick={() => { onDelete(message.id); setAction(null); }}>Delete message</button>
          </div>
        </>}
        {action === "react" && <form className="dialog-fields" onSubmit={(event) => {
          event.preventDefault();
          const value = String(new FormData(event.currentTarget).get("emoji") ?? "").trim();
          if (value) { onReact(message.id, value); setAction(null); }
        }}>
          <div className="reaction-options">
            {["👍", "❤️", "😂", "😮", "😢", "🎉"].map((emoji) => <button type="button" key={emoji} className="btn-secondary"
              onClick={() => { onReact(message.id, emoji); setAction(null); }}>{emoji}</button>)}
          </div>
          <label className="field-label">Custom emoji<input className="form-input" name="emoji" required /></label>
          <button type="submit" className="btn-primary">Add reaction</button>
        </form>}
      </Dialog>}
    </div>
  );
}
