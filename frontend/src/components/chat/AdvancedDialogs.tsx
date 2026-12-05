"use client";

import { useEffect, useState } from "react";
import { ExternalLink, FileText, Images, PinOff, Star } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import { EmptyState, ListSkeleton } from "@/components/common/Feedback";
import { useAuth } from "@/contexts/AuthContext";
import { useSocket } from "@/contexts/SocketContext";
import { apiFetch } from "@/lib/api";
import { getChatDisplay, messagePreview } from "@/lib/chat";
import type { Chat, Message, User } from "@/lib/types";
import { usePaged } from "./usePaged";

export type ConversationTab = "about" | "pins" | "media" | "documents" | "links" | "appearance";
type ContentEntry = { message: Message; links: string[] };

export function excerpt(message: Message) {
  return message.type === "TEXT" ? messagePreview(message) : message.attachment?.fileName || messagePreview(message);
}

export function ForwardDialog({ messages, chats, user, onClose, onForwarded }: {
  messages: Message[];
  chats: Chat[];
  user: User;
  onClose: () => void;
  onForwarded: (messages: Message[]) => void;
}) {
  const [operationId] = useState(() => crypto.randomUUID());
  const [filter, setFilter] = useState("");
  const [destination, setDestination] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const normalized = filter.trim().toLocaleLowerCase();

  async function forward() {
    if (busy || !destination || !messages.length) return;
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch<{ messages: Message[] }>("/messages/" + messages[0].chatId + "/forward", {
        method: "POST",
        body: JSON.stringify({ destination, operationId, messageIds: messages.map((message) => message.id) })
      });
      onForwarded(response.messages);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not forward the selection.");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title={messages.length === 1 ? "Forward message" : "Forward messages"} onClose={() => { if (!busy) onClose(); }}>
    <div className="dialog-fields">
      <label className="field-label">Find a destination chat
        <input className="form-input" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} />
      </label>
      <div className="feature-list" role="group" aria-label="Destination chats">
        {chats.filter((chat) => getChatDisplay(chat, user.id).title.toLocaleLowerCase().includes(normalized))
          .map((chat) => {
            const display = getChatDisplay(chat, user.id);
            return <button type="button" key={chat.id} className="person-row"
              aria-pressed={destination === chat.id} disabled={busy} onClick={() => setDestination(chat.id)}>
              <Avatar name={display.title} image={display.image} size="sm" />
              <span><strong>{display.title}</strong><span className="muted">{chat.type === "GROUP" ? "Group" : "Direct chat"}</span></span>
            </button>;
          })}
        {!chats.some((chat) => getChatDisplay(chat, user.id).title.toLocaleLowerCase().includes(normalized)) &&
          <p className="sidebar-note">No chats match your search.</p>}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="button" className="btn-primary" disabled={busy || destination === null} onClick={() => void forward()}>
        {busy ? "Forwarding…" : messages.length === 1 ? "Forward message" : "Forward " + messages.length + " messages"}
      </button>
    </div>
  </Dialog>;
}

function MessageSummary({ message }: { message: Message }) {
  return <div className="feature-summary">
    <strong>{message.sender.name}</strong>
    <p>{excerpt(message)}</p>
    <time className="muted" dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString()}</time>
  </div>;
}

export function StarredDialog({ onClose, onOpenChat, chats, user }: {
  onClose: () => void;
  onOpenChat: (chatId: number) => void;
  chats: Chat[];
  user: User;
}) {
  const page = usePaged<Message>("/messages/starred");
  const { reload } = page;
  const { socket } = useSocket();
  const [working, setWorking] = useState<number | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    socket?.on("stars_changed", reload);
    socket?.on("message_deleted", reload);
    socket?.on("chat_removed", reload);
    return () => {
      socket?.off("stars_changed", reload);
      socket?.off("message_deleted", reload);
      socket?.off("chat_removed", reload);
    };
  }, [socket, reload]);

  async function unstar(message: Message) {
    if (working !== null) return;
    setWorking(message.id);
    setError("");
    try {
      await apiFetch("/messages/" + message.chatId + "/stars", {
        method: "PUT", body: JSON.stringify({ messageIds: [message.id], starred: false })
      });
      if (!socket?.connected) reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove the star.");
    } finally {
      setWorking(null);
    }
  }

  return <Dialog title="Starred messages" onClose={onClose}>
    {page.busy && !page.entries.length && <ListSkeleton rows={3} label="Loading starred messages" />}
    {(!page.busy && !page.entries.length && !page.error) && <EmptyState title="No starred messages yet" icon={Star} />}
    <div className="feature-list">
      {page.entries.map((message) => {
        const chat = chats.find((entry) => entry.id === message.chatId);
        return <div className="feature-entry" key={message.id}>
          <MessageSummary message={message} />
          <div className="feature-actions">
            {chat && <button type="button" className="btn-secondary" onClick={() => onOpenChat(chat.id)}>
              Open {getChatDisplay(chat, user.id).title}
            </button>}
            <button type="button" className="icon-button" aria-label="Remove star" title="Remove star" disabled={working !== null}
              onClick={() => void unstar(message)}><Star size={18} fill="currentColor" /></button>
          </div>
        </div>;
      })}
    </div>
    <PageControls page={page} />
    {error && <p className="form-error" role="alert">{error}</p>}
  </Dialog>;
}

function PageControls({ page }: { page: ReturnType<typeof usePaged<unknown>> }) {
  return <>
    {page.error && <div className="feature-error">
      <p className="form-error" role="alert">{page.error}</p>
      <button type="button" className="btn-secondary" onClick={page.reload} disabled={page.busy}>Try again</button>
    </div>}
    {page.hasMore && <button type="button" className="btn-secondary feature-more" onClick={() => void page.more()} disabled={page.busy}>
      {page.busy ? "Loading…" : "Load more"}
    </button>}
  </>;
}

function SharedAttachment({ message }: { message: Message }) {
  const { mediaReady } = useAuth();
  const [failed, setFailed] = useState(false);
  if (!message.attachment || !mediaReady || failed) {
    return <p className="muted text-sm" role="status">{failed || !message.attachment ? "Attachment unavailable" : "Connecting to private media…"}</p>;
  }
  const { mimeType, fileName } = message.attachment;
  const url = "/api/media/messages/" + message.id;
  if (mimeType.startsWith("image/")) {
    return <img className="gallery-media" src={url} alt={fileName} loading="lazy" onError={() => setFailed(true)} />;
  }
  if (mimeType.startsWith("video/")) {
    return <video className="gallery-media" src={url} controls playsInline preload="metadata" aria-label={fileName} onError={() => setFailed(true)} />;
  }
  if (mimeType.startsWith("audio/")) {
    return <audio className="gallery-media" src={url} controls preload="metadata" aria-label={fileName} onError={() => setFailed(true)} />;
  }
  return <a className="gallery-link" href={url} download={fileName}><FileText size={19} />{fileName}</a>;
}

export function ConversationContent({ chat, category, canPin }: {
  chat: Chat;
  category: Exclude<ConversationTab, "about" | "appearance">;
  canPin: boolean;
}) {
  const page = usePaged<ContentEntry>("/chats/" + chat.id + "/content/" + category);
  const { reload } = page;
  const { socket } = useSocket();
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  useEffect(() => {
    const refresh = (event: { chatId: number }) => {
      if (event.chatId === chat.id) reload();
    };
    socket?.on("conversation_content_changed", refresh);
    socket?.on("receive_message", refresh);
    socket?.on("message_deleted", refresh);
    return () => {
      socket?.off("conversation_content_changed", refresh);
      socket?.off("receive_message", refresh);
      socket?.off("message_deleted", refresh);
    };
  }, [chat.id, socket, reload]);

  async function unpin(id: number) {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      await apiFetch("/messages/" + chat.id + "/pins/" + id, { method: "PUT", body: JSON.stringify({ pinned: false }) });
      if (!socket?.connected) reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not unpin the message.");
    } finally {
      setWorking(false);
    }
  }

  return <section aria-label={category === "pins" ? "Pinned messages" : "Shared " + category}>
    {page.busy && !page.entries.length && <ListSkeleton rows={3} label="Loading conversation content" />}
    {!page.busy && !page.entries.length && !page.error &&
      <EmptyState title={category === "pins" ? "No pinned messages" : "No shared " + category} icon={Images} />}
    <div className="feature-list">
      {page.entries.map(({ message, links }) => <article className="feature-entry" key={message.id}>
        {category === "pins" && <MessageSummary message={message} />}
        {(category === "documents" || category === "media") && <SharedAttachment message={message} />}
        {category === "links" && links.map((url) => <a className="gallery-link" key={url} href={url}
          target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />{url}</a>)}
        {category === "pins" && canPin && <button type="button" className="btn-secondary" disabled={working}
          onClick={() => void unpin(message.id)}><PinOff size={16} />Unpin message</button>}
      </article>)}
    </div>
    <PageControls page={page} />
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
