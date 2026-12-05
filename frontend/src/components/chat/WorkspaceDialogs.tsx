"use client";

import { useState, type FormEvent } from "react";
import { Check, LogOut, Plus, UserMinus, X } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import { ListSkeleton } from "@/components/common/Feedback";
import { useTheme } from "@/contexts/ThemeContext";
import { apiFetch } from "@/lib/api";
import { getChatDisplay } from "@/lib/chat";
import type { Chat, User } from "@/lib/types";
import { usePeopleSearch } from "./usePeopleSearch";

export type ProfileFields = { name: string; about: string; avatarUrl: string };

function PeoplePicker({ query, excluded, selected, onSelect, disabled }: {
  query: string;
  excluded?: number[];
  selected?: User[];
  onSelect: (person: User) => void;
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
        <span><strong>{person.name}</strong><span className="muted">{person.email}</span></span>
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
  const [people, setPeople] = useState<User[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function toggle(person: User) {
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

export function ProfileDialog({ user, onClose, onSave, onLogout }: {
  user: User;
  onClose: () => void;
  onSave: (fields: ProfileFields) => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  const { theme, setTheme } = useTheme();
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
      about: String(fields.get("about") ?? "").trim(),
      avatarUrl: String(fields.get("avatarUrl") ?? "").trim()
    }));
  }

  return <Dialog title="Profile and settings" onClose={() => { if (!busy) onClose(); }}>
    <div className="profile-summary"><Avatar name={user.name} image={user.avatarUrl} size="lg" />
      <div><strong>{user.name}</strong><span className="muted">{user.email}</span></div>
    </div>
    <form className="dialog-fields" onSubmit={submit} aria-busy={busy}>
      <label className="field-label">Display name<input className="form-input" name="name" defaultValue={user.name} minLength={2} maxLength={191} required /></label>
      <label className="field-label">About<textarea className="form-input" name="about" rows={2} maxLength={160} defaultValue={user.about ?? ""} /></label>
      <label className="field-label">Avatar image URL<input className="form-input" type="url" name="avatarUrl" defaultValue={user.avatarUrl ?? ""} placeholder="https://…" /></label>
      <fieldset className="theme-options">
        <legend>Appearance</legend>
        {(["light", "dark"] as const).map((option) => <label key={option}>
          <input type="radio" name="appearance" checked={theme === option} onChange={() => setTheme(option)} />
          {option === "dark" ? "Dark" : "Light"}
        </label>)}
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="profile-actions">
        <button type="button" className="btn-secondary danger-text" disabled={busy} onClick={() => void action(onLogout)}><LogOut size={16} /> Sign out</button>
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Working…" : "Save profile"}</button>
      </div>
    </form>
  </Dialog>;
}

export function ConversationDetails({ chat, user, onClose, onRefresh, onLeave }: {
  chat: Chat;
  user: User;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onLeave: () => void;
}) {
  const { title, image, subtitle } = getChatDisplay(chat, user.id);
  const group = chat.type === "GROUP";
  const admin = chat.members.some((member) => member.userId === user.id && member.role === "ADMIN");
  const peer = chat.members.find((member) => member.userId !== user.id)?.user;
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<User | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function modify(person: User, remove: boolean) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const endpoint = "/chats/" + chat.id + "/members";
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

  return <Dialog title={group ? "Group info" : "Contact info"} onClose={() => { if (!busy) onClose(); }}>
    <div className="profile-summary"><Avatar name={title} image={image} size="lg" online={subtitle === "Online"} />
      <div><strong>{title}</strong><span className="muted">{subtitle}</span></div>
    </div>
    {!group && peer?.about && <p className="contact-about">{peer.about}</p>}
    {group && <div className="dialog-fields">
      {admin && <label className="field-label">Add a member
        <input className="form-input" type="search" placeholder="Search by name or email" value={query}
          onChange={(event) => setQuery(event.target.value)} disabled={busy || !!target} maxLength={191} />
      </label>}
      {admin && !target && <PeoplePicker query={query} excluded={chat.members.map((member) => member.userId)}
        onSelect={(person) => void modify(person, false)} disabled={busy} />}
      <h3 className="member-heading">Members</h3>
      <ul className="member-list">
        {chat.members.map(({ userId, user: person, role }) => <li className="member-row" key={userId}>
          <Avatar name={person.name} image={person.avatarUrl} size="sm" />
          <div><strong>{person.name}{person.id === user.id ? " (you)" : ""}</strong><span className="muted">{role === "ADMIN" ? "Admin" : "Member"}</span></div>
          {admin && person.id !== user.id && <button className="icon-button danger-text" type="button" disabled={busy}
            aria-label={"Remove " + person.name} title={"Remove " + person.name} onClick={() => setTarget(person)}><UserMinus size={16} /></button>}
        </li>)}
      </ul>
      {target ? <div className="member-confirm">
        <p>{target.id === user.id ? "Leave this group?" : "Remove " + target.name + " from this group?"}</p>
        <div className="dialog-actions">
          <button className="btn-secondary" type="button" disabled={busy} onClick={() => setTarget(null)}>Cancel</button>
          <button className="btn-secondary danger-text" type="button" disabled={busy} onClick={() => void modify(target, true)}>
            {target.id === user.id ? "Leave group" : "Remove member"}
          </button>
        </div>
      </div> : <button className="btn-secondary danger-text justify-self-start" type="button" disabled={busy} onClick={() => setTarget(user)}>Leave group</button>}
    </div>}
    {notice && <p className="muted mt-2" role="status">{notice}</p>}
    {error && <p className="form-error mt-2" role="alert">{error}</p>}
  </Dialog>;
}
