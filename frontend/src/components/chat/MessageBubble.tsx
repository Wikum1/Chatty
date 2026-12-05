import { format } from "date-fns";
import { useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import {
  BarChart3,
  CalendarDays,
  Check,
  CheckCheck,
  Edit3,
  FileText,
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

function cardClass(isMine: boolean) {
  return `mb-1 rounded-2xl p-3 ${isMine ? "bg-white/15" : "bg-zinc-100 dark:bg-zinc-800"}`;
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
  members,
  onEdit,
  onDelete,
  onReact
}: {
  message: Message;
  isMine: boolean;
  currentUserId: number;
  members: ChatMember[];
  onEdit: (messageId: number, content: string) => void;
  onDelete: (messageId: number) => void;
  onReact: (messageId: number, emoji: string) => void;
}) {
  const structured = useMemo(() => parseStructuredContent(message.content), [message.content]);
  const status = isMine ? receiptStatus(message, members) : undefined;
  const { mediaReady } = useAuth();
  const [failedAttachment, setFailedAttachment] = useState<string | null>(null);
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

  function editMessage() {
    if (structured) return;

    const nextContent = window.prompt("Edit message", message.content);
    if (nextContent && nextContent.trim()) onEdit(message.id, nextContent);
  }

  function deleteMessage() {
    const confirmed = window.confirm("Delete this message for everyone?");
    if (confirmed) onDelete(message.id);
  }

  function react() {
    const emoji = window.prompt("Add reaction emoji", "💚");
    if (emoji && emoji.trim()) onReact(message.id, emoji.trim());
  }

  function pollCount(index: number) {
    return pollCounts[`poll:${index}`] || 0;
  }

  return (
    <div className={`group flex ${isMine ? "justify-end" : "justify-start"}`}>
      <div className="flex max-w-[88%] items-end gap-1.5 sm:max-w-[78%] sm:gap-2">
        {!isMine && !message.deletedForEveryone && (
          <button onClick={react} className="mb-2 rounded-full bg-white p-1.5 text-zinc-400 opacity-0 shadow transition hover:text-emerald-500 group-hover:opacity-100 dark:bg-zinc-900">
            <SmilePlus size={15} />
          </button>
        )}

        <div
          className={`rounded-3xl px-4 py-2 shadow-sm ${
            isMine
              ? "rounded-br-md bg-emerald-500 text-white shadow-emerald-500/20"
              : "rounded-bl-md border border-zinc-200 bg-white text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-50"
          }`}
        >
          {message.deletedForEveryone ? (
            <p className="text-sm italic opacity-70">This message was deleted</p>
          ) : (
            <>
              {attachmentUrl && !visibleAttachment && (
                <p className="mb-2 text-sm opacity-80">{mediaReady ? "Attachment unavailable" : "Connecting to attachments…"}</p>
              )}

              {message.type === "IMAGE" && visibleAttachment && (
                <img src={visibleAttachment} alt="Chat image" className="mb-2 max-h-72 rounded-2xl object-cover"
                  onError={() => setFailedAttachment(visibleAttachment)} />
              )}

              {message.type === "AUDIO" && visibleAttachment && (
                <audio src={visibleAttachment} controls preload="metadata" className="mb-2 max-w-full"
                  onError={() => setFailedAttachment(visibleAttachment)} />
              )}

              {message.type === "FILE" && visibleAttachment && video && (
                <video src={visibleAttachment} controls preload="metadata" className="mb-2 max-h-80 max-w-full rounded-2xl"
                  onError={() => setFailedAttachment(visibleAttachment)} />
              )}

              {message.type === "FILE" && visibleAttachment && !video && (
                <a
                  href={visibleAttachment}
                  download={attachmentName}
                  rel="noreferrer"
                  className={`mb-2 flex items-center gap-3 rounded-2xl p-3 text-sm font-bold ${
                    isMine ? "bg-white/15 text-white" : "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-50"
                  }`}
                >
                  <FileText size={24} />
                  <span className="min-w-0">
                    <span className="block truncate">{attachmentName}</span>
                    <span className="block text-xs opacity-70">{formatBytes(attachmentSize) || "Document"}</span>
                  </span>
                </a>
              )}

              {structured?.kind === "contact" && (
                <div className={cardClass(isMine)}>
                  <div className="mb-2 flex items-center gap-2 font-black">
                    <UserRound size={18} /> Contact
                  </div>
                  <p className="text-sm font-bold">{structured.name}</p>
                  <p className="text-sm opacity-80">{structured.phone}</p>
                  {structured.email && <p className="text-xs opacity-70">{structured.email}</p>}
                </div>
              )}

              {structured?.kind === "poll" && (
                <div className={cardClass(isMine)}>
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
                          className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-sm transition ${
                            selected
                              ? isMine
                                ? "border-white bg-white/20"
                                : "border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300"
                              : isMine
                                ? "border-white/25 hover:bg-white/10"
                                : "border-zinc-200 hover:border-emerald-400 dark:border-zinc-700"
                          }`}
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
                <div className={cardClass(isMine)}>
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
                <p className="px-1 py-2 text-6xl leading-none">{structured.sticker}</p>
              )}

              {!structured && (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{message.content}</p>
              )}
            </>
          )}

          {Object.keys(groupedReactions).length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {Object.entries(groupedReactions).map(([emoji, count]) => (
                <span key={emoji} className={`rounded-full px-2 py-0.5 text-[11px] font-black ${isMine ? "bg-white/20 text-white" : "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"}`}>
                  {emoji} {count > 1 ? count : ""}
                </span>
              ))}
            </div>
          )}

          <div className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${isMine ? "text-white/75" : "text-zinc-400"}`}>
            <span>{format(new Date(message.createdAt), "h:mm a")}</span>
            {message.isEdited && <span>edited</span>}
            {status && !message.deletedForEveryone && (
              <span title={status} aria-label={status} className={status === "Seen" ? "text-sky-200" : ""}>
                {status === "Sent" ? <Check size={13} /> : <CheckCheck size={13} />}
              </span>
            )}
          </div>
        </div>

        {isMine && !message.deletedForEveryone && (
          <div className="mb-1 flex gap-1 opacity-0 transition group-hover:opacity-100">
            {!structured && (
              <button onClick={editMessage} className="rounded-full bg-white p-1.5 text-zinc-400 shadow transition hover:text-emerald-500 dark:bg-zinc-900" title="Edit">
                <Edit3 size={15} />
              </button>
            )}
            <button onClick={deleteMessage} className="rounded-full bg-white p-1.5 text-zinc-400 shadow transition hover:text-red-500 dark:bg-zinc-900" title="Delete">
              <Trash2 size={15} />
            </button>
            <button onClick={react} className="rounded-full bg-white p-1.5 text-zinc-400 shadow transition hover:text-emerald-500 dark:bg-zinc-900" title="React">
              <SmilePlus size={15} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
