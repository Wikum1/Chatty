"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Dialog } from "@/components/common/Dialog";
import { useSocket } from "@/contexts/SocketContext";
import { apiFetch } from "@/lib/api";
import type { Contact } from "./ContactsDialog";
import { usePaged } from "./usePaged";

type Role = "ADMIN" | "MEMBER";
type Community = { id: number; title: string; description: string; public: boolean; member: { role: Role; joinedAt: string | null } | null };
type Channel = { id: number; title: string; privateChannel: boolean; role: Role | null };
type Member = { userId: number; bannedAt: string | null; user: { name: string } };
type Change = (path: string, method: "POST" | "DELETE", body?: object, after?: () => void) => Promise<void>;

function PageControls({ page }: { page: { busy: boolean; error: string; hasMore: boolean; more: () => Promise<void> } }) {
  return <>
    {page.busy && <p className="muted" role="status">Loading…</p>}
    {page.error && <p className="form-error" role="alert">{page.error}</p>}
    {page.hasMore && <button type="button" className="btn-secondary" disabled={page.busy} onClick={() => void page.more()}>Load more</button>}
  </>;
}

function useCommunityUpdates(reload: () => void) {
  const { socket } = useSocket();
  useEffect(() => {
    socket?.on("communities:changed", reload);
    socket?.on("connect", reload);
    return () => { socket?.off("communities:changed", reload); socket?.off("connect", reload); };
  }, [socket, reload]);
}

export function CommunitiesDialog({ userId, onClose, onOpen }: {
  userId: number; onClose: () => void; onOpen: (chatId: number) => Promise<void>;
}) {
  const [selectedId, select] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const page = usePaged<Community>("/communities" + (search ? "?q=" + encodeURIComponent(search) : ""));
  const selected = page.entries.find(({ id }) => id === selectedId);
  useCommunityUpdates(page.reload);

  const change: Change = async (path, method, body, after) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch(path, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      after?.();
      page.reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update this community."); }
    finally { setBusy(false); }
  };

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void change("/communities", "POST", { title: form.get("title"), description: form.get("description"), public: form.has("public") }, () => {
      setCreating(false);
      setQuery("");
      setSearch("");
    });
  }

  return <Dialog title={selected?.title ?? "Communities"} onClose={onClose}>
    {selected?.member?.joinedAt ? <CommunityDetails key={selected.id} community={selected} userId={userId}
      busy={busy} change={change} onBack={() => { select(null); setError(""); }} onOpen={onOpen} /> : <>
      <form className="feature-inline" role="search" onSubmit={(event) => { event.preventDefault(); setSearch(query.trim()); }}>
        <input className="form-input" type="search" aria-label="Find communities" placeholder="Find communities"
          maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} />
        <button type="submit" className="btn-secondary">Search</button>
      </form>
      <div className="feature-list mt-3">
        {page.entries.map((community) => <section className="feature-entry" key={community.id}>
          <div><strong>{community.title}</strong><p className="muted text-sm">{community.public ? "Public community" : "Private community"}</p>
            {community.description && <p>{community.description}</p>}</div>
          <div className="feature-actions">
            {community.member?.joinedAt ? <button type="button" className="btn-primary" onClick={() => select(community.id)}>View channels</button> :
              <button type="button" className="btn-primary" disabled={busy}
                onClick={() => void change("/communities/" + community.id + "/join", "POST", undefined, () => select(community.id))}>
                {community.member ? "Accept invite" : "Join community"}
              </button>}
          </div>
        </section>)}
        {!page.entries.length && !page.busy && !page.error && <p className="muted">No communities found.</p>}
        <PageControls page={page} />
      </div>
      <button type="button" className="btn-secondary mt-3" onClick={() => setCreating(!creating)} aria-expanded={creating}>Create a community</button>
      {creating && <form className="dialog-fields mt-3" onSubmit={create}>
        <label className="field-label">Community name<input className="form-input" name="title" minLength={2} maxLength={100} required /></label>
        <label className="field-label">Description<textarea className="form-input" name="description" maxLength={400} rows={2} /></label>
        <label className="setting-check"><input type="checkbox" name="public" /> List publicly and let people join</label>
        <button type="submit" className="btn-primary" disabled={busy}>Create community</button>
      </form>}
    </>}
    {error && <p className="form-error mt-3" role="alert">{error}</p>}
  </Dialog>;
}

function CommunityDetails({ community, userId, busy, change, onBack, onOpen }: {
  community: Community; userId: number; busy: boolean; change: Change; onBack: () => void; onOpen: (chatId: number) => Promise<void>;
}) {
  const path = "/communities/" + community.id;
  const page = usePaged<Channel>(path + "/channels");
  const [tool, setTool] = useState<"create" | "people" | "leave" | null>(null);
  const [inviteChannel, selectChannel] = useState<number | null>(null);
  const [error, setError] = useState("");
  useCommunityUpdates(page.reload);

  return <div className="feature-list">
    <div className="feature-actions">
      <button type="button" className="btn-secondary" onClick={onBack}>All communities</button>
      {community.member?.role === "ADMIN" && <>
        <button type="button" className="btn-secondary" aria-expanded={tool === "create"} onClick={() => setTool(tool === "create" ? null : "create")}>New channel</button>
        <button type="button" className="btn-secondary" aria-expanded={tool === "people"} onClick={() => setTool(tool === "people" ? null : "people")}>Manage members</button>
      </>}
    </div>
    {community.description && <p>{community.description}</p>}
    {tool === "create" && <form className="dialog-fields" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void change(path + "/channels", "POST", { title: form.get("title"), privateChannel: !form.has("public") }, () => { setTool(null); page.reload(); });
    }}>
      <label className="field-label">Channel name<input className="form-input" name="title" minLength={2} maxLength={100} required /></label>
      <label className="setting-check"><input type="checkbox" name="public" /> Let every community member join</label>
      <button type="submit" className="btn-primary" disabled={busy}>Create channel</button>
    </form>}
    {tool === "people" && <><CommunityInvite path={path} change={change} busy={busy} />
      <CommunityMembers path={path} userId={userId} change={change} busy={busy} /></>}
    {!page.entries.length && !page.busy && !page.error && <p className="muted">No channels available.</p>}
    {page.entries.map((channel) => {
      const channelPath = path + "/channels/" + channel.id;
      return <section key={channel.id} className="feature-entry">
        <div><strong>{channel.title}</strong><p className="muted text-sm">{channel.privateChannel ? "Private channel" : "Public channel"}</p></div>
        <div className="feature-actions">
          {channel.role ? <button className="btn-primary" type="button" onClick={() => {
            setError("");
            void onOpen(channel.id).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not open this channel."));
          }}>Open channel</button> : <button type="button" className="btn-primary" disabled={busy}
            onClick={() => void change(channelPath + "/join", "POST", undefined, page.reload)}>Join channel</button>}
          {channel.role === "ADMIN" && <button type="button" className="btn-secondary" aria-expanded={inviteChannel === channel.id}
            onClick={() => selectChannel(inviteChannel === channel.id ? null : channel.id)}>Add a member</button>}
          {channel.role === "MEMBER" && <button type="button" className="btn-secondary" disabled={busy}
            onClick={() => void change(channelPath + "/members/" + userId, "DELETE", undefined, page.reload)}>Leave channel</button>}
        </div>
        {inviteChannel === channel.id && <CommunityInvite path={channelPath} change={change} busy={busy} channel />}
      </section>;
    })}
    <PageControls page={page} />
    {error && <p className="form-error" role="alert">{error}</p>}
    {tool === "leave" ? <div className="feature-actions">
      <button type="button" className="btn-secondary" onClick={() => setTool(null)}>Cancel</button>
      <button type="button" className="btn-secondary danger-text" disabled={busy}
        onClick={() => void change(path + "/members/" + userId, "DELETE", undefined, onBack)}>Confirm leave</button>
    </div> : <button type="button" className="btn-secondary danger-text justify-self-start" onClick={() => setTool("leave")}>Leave community</button>}
  </div>;
}

function CommunityInvite({ path, change, busy, channel = false }: { path: string; change: Change; busy: boolean; channel?: boolean }) {
  const contacts = usePaged<Contact>("/contacts");
  const accepted = contacts.entries.filter(({ state }) => state === "ACCEPTED");
  const [complete, setComplete] = useState(false);
  return <div className="feature-list">
    <form className="dialog-fields" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const userId = Number(new FormData(form).get("person"));
      if (!userId) return;
      setComplete(false);
      void change(path + "/invite", "POST", { userId }, () => { form.reset(); setComplete(true); });
    }}>
      <label className="field-label">{channel ? "Contact in this community" : "Contact to invite"}
        <select className="form-input" name="person" defaultValue="" required>
          <option value="" disabled>Select a contact</option>
          {accepted.map(({ user }) => <option key={user.id} value={user.id}>{user.name}{user.username ? " (@" + user.username + ")" : ""}</option>)}
        </select>
      </label>
      <button type="submit" className="btn-secondary" disabled={busy || !accepted.length}>{channel ? "Add to channel" : "Send invite"}</button>
    </form>
    {complete && <p className="muted" role="status">{channel ? "Member added." : "Invitation sent."}</p>}
    <PageControls page={contacts} />
  </div>;
}

function CommunityMembers({ path, userId, busy, change }: { path: string; userId: number; busy: boolean; change: Change }) {
  const page = usePaged<Member>(path + "/members");
  const [target, setTarget] = useState<number | null>(null);
  return <div className="feature-list" aria-label="Community membership">
    {page.entries.filter((member) => member.userId !== userId).map((member) => <section className="feature-entry" key={member.userId}>
      <strong>{member.user.name}</strong>
      <div className="feature-actions">
        {member.bannedAt ? <button type="button" className="btn-secondary" disabled={busy}
          onClick={() => void change(path + "/bans/" + member.userId, "DELETE", undefined, page.reload)}>Unban</button> :
          target === member.userId ? <>
            <button type="button" className="btn-secondary" onClick={() => setTarget(null)}>Cancel</button>
            <button type="button" className="btn-secondary danger-text" disabled={busy}
              onClick={() => void change(path + "/members/" + member.userId, "DELETE", undefined, () => { setTarget(null); page.reload(); })}>Confirm ban</button>
          </> : <button type="button" className="btn-secondary danger-text" onClick={() => setTarget(member.userId)}>Remove and ban</button>}
      </div>
    </section>)}
    <PageControls page={page} />
  </div>;
}
