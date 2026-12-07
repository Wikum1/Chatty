"use client";

import { useEffect, useState } from "react";
import { Bell, Check, Laptop, ShieldBan, Sparkles } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import { EmptyState, ListSkeleton } from "@/components/common/Feedback";
import { useSocket } from "@/contexts/SocketContext";
import { useToast } from "@/contexts/ToastContext";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { AccountSecurity } from "./AccountSecurity";
import { getChatDisplay } from "@/lib/chat";
import type { AccountPreferences, Chat, Message, User } from "@/lib/types";
import { excerpt } from "./AdvancedDialogs";
import { usePaged } from "./usePaged";

type Notice = { id: number; readAt: string | null; message: Message };
type Session = { id: string; current: boolean; userAgent: string; createdAt: string; expiresAt: string };
type Person = Pick<User, "id" | "name" | "avatarUrl">;
type Story = { id: number; userId: number; user: Person; content: string; private: boolean; isStatus: boolean; expiresAt: string };

export function NotificationCenter({ onClose, chats, user, onOpen }: {
  onClose: () => void; chats: Chat[]; user: User; onOpen: (chatId: number) => void;
}) {
  const { socket } = useSocket();
  const page = usePaged<Notice>("/users/notifications");
  const { reload } = page;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const refresh = (message: Message) => { if (message.senderId !== user.id) reload(); };
    socket?.on("receive_message", refresh);
    socket?.on("message_deleted", reload);
    socket?.on("chat_removed", reload);
    socket?.on("notifications_changed", reload);
    socket?.on("connect", reload);
    return () => {
      socket?.off("receive_message", refresh);
      socket?.off("message_deleted", reload);
      socket?.off("chat_removed", reload);
      socket?.off("notifications_changed", reload);
      socket?.off("connect", reload);
    };
  }, [socket, user.id, reload]);

  async function mark(notice?: Notice) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (!notice?.readAt) await apiFetch("/users/notifications", {
        method: "PATCH", body: JSON.stringify(notice ? { ids: [notice.id] } : { all: true })
      });
      if (notice) onOpen(notice.message.chatId);
      else if (!socket?.connected) reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update notifications.");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Notifications" onClose={onClose}>
    {page.entries.length > 0 && <button type="button" className="btn-secondary mb-2" onClick={() => void mark()} disabled={busy}>
      <Check size={16} /> Mark all as read
    </button>}
    {page.busy && !page.entries.length && <ListSkeleton rows={3} label="Loading notifications" />}
    {!page.busy && !page.entries.length && !page.error && <EmptyState title="You’re all caught up" icon={Bell} />}
    <div className="feature-list">
      {page.entries.map((entry) => {
        const message = entry.message;
        const chat = chats.find((item) => item.id === message.chatId);
        const sender = message.sender;
        return <button key={entry.id} className="feature-entry notification-entry" type="button"
          data-unread={!entry.readAt} onClick={() => void mark(entry)} disabled={busy}>
          <Avatar name={sender.name} image={sender.avatarUrl} size="sm" />
          <span className="feature-summary">
            <strong>{chat ? getChatDisplay(chat, user.id).title : sender.name}</strong>
            <span>{excerpt(message)}</span>
            <time className="muted" dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString()}</time>
          </span>
          {!entry.readAt && <span className="notification-dot" aria-label="Unread" />}
        </button>;
      })}
    </div>
    {page.hasMore && <button type="button" className="btn-secondary feature-more" onClick={() => void page.more()} disabled={page.busy}>Load more</button>}
    {(error || page.error) && <p className="form-error mt-2" role="alert">{error || page.error}</p>}
  </Dialog>;
}

export function AccountSettings({ preferences, onSave, onClose }: {
  preferences: AccountPreferences | null;
  onSave: (changes: Partial<AccountPreferences>) => Promise<void>;
  onClose: () => void;
}) {
  const { user, setUser } = useAuth();
  const [tab, setTab] = useState<"preferences" | "blocked" | "sessions" | "security">("preferences");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState<{ users?: Person[]; sessions?: Session[] }>({});
  const [target, setTarget] = useState<Session | null>(null);
  const [revision, setRevision] = useState(0);
  const notify = useToast();

  useEffect(() => {
    if (tab === "preferences" || tab === "security") return;
    const controller = new AbortController();
    setError("");
    const path = tab === "blocked" ? "/users/blocked" : "/auth/sessions";
    void apiFetch<typeof data>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
      .then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load your settings."); });
    return () => controller.abort();
  }, [tab, revision]);

  async function execute(action: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try { await action(); } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save your changes.");
    } finally { setBusy(false); }
  }

  function toggle(key: keyof AccountPreferences, value: boolean) {
    void execute(async () => {
      if (key === "browserNotifications" && value) {
        if (typeof Notification === "undefined") throw Error("Browser notifications are unavailable here.");
        const permission = await Notification.requestPermission();
        if (permission !== "granted") throw Error("Notifications are disabled in the browser permissions for Chatty.");
      }
      await onSave({ [key]: value });
    });
  }

  return <Dialog title="Account settings" onClose={onClose}>
    <div className="feature-tabs" role="group" aria-label="Account settings sections">
      {(["preferences", "blocked", "sessions", "security"] as const).map((view) => <button key={view} type="button" aria-pressed={tab === view}
        className="btn-secondary" onClick={() => { setTab(view); setData({}); setTarget(null); setError(""); }} disabled={busy}>
        {{ preferences: "Notifications and privacy", blocked: "Blocked users", sessions: "Sessions", security: "Security" }[view]}
      </button>)}
    </div>
    {tab === "security" && <AccountSecurity />}
    {tab === "preferences" && (preferences ? <div className="dialog-fields">
      <div className="feature-entry"><strong>Email verification</strong>
        <p className="muted text-sm">{user?.emailVerifiedAt ? "Your email is verified." : "Verify your email to enable password recovery."}</p>
        {!user?.emailVerifiedAt && <div className="dialog-actions">
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void execute(async () => {
            await apiFetch("/auth/email/request", { method: "POST", signal: AbortSignal.timeout(12000) });
            notify("Check your inbox for the verification link", "success");
          })}>Send verification email</button>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void execute(async () => {
            const latest = await apiFetch<{ user: User }>("/auth/me", { signal: AbortSignal.timeout(12000) });
            setUser(latest.user);
            if (!latest.user.emailVerifiedAt) notify("Open the verification link in your inbox first.");
          })}>Check status</button>
        </div>}
      </div>
      <div className="feature-entry"><strong>Notifications</strong>
        <label className="setting-check"><input type="checkbox" checked={preferences.browserNotifications} disabled={busy}
          onChange={(event) => toggle("browserNotifications", event.target.checked)} /> Browser notifications</label>
        <label className="setting-check"><input type="checkbox" checked={preferences.notificationSounds} disabled={busy}
          onChange={(event) => toggle("notificationSounds", event.target.checked)} /> Notification sounds</label>
        <p className="muted text-sm">Alerts work while Chatty is open.</p>
      </div>
      <div className="feature-entry"><strong>Presence privacy</strong>
        <label className="setting-check"><input type="checkbox" checked={preferences.discoverable} disabled={busy}
          onChange={(event) => toggle("discoverable", event.target.checked)} /> Include my profile in people search</label>
        <label className="setting-check"><input type="checkbox" checked={preferences.showOnline} disabled={busy}
          onChange={(event) => toggle("showOnline", event.target.checked)} /> Show when I’m online</label>
        <label className="setting-check"><input type="checkbox" checked={preferences.showLastSeen} disabled={busy}
          onChange={(event) => toggle("showLastSeen", event.target.checked)} /> Share my last seen time</label>
      </div>
    </div> : <p className="sidebar-note">Waiting for account preferences.</p>)}
    {tab === "blocked" && <>
      {!data.users && !error && <ListSkeleton rows={2} label="Loading blocked users" />}
      {data.users?.length === 0 && <EmptyState title="No blocked users" icon={ShieldBan} />}
      <div className="feature-list">
        {data.users?.map((person) => <div className="member-row feature-entry-inline" key={person.id}>
          <Avatar name={person.name} image={person.avatarUrl} size="sm" />
          <div><strong>{person.name}</strong></div>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void execute(async () => {
            await apiFetch("/users/block/" + person.id, { method: "DELETE" });
            setRevision((value) => value + 1);
            notify("Contact unblocked", "success");
          })}>Unblock</button>
        </div>)}
      </div>
    </>}
    {tab === "sessions" && <>
      {!data.sessions && !error && <ListSkeleton rows={2} label="Loading active sessions" />}
      <div className="feature-list">
        {data.sessions?.map((session) => <div className="feature-entry" key={session.id}>
          <strong className="feature-inline"><Laptop size={17} />{session.current ? "This session" : "Signed-in session"}</strong>
          <p className="feature-wrap">{session.userAgent}</p>
          <p className="muted text-sm">Signed in {new Date(session.createdAt).toLocaleString()}</p>
          {!session.current && <button className="btn-secondary danger-text" type="button" disabled={busy} onClick={() => setTarget(session)}>
            Sign out this session
          </button>}
        </div>)}
      </div>
      {target && <div className="member-confirm">
        <p>End this session on the other device?</p>
        <div className="dialog-actions">
          <button className="btn-secondary" type="button" disabled={busy} onClick={() => setTarget(null)}>Cancel</button>
          <button className="btn-secondary danger-text" type="button" disabled={busy} onClick={() => void execute(async () => {
            await apiFetch("/auth/sessions/" + target.id, { method: "DELETE" });
            setTarget(null);
            setRevision((value) => value + 1);
            notify("Session signed out", "success");
          })}>Confirm sign-out</button>
        </div>
      </div>}
    </>}
    {error && <p className="form-error mt-2" role="alert">{error}</p>}
  </Dialog>;
}

export function StoriesDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const [stories, setStories] = useState<Story[] | null>(null);
  const [privateStory, setPrivate] = useState(false);
  const [content, setContent] = useState("");
  const [kind, setKind] = useState("story");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const load = () => void apiFetch<{ stories: Story[] }>("/users/stories", {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
    }).then((value) => { if (!controller.signal.aborted) setStories(value.stories); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load stories."); });
    load();
    const timer = setInterval(load, 15000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [revision]);

  async function mutate(path: string, method: string, body?: object) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch(path, { method, body: body ? JSON.stringify(body) : undefined });
      if (method === "POST") setContent("");
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the story.");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Status and stories" onClose={onClose} description="Text updates expire after 24 hours.">
    <form className="dialog-fields" onSubmit={(event) => {
      event.preventDefault();
      void mutate("/users/stories", "POST", { content, private: privateStory, isStatus: kind === "status" });
    }}>
      <label className="field-label">Update type<select className="form-input" value={kind} onChange={(event) => setKind(event.target.value)}>
        <option value="story">Story</option><option value="status">My status</option>
      </select></label>
      <label className="field-label">Update<textarea className="form-input" rows={3} maxLength={400}
        value={content} onChange={(event) => setContent(event.target.value)} required /></label>
      <label className="field-label">Audience<select className="form-input" value={privateStory ? "private" : "chats"}
        onChange={(event) => setPrivate(event.target.value === "private")}>
        <option value="chats">People I share a chat with</option><option value="private">Only me</option>
      </select></label>
      <button type="submit" className="btn-primary" disabled={busy || !content.trim()}>{kind === "status" ? "Set status" : "Post story"}</button>
    </form>
    {!stories && !error && <ListSkeleton rows={2} label="Loading stories" />}
    {stories?.length === 0 && <EmptyState title="No current updates" icon={Sparkles} />}
    <div className="feature-list mt-3">
      {stories?.map((story) => <article className="feature-entry" key={story.id}>
        <div className="feature-inline"><Avatar name={story.user.name} image={story.user.avatarUrl} size="sm" />
          <strong>{story.user.name}</strong><span className="muted text-sm">{story.isStatus ? "Status" : "Story"}</span>
        </div>
        <p className="feature-wrap">{story.content}</p>
        <span className="muted text-sm">Expires {new Date(story.expiresAt).toLocaleString()}</span>
        {story.userId === user.id && <div className="feature-actions">
          <button className="btn-secondary" type="button" disabled={busy} onClick={() => void mutate("/users/stories/" + story.id,
            "PATCH", { private: !story.private })}>{story.private ? "Share with my chats" : "Make private"}</button>
          <button className="btn-secondary danger-text" type="button" disabled={busy}
            onClick={() => void mutate("/users/stories/" + story.id, "DELETE")}>Remove update</button>
        </div>}
      </article>)}
    </div>
    {error && <p className="form-error mt-2" role="alert">{error}</p>}
  </Dialog>;
}
