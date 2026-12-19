"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Check, LogOut, Plus, Settings2, UserMinus, X } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import { ListSkeleton } from "@/components/common/Feedback";
import { InterfaceLanguageSelect, useTheme } from "@/contexts/ThemeContext";
import { usePwaInstall } from "@/contexts/PwaContext";
import { defaultAccent } from "@/lib/appearance";
import { apiFetch, uploadChatFile } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { getChatDisplay } from "@/lib/chat";
import type { Chat, ChatPreferences, PublicUser, User } from "@/lib/types";
import { usePeopleSearch } from "./usePeopleSearch";
import { ConversationContent, type ConversationTab } from "./AdvancedDialogs";
import { ContactCard } from "./ContactCard";
import { OfflineUnlock } from "./OfflineUnlock";

export type ProfileFields = { name: string; username: string; about: string; avatarUrl: string };

function PeoplePicker({ query, excluded, selected, onSelect, disabled }: {
  query: string;
  excluded?: number[];
  selected?: PublicUser[];
  onSelect: (person: PublicUser) => void;
  disabled?: boolean;
}) {
  const { users, error, busy } = usePeopleSearch(query);
  if (!query.trim()) return null;
  if (busy) return <ListSkeleton rows={2} label="Searching people" />;
  if (error) return <p className="form-error" role="alert">{error}</p>;
  const candidates = users.filter((person) => !excluded?.includes(person.id));

  return <div className="member-picker" aria-label="People search results">
    {!candidates.length && <p className="sidebar-note">No matching people to add.</p>}
    {candidates.map((person) => {
      const chosen = selected?.some((item) => item.id === person.id);
      return <button type="button" className="person-row" key={person.id} onClick={() => onSelect(person)}
        aria-pressed={selected ? !!chosen : undefined} disabled={disabled}>
        <Avatar name={person.name} image={person.avatarUrl} size="sm" />
        <strong>{person.name}</strong>
        {chosen ? <Check size={17} /> : <Plus size={17} />}
      </button>;
    })}
  </div>;
}

export function GroupDialog({ onClose, onCreate }: {
  onClose: () => void;
  onCreate: (title: string, memberIds: number[]) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<PublicUser[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function toggle(person: PublicUser) {
    setPeople((current) => current.some((item) => item.id === person.id)
      ? current.filter((item) => item.id !== person.id)
      : current.length < 250 ? [...current, person] : current);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !people.length) return;
    setBusy(true);
    setError("");
    try {
      await onCreate(title.trim(), people.map((person) => person.id));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create group.");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Create a group" description="Choose a name and at least one person." onClose={() => { if (!busy) onClose(); }}>
    <form className="dialog-fields" onSubmit={submit} aria-busy={busy}>
      <label className="field-label">Group name
        <input className="form-input" value={title} onChange={(event) => setTitle(event.target.value)} minLength={2} maxLength={191} required />
      </label>
      <label className="field-label">Find people
        <input className="form-input" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name or email" />
      </label>
      {!!people.length && <div className="member-chips" aria-label="Selected members">
        {people.map((person) => <button type="button" key={person.id} onClick={() => toggle(person)} aria-label={"Remove " + person.name + " from selection"}>{person.name}<X size={13} /></button>)}
      </div>}
      <PeoplePicker query={query} selected={people} onSelect={toggle} disabled={busy} />
      {error && <p role="alert" className="form-error">{error}</p>}
      <button className="btn-primary" type="submit" disabled={busy || title.trim().length < 2 || !people.length}>
        {busy ? "Creating…" : "Create group"}
      </button>
    </form>
  </Dialog>;
}

export function ProfileDialog({ user, onClose, onSave, onLogout, onAccountSettings, onBackups, adminAccess }: {
  user: User;
  onClose: () => void;
  onSave: (fields: ProfileFields) => Promise<void>;
  onLogout: () => Promise<void>;
  onAccountSettings: () => void;
  onBackups: () => void;
  adminAccess?: boolean;
}) {
  const { theme, setTheme, accent, setAccent, lowData, setLowData, t } = useTheme();
  const install = usePwaInstall();
  const { setUser, mediaReady, offlineHistory, offlineUnlocked, offlineSession, setOfflineHistory } = useAuth();
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function action(callback: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await callback();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void action(() => onSave({
      name: String(fields.get("name") ?? "").trim(),
      username: String(fields.get("username") ?? "").trim(),
      about: String(fields.get("about") ?? "").trim(),
      avatarUrl: String(fields.get("avatarUrl") ?? "").trim()
    }));
  }

  async function updateCover(file?: File) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (file && (file.size > 8 * 1024 * 1024 || !file.type.startsWith("image/"))) throw Error("Choose an image up to 8 MiB.");
      const attachmentId = file ? (await uploadChatFile(file, "media", AbortSignal.timeout(25000))).file.id : null;
      const { coverUrl } = await apiFetch<{ coverUrl: string | null }>("/users/cover", {
        method: "PUT", signal: AbortSignal.timeout(10000), body: JSON.stringify({ attachmentId })
      });
      setUser({ ...user, coverUrl });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update the cover."); }
    finally { setBusy(false); }
  }

  return <Dialog title={t("Profile and settings")} onClose={() => { if (!busy) onClose(); }}>
    {!lowData && mediaReady && user.coverUrl && <img src={user.coverUrl} className="profile-cover" alt={t("Your profile cover")} decoding="async" />}
    <div className="profile-summary"><Avatar name={user.name} image={user.avatarUrl} size="lg" />
      <div><strong>{user.name}</strong><span className="muted">{user.email}</span></div>
    </div>
    <div className="feature-actions">
      <label className="field-label">{t("Profile cover")}<input type="file" accept="image/*" className="form-input" disabled={busy} onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void updateCover(file);
        event.target.value = "";
      }} /></label>
      {user.coverUrl && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void updateCover()}>{t("Remove cover")}</button>}
    </div>
    <form className="dialog-fields" onSubmit={submit} aria-busy={busy}>
      <label className="field-label">{t("Display name")}<input className="form-input" name="name" defaultValue={user.name} minLength={2} maxLength={191} required /></label>
      <label className="field-label">{t("Username")}<input className="form-input" name="username" defaultValue={user.username ?? ""}
        pattern="[A-Za-z][A-Za-z0-9_]{2,23}" maxLength={24} autoCapitalize="none" autoComplete="off" spellCheck={false} /></label>
      <label className="field-label">{t("Biography")}<textarea className="form-input" name="about" rows={2} maxLength={160} defaultValue={user.about ?? ""} /></label>
      <label className="field-label">{t("Avatar image URL")}<input className="form-input" type="url" name="avatarUrl" defaultValue={user.avatarUrl ?? ""} placeholder="https://…" /></label>
      <InterfaceLanguageSelect />
      <fieldset className="theme-options">
        <legend>{t("Appearance")}</legend>
        {(["light", "dark", "amoled"] as const).map((option) => <label key={option}>
          <input type="radio" name="appearance" checked={theme === option} onChange={() => setTheme(option)} />
          {option === "amoled" ? "AMOLED" : t(option === "dark" ? "Dark" : "Light")}
        </label>)}
      </fieldset>
      <div className="appearance-pref">
        <label className="field-label">{t("Accent color")}<input type="color" className="form-input" value={accent ?? defaultAccent}
          onChange={(event) => setAccent(event.target.value)} /></label>
        <button type="button" className="btn-secondary" disabled={!accent} onClick={() => setAccent(null)}>{t("Reset color")}</button>
      </div>
      <label className="setting-check">
        <input type="checkbox" checked={lowData} aria-describedby="low-data-hint" onChange={(event) => setLowData(event.target.checked)} />
        {t("Low-data mode")}
      </label>
      <p className="muted text-sm" id="low-data-hint">{t("Load media only when you choose")}</p>
      <label className="setting-check">
        <input type="checkbox" checked={offlineHistory} disabled={busy || !offlineUnlocked || offlineSession} aria-describedby="offline-history-hint"
          onChange={async (event) => {
            setBusy(true);
            try { await setOfflineHistory(event.target.checked); setError(""); }
            catch (cause) { setError(cause instanceof Error ? cause.message : t("Please try again.")); }
            finally { setBusy(false); }
          }} />
        {t("Keep recent chat history offline")}
      </label>
      <p className="muted text-sm" id="offline-history-hint">Save recent conversations in this browser under your offline passphrase.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="profile-actions">
        <button type="button" className="btn-secondary danger-text" disabled={busy} onClick={() => void action(onLogout)}><LogOut size={16} /> {t("Sign out")}</button>
        <button type="submit" className="btn-primary" disabled={busy}>{t(busy ? "Working…" : "Save profile")}</button>
      </div>
    </form>
    <OfflineUnlock />
    <button type="button" className="btn-secondary mt-3" onClick={onAccountSettings} disabled={busy}>
      <Settings2 size={17} /> {t("Account settings")}
    </button>
    <button type="button" className="btn-secondary mt-3" onClick={onBackups} disabled={busy}>{t("Chat backups")}</button>
    {install && !install.installed && <button type="button" className="btn-secondary mt-3" onClick={install.openInstall}>{t("Install Chatty")}</button>}
    {adminAccess && <Link className="btn-secondary mt-3" href="/admin">{t("Administration")}</Link>}
    {user.username && <button type="button" className="btn-secondary mt-3" aria-expanded={sharing}
      onClick={() => setSharing((value) => !value)}>{t(sharing ? "Hide contact card" : "Share contact")}</button>}
    {sharing && user.username && <ContactCard user={{ ...user, username: user.username }} />}
  </Dialog>;
}

export function ConversationDetails({ chat, user, onClose, onRefresh, onLeave, onCommunities, initialTab, preferences, onPreferences }: {
  chat: Chat;
  user: User;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onLeave: () => void;
  onCommunities: () => void;
  initialTab: ConversationTab;
  preferences: ChatPreferences | null;
  onPreferences: (value: ChatPreferences) => void;
}) {
  const { title, image, subtitle } = getChatDisplay(chat, user.id);
  const { mediaReady } = useAuth();
  const group = chat.type === "GROUP";
  const channel = !!chat.communityId;
  const admin = chat.members.some((member) => member.userId === user.id && member.role === "ADMIN");
  const peer = chat.members.find((member) => member.userId !== user.id)?.user;
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<PublicUser | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<ConversationTab>(initialTab);
  const canManage = !group || admin;
  const canInvite = group && !channel && (admin || !!chat.membersCanInvite);
  const canPin = canManage || (!channel && !!chat.membersCanPin);

  async function modify(person: PublicUser, remove: boolean) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const endpoint = channel ? `/communities/${chat.communityId}/channels/${chat.id}/members` : "/chats/" + chat.id + "/members";
      await (remove
        ? apiFetch(endpoint + "/" + person.id, { method: "DELETE" })
        : apiFetch(endpoint, { method: "POST", body: JSON.stringify({ userId: person.id }) }));
      if (remove && person.id === user.id) {
        onLeave();
        return;
      }
      setTarget(null);
      setQuery("");
      setNotice(remove ? person.name + " was removed." : person.name + " was added.");
      await onRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not change group membership.");
    } finally {
      setBusy(false);
    }
  }

  async function changeRole(person: PublicUser, role: "ADMIN" | "MEMBER") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiFetch(`/chats/${chat.id}/members/${person.id}/role`, { method: "PATCH",
        body: JSON.stringify({ role }), signal: AbortSignal.timeout(10000) });
      await onRefresh();
      setNotice(person.name + (role === "ADMIN" ? " is now an admin." : " is now a member."));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update the member role."); }
    finally { setBusy(false); }
  }

  return <Dialog title={channel ? "Channel info" : group ? "Group info" : "Contact info"} onClose={() => { if (!busy) onClose(); }}>
    {tab === "about" && !group && mediaReady && peer?.coverUrl && <img src={peer.coverUrl} className="profile-cover" alt="" />}
    <div className="profile-summary"><Avatar name={title} image={image} size="lg" online={subtitle === "Online"} />
      <div><strong>{title}</strong><span className="muted">{!group && peer?.username ? "@" + peer.username : subtitle}</span></div>
    </div>
    <div className="feature-tabs" role="group" aria-label="Conversation sections">
      {([
        ["about", "About"], ["pins", "Pinned"], ["media", "Media"], ["documents", "Documents"],
        ["links", "Links"], ["appearance", "Preferences"]
      ] as const).map(([key, label]) => <button type="button" className="btn-secondary" key={key} aria-pressed={tab === key}
        onClick={() => setTab(key)} disabled={busy}>{label}</button>)}
    </div>
    {tab !== "about" && tab !== "appearance" && <ConversationContent key={tab} chat={chat} category={tab} canPin={canPin} />}
    {tab === "appearance" && <ConversationPreferences chat={chat} canManage={canManage} value={preferences} onSave={onPreferences} onRefresh={onRefresh} />}
    {tab === "about" && !group && peer?.about && <p className="contact-about">{peer.about}</p>}
    {tab === "about" && group && <div className="dialog-fields">
      {channel && <button type="button" className="btn-secondary justify-self-start" onClick={onCommunities}>Browse communities</button>}
      {admin && !channel && <GroupPermissions chat={chat} onRefresh={onRefresh} />}
      {canInvite && <label className="field-label">Add a member
        <input className="form-input" type="search" placeholder="Search by name or email" value={query}
          onChange={(event) => setQuery(event.target.value)} disabled={busy || !!target} maxLength={191} />
      </label>}
      {canInvite && !target && <PeoplePicker query={query} excluded={chat.members.map((member) => member.userId)}
        onSelect={(person) => void modify(person, false)} disabled={busy} />}
      <h3 className="member-heading">Members</h3>
      <ul className="member-list">
        {chat.members.map(({ userId, user: person, role }) => <li className="member-row" key={userId}>
          <Avatar name={person.name} image={person.avatarUrl} size="sm" />
          <div><strong>{person.name}{person.id === user.id ? " (you)" : ""}</strong><span className="muted">{role === "ADMIN" ? "Admin" : "Member"}</span></div>
          {admin && !channel && (person.id !== user.id || chat.members.some((member) => member.userId !== user.id && member.role === "ADMIN")) &&
            <button className="btn-secondary" type="button" disabled={busy || !!target}
              aria-label={(role === "ADMIN" ? "Remove admin role from " : "Make admin ") + person.name}
              onClick={() => void changeRole(person, role === "ADMIN" ? "MEMBER" : "ADMIN")}>{role === "ADMIN" ? "Remove admin" : "Make admin"}</button>}
          {admin && person.id !== user.id && <button className="icon-button danger-text" type="button" disabled={busy}
            aria-label={"Remove " + person.name} title={"Remove " + person.name} onClick={() => setTarget(person)}><UserMinus size={16} /></button>}
        </li>)}
      </ul>
      {target ? <div className="member-confirm">
        <p>{target.id === user.id ? "Leave this group?" : `Remove ${target.name} from this ${channel ? "channel" : "group"}?`}</p>
        <div className="dialog-actions">
          <button className="btn-secondary" type="button" disabled={busy} onClick={() => setTarget(null)}>Cancel</button>
          <button className="btn-secondary danger-text" type="button" disabled={busy} onClick={() => void modify(target, true)}>
            {target.id === user.id ? "Leave group" : "Remove member"}
          </button>
        </div>
      </div> : !channel && <button className="btn-secondary danger-text justify-self-start" type="button" disabled={busy} onClick={() => setTarget(user)}>Leave group</button>}
    </div>}
    {notice && <p className="muted mt-2" role="status">{notice}</p>}
    {error && <p className="form-error mt-2" role="alert">{error}</p>}
  </Dialog>;
}

function GroupPermissions({ chat, onRefresh }: { chat: Chat; onRefresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const permissions = [
    ["membersCanSend", "Members can send messages", chat.membersCanSend !== false],
    ["membersCanInvite", "Members can add people", !!chat.membersCanInvite],
    ["membersCanPin", "Members can pin messages", !!chat.membersCanPin]
  ] as const;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiFetch(`/chats/${chat.id}/group-permissions`, { method: "PATCH",
        body: JSON.stringify(Object.fromEntries(permissions.map(([key]) => [key, data.has(key)]))),
        signal: AbortSignal.timeout(10000) });
      await onRefresh();
      setNotice("Group permissions saved.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save group permissions."); }
    finally { setBusy(false); }
  }

  return <form key={permissions.map(([, , checked]) => checked).join(":")} onSubmit={save} className="dialog-fields">
    <h3 className="member-heading">Group permissions</h3>
    {permissions.map(([name, label, checked]) => <label key={name} className="setting-check">
      <input type="checkbox" name={name} defaultChecked={checked} disabled={busy} /> {label}
    </label>)}
    <button type="submit" className="btn-secondary justify-self-start" disabled={busy}>Save permissions</button>
    {notice && <p className="muted" role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </form>;
}

function ConversationPreferences({ chat, canManage, value, onSave, onRefresh }: {
  chat: Chat;
  canManage: boolean;
  value: ChatPreferences | null;
  onSave: (preferences: ChatPreferences) => void;
  onRefresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [expiry, setExpiry] = useState(String(chat.expirationSeconds ?? ""));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !value) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = new FormData(event.currentTarget);
      const preferences = await apiFetch<ChatPreferences>("/chats/" + chat.id + "/preferences", {
        method: "PATCH", body: JSON.stringify({
          wallpaperUrl: String(data.get("wallpaper") ?? "").trim() || null,
          bubbleTheme: data.get("bubble") || null, isMuted: data.has("muted")
        })
      });
      onSave(preferences);
      if (canManage && expiry !== String(chat.expirationSeconds ?? "")) {
        await apiFetch("/chats/" + chat.id + "/expiration", {
          method: "PATCH", body: JSON.stringify({ seconds: expiry ? Number(expiry) : null })
        });
        await onRefresh();
      }
      setNotice("Conversation preferences saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save conversation preferences.");
    } finally {
      setBusy(false);
    }
  }

  if (!value) return <p className="sidebar-note">Waiting for conversation preferences.</p>;
  return <form className="dialog-fields" onSubmit={save}>
    <label className="field-label">Wallpaper image URL
      <input className="form-input" type="url" name="wallpaper" placeholder="https://…" maxLength={2048} defaultValue={value.wallpaperUrl ?? ""} />
    </label>
    <label className="field-label">Message bubble color
      <select className="form-input" name="bubble" defaultValue={value.bubbleTheme ?? ""}>
        <option value="">Default</option><option value="violet">Violet</option><option value="teal">Teal</option>
        <option value="rose">Rose</option><option value="slate">Slate</option>
      </select>
    </label>
    <label className="setting-check"><input type="checkbox" name="muted" defaultChecked={value.isMuted} /> Mute chat alerts</label>
    {canManage ? <label className="field-label">Disappearing messages
      <select className="form-input" value={expiry} onChange={(event) => setExpiry(event.target.value)}>
        <option value="">Off</option><option value="3600">1 hour</option><option value="86400">24 hours</option>
        <option value="604800">7 days</option><option value="2592000">30 days</option>
      </select>
      <span className="muted font-normal">Applies to messages sent after this setting is saved.</span>
    </label> : <p className="muted text-sm">Only group admins can change the message expiration timer.</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {notice && <p className="muted text-sm" role="status">{notice}</p>}
    <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save preferences"}</button>
  </form>;
}
