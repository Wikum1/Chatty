import { format } from "date-fns";
import { useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { Dialog } from "@/components/common/Dialog";
import {
  BarChart3,
  CalendarDays,
  Check,
  CheckCheck,
  Edit3,
  FileText,
  MoreHorizontal,
  SmilePlus,
  Trash2,
  UserRound
} from "lucide-react";
import type { ChatMember, Message } from "@/lib/types";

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

export function MessageBubble({
  message,
  isMine,
  currentUserId,
  group,
  members,
  onEdit,
  onDelete,
  onReact
}: {
  message: Message;
  isMine: boolean;
  currentUserId: number;
  group: boolean;
  members: ChatMember[];
  onEdit: (messageId: number, content: string) => void;
  onDelete: (messageId: number) => void;
  onReact: (messageId: number, emoji: string) => void;
}) {
  const structured = useMemo(() => parseStructuredContent(message.content), [message.content]);
  const status = isMine ? receiptStatus(message, members) : undefined;
  const { mediaReady } = useAuth();
  const [failedAttachment, setFailedAttachment] = useState<string | null>(null);
  const [action, setAction] = useState<"actions" | "edit" | "delete" | "react" | null>(null);
  const attachmentKind = structured?.kind === "video" || structured?.kind === "document" ? structured : null;
  const attachmentUrl = message.attachment || message.attachmentUrl ? `/api/media/messages/${message.id}` : null;
  const attachmentName = message.attachment?.fileName || attachmentKind?.fileName || "Document";
  const attachmentSize = message.attachment?.size ?? attachmentKind?.size;
  const video = message.attachment ? message.attachment.mimeType.startsWith("video/") : attachmentKind?.kind === "video";
  const visibleAttachment = mediaReady && attachmentUrl && failedAttachment !== attachmentUrl ? attachmentUrl : null;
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
        {!message.deletedForEveryone && <button type="button" className="icon-button message-actions"
          onClick={() => setAction(isMine ? "actions" : "react")} aria-label={isMine ? "Message actions" : "React to message"}
          title={isMine ? "Message actions" : "React to message"}>
          {isMine ? <MoreHorizontal size={18} /> : <SmilePlus size={17} />}
        </button>}
        <div className="message-card">
          {!isMine && group && <p className="message-sender">{message.sender.name}</p>}
          {message.deletedForEveryone ? (
            <p className="text-sm italic opacity-70">This message was deleted</p>
          ) : (
            <>
              {attachmentUrl && !visibleAttachment && (
                <p className="mb-2 text-sm opacity-80">{mediaReady ? "Attachment unavailable" : "Connecting to attachments…"}</p>
              )}

              {message.type === "IMAGE" && visibleAttachment && (
                <img src={visibleAttachment} alt={message.attachment?.fileName || "Shared photo"} className="message-media"
                  onError={() => setFailedAttachment(visibleAttachment)} />
              )}

              {message.type === "AUDIO" && visibleAttachment && (
                <audio src={visibleAttachment} controls preload="metadata" className="message-media" aria-label={message.attachment?.fileName || "Shared audio"}
                  onError={() => setFailedAttachment(visibleAttachment)} />
              )}

              {message.type === "FILE" && visibleAttachment && video && (
                <video src={visibleAttachment} controls preload="metadata" playsInline className="message-media" aria-label={attachmentName}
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
                <p className="message-text">{message.content}</p>
              )}
            </>
          )}

          {Object.keys(groupedReactions).length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {Object.entries(groupedReactions).map(([emoji, count]) => (
                <span key={emoji} className="reaction-chip">
                  {emoji} {count > 1 ? count : ""}
                </span>
              ))}
            </div>
          )}

          <div className="message-meta">
            <time dateTime={message.createdAt}>{format(new Date(message.createdAt), "h:mm a")}</time>
            {message.isEdited && <span>edited</span>}
            {status && !message.deletedForEveryone && (
              <span title={status} role="img" aria-label={status} className={status === "Seen" ? "receipt-seen" : ""}>
                {status === "Sent" ? <Check size={13} /> : <CheckCheck size={13} />}
              </span>
            )}
          </div>
        </div>

      </div>
      {action && !message.deletedForEveryone && <Dialog title={{
        actions: "Message actions", edit: "Edit message", delete: "Delete message?", react: "React to message"
      }[action]} onClose={() => setAction(null)}>
        {action === "actions" && <div className="message-action-list">
          <button type="button" className="btn-secondary" onClick={() => setAction("react")}><SmilePlus size={17} /> Add reaction</button>
          {!structured && <button type="button" className="btn-secondary" onClick={() => setAction("edit")}><Edit3 size={17} /> Edit</button>}
          <button type="button" className="btn-secondary danger-text" onClick={() => setAction("delete")}><Trash2 size={17} /> Delete for everyone</button>
        </div>}
        {action === "edit" && <form className="dialog-fields" onSubmit={(event) => {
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
