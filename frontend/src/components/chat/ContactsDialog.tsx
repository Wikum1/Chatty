"use client";

import { useEffect, useState } from "react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import { useSocket } from "@/contexts/SocketContext";
import { apiFetch } from "@/lib/api";
import type { PublicUser } from "@/lib/types";
import { usePeopleSearch } from "./usePeopleSearch";
import { usePaged } from "./usePaged";
import type { readContactLink } from "@/lib/contact-link";

export type Contact = { user: Pick<PublicUser, "id" | "name" | "username" | "avatarUrl">; state: "ACCEPTED" | "PENDING"; outgoing: boolean; close: boolean };
type Action = "request" | "accept" | "decline" | "remove";

export function ContactsDialog({ initialContact, onClose, onChat }: {
  initialContact: ReturnType<typeof readContactLink>; onClose: () => void; onChat: (userId: number) => Promise<void>;
}) {
  const targetQuery = initialContact ? "@" + initialContact.username : "";
  const [query, setQuery] = useState(targetQuery);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  const people = usePeopleSearch(query);
  const fromLink = !!initialContact && query === targetQuery;
  const matches = fromLink ? people.users.filter(({ id }) => id === initialContact.contactId) : people.users;
  const page = usePaged<Contact>("/contacts");
  const { reload } = page;
  const { socket } = useSocket();
  useEffect(() => {
    socket?.on("contacts:changed", reload);
    socket?.on("connect", reload);
    return () => { socket?.off("contacts:changed", reload); socket?.off("connect", reload); };
  }, [socket, reload]);

  async function change(userId: number, action: Action) {
    if (busy !== null) return;
    setBusy(userId);
    setError("");
    try {
      await apiFetch("/contacts/" + userId, { signal: AbortSignal.timeout(10000),
        method: action === "request" ? "POST" : action === "remove" ? "DELETE" : "PATCH",
        body: action === "accept" || action === "decline" ? JSON.stringify({ action }) : undefined });
      if (action === "request") setQuery("");
      reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update your contacts."); }
    finally { setBusy(null); }
  }

  async function changeClose(userId: number, close: boolean) {
    if (busy !== null) return;
    setBusy(userId);
    setError("");
    try {
      await apiFetch(`/contacts/${userId}/close`, { method: "PATCH", body: JSON.stringify({ close }), signal: AbortSignal.timeout(10000) });
      reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update close friends."); }
    finally { setBusy(null); }
  }

  return <Dialog title="Contacts" onClose={onClose}>
    <label className="field-label">Find people<input type="search" className="form-input" maxLength={191} value={query}
      onChange={(event) => setQuery(event.target.value)} placeholder="Name, @username or exact email" /></label>
    {query.trim() && <div className="feature-list mt-3" aria-label="People search results">
      {people.busy && <p className="muted" role="status">Searching…</p>}
      {!people.busy && !people.error && !matches.length && <p className="muted">{fromLink ? "This contact link is unavailable." : "No people found."}</p>}
      {matches.filter(({ id }) => !page.entries.some(({ user }) => user.id === id)).map((person) =>
        <div className="feature-entry-inline" key={person.id}>
          <Avatar name={person.name} image={person.avatarUrl} size="sm" />
          <div><strong>{person.name}</strong>{person.username && <p className="muted text-sm">@{person.username}</p>}</div>
          <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void change(person.id, "request")}>Send request</button>
        </div>)}
    </div>}
    <div className="feature-list mt-3" aria-label="Contacts and requests">
      {!page.entries.length && !page.busy && !page.error && <p className="muted">No contacts or pending requests yet.</p>}
      {page.entries.map(({ user, state, outgoing, close }) => <section className="feature-entry" key={user.id}>
        <div className="feature-inline"><Avatar name={user.name} image={user.avatarUrl} size="sm" />
          <div><strong>{user.name}</strong>{user.username && <p className="muted text-sm">@{user.username}</p>}</div>
        </div>
        <div className="feature-actions">
          {state === "ACCEPTED" && <button className="btn-primary" type="button" onClick={() => void onChat(user.id).then(onClose)}>Message</button>}
          {state === "ACCEPTED" && <label className="setting-check"><input type="checkbox" checked={close} disabled={busy !== null}
            onChange={(event) => void changeClose(user.id, event.target.checked)} /> Close friend</label>}
          {state === "PENDING" && !outgoing && <>
            <button className="btn-primary" type="button" disabled={busy !== null} onClick={() => void change(user.id, "accept")}>Accept</button>
            <button className="btn-secondary" type="button" disabled={busy !== null} onClick={() => void change(user.id, "decline")}>Decline</button>
          </>}
          {(state === "ACCEPTED" || outgoing) && <button className="btn-secondary" type="button" disabled={busy !== null}
            onClick={() => void change(user.id, "remove")}>{state === "ACCEPTED" ? "Remove contact" : "Cancel request"}</button>}
        </div>
      </section>)}
      {page.hasMore && <button type="button" className="btn-secondary" disabled={page.busy} onClick={() => void page.more()}>Load more</button>}
    </div>
    {(error || page.error || people.error) && <p className="form-error" role="alert">{error || page.error || people.error}</p>}
  </Dialog>;
}
