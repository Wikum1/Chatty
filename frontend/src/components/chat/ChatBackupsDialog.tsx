"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Dialog } from "@/components/common/Dialog";
import { useAuth } from "@/contexts/AuthContext";
import { getSessionId } from "@/lib/api";
import { deleteSavedArchive, getSavedArchives, saveRestoredArchive, type SavedArchive } from "@/lib/archive-storage";
import { archiveIdentity, collectArchive, downloadBackup, recoverArchiveFile } from "@/lib/chat-archive";
import { openArchive, sealArchive, type ChatArchive } from "@/lib/chat-archive-format";
import { getChatDisplay } from "@/lib/chat";
import type { Chat, User } from "@/lib/types";

function localDate(raw: FormDataEntryValue | null) {
  return typeof raw === "string" && raw ? new Date(raw + "T00:00:00").toISOString() : undefined;
}

export function ChatBackupsDialog({ chats, currentChatId, user, onClose }: {
  chats: Chat[]; currentChatId?: number; user: User; onClose: () => void;
}) {
  const { mediaReady } = useAuth();
  const identity = user.createdAt ? archiveIdentity(user) : "";
  const [tab, setTab] = useState<"backup" | "restore">("backup");
  const [archives, setArchives] = useState<SavedArchive[]>([]);
  const [opened, setOpened] = useState<ChatArchive | null>(null);
  const [prepared, setPrepared] = useState<Blob | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [loadId, setLoadId] = useState("");
  const [showCount, setShowCount] = useState(50);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!identity) return;
    let current = true;
    void getSavedArchives(identity).then((files) => {
      if (current) setArchives(files.sort((a, b) => b.storedAt - a.storedAt));
    }).catch(() => { if (current) setError("This browser could not open local archive storage."); });
    return () => { current = false; };
  }, [identity]);

  async function run(action: (checkSession: () => void) => Promise<void>) {
    if (busy) return;
    const session = getSessionId();
    const checkSession = () => {
      if (!identity || !session || getSessionId() !== session) throw Error("Reload Chatty to verify your account.");
    };
    setBusy(true);
    setError("");
    try { checkSession(); await action(checkSession); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The backup operation failed."); }
    finally { setBusy(false); }
  }

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPrepared(null);
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(async (checkSession) => {
      const chat = chats.find((entry) => entry.id === Number(data.get("chat")));
      if (!chat) throw Error("Choose a conversation to back up.");
      const passphrase = String(data.get("passphrase") ?? "");
      if (passphrase !== data.get("confirm")) throw Error("Enter the same backup passphrase in both fields.");
      const since = localDate(data.get("since"));
      const until = localDate(data.get("until"));
      if (since && until && since >= until) throw Error("The end date must be after the start date.");
      const media = data.has("media");
      if (media && !mediaReady) throw Error("Wait for the secure attachment connection before including files.");
      const archive = await collectArchive(chat, user, { since, until, media }, AbortSignal.timeout(180000));
      const encrypted = await sealArchive(archive, passphrase, identity);
      checkSession();
      for (const field of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) field.value = "";
      setPrepared(encrypted);
    });
  }

  function restore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOpened(null);
    const form = event.currentTarget;
    const passphrase = String(new FormData(form).get("passphrase") ?? "");
    void run(async (checkSession) => {
      const source = file ?? archives.find(({ id }) => id === loadId)?.ciphertext;
      if (!source) throw Error("Choose an encrypted backup file or a local archive.");
      const archive = await openArchive(source, passphrase, identity);
      checkSession();
      if (file) {
        const savedId = await saveRestoredArchive(identity, source);
        checkSession();
        setArchives((await getSavedArchives(identity)).sort((a, b) => b.storedAt - a.storedAt));
        setLoadId(savedId);
        setFile(null);
      }
      setShowCount(50);
      form.reset();
      setOpened(archive);
    });
  }

  return <Dialog title="Chat backups" onClose={() => { if (!busy) onClose(); }}>
    <div className="feature-tabs" role="group" aria-label="Backup options">
      <button type="button" className="btn-secondary" aria-pressed={tab === "backup"} disabled={busy}
        onClick={() => { setTab("backup"); setOpened(null); setError(""); }}>Create backup</button>
      <button type="button" className="btn-secondary" aria-pressed={tab === "restore"} disabled={busy}
        onClick={() => { setTab("restore"); setPrepared(null); setError(""); }}>Restore archive</button>
    </div>
    {tab === "backup" ? <form className="dialog-fields" onSubmit={prepare} onChange={() => { if (prepared) setPrepared(null); }}>
      <label className="field-label">Conversation<select className="form-input" name="chat" required defaultValue={currentChatId ?? ""} disabled={busy}>
        <option value="" disabled>Choose a conversation</option>
        {chats.map((chat) => <option key={chat.id} value={chat.id}>{getChatDisplay(chat, user.id).title}</option>)}
      </select></label>
      <div className="feature-actions">
        <label className="field-label">Start date<input className="form-input" name="since" type="date" disabled={busy} /></label>
        <label className="field-label">Before date<input className="form-input" name="until" type="date" disabled={busy} /></label>
      </div>
      <label className="setting-check"><input type="checkbox" name="media" disabled={busy} /> Include up to 16 MiB of attachment files</label>
      <label className="field-label">Backup passphrase<input className="form-input" name="passphrase" type="password"
        autoComplete="new-password" minLength={12} maxLength={256} required readOnly={busy} /></label>
      <label className="field-label">Confirm backup passphrase<input className="form-input" name="confirm" type="password"
        autoComplete="new-password" minLength={12} maxLength={256} required readOnly={busy} /></label>
      <p className="muted text-sm">Backups hold up to 3,000 messages. Chatty skips deleted and disappearing messages. Keep the passphrase to open this file later.</p>
      <button type="submit" className="btn-primary" disabled={busy || !identity}>{busy ? "Preparing backup…" : "Prepare encrypted backup"}</button>
      {prepared && <button type="button" className="btn-secondary" onClick={() => downloadBackup(prepared,
        "chatty-" + new Date().toISOString().slice(0, 10) + ".chattybackup")}>Download encrypted backup</button>}
    </form> : <>
      <p className="muted text-sm">Restore on the same Chatty account. Imported history opens as a private, read-only archive.</p>
      <form className="dialog-fields mt-3" onSubmit={restore}>
        <label className="field-label">Encrypted backup file<input type="file" className="form-input" name="backupFile" accept=".chattybackup"
          disabled={busy} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setOpened(null); setConfirmDelete(false); }} /></label>
        {archives.length > 0 && <label className="field-label">Saved archive<select className="form-input" name="savedArchive"
          value={loadId} disabled={busy || !!file} onChange={(event) => { setLoadId(event.target.value); setOpened(null); setConfirmDelete(false); }}>
          <option value="">Choose a saved archive</option>
          {archives.map((entry) => <option key={entry.id} value={entry.id}>{new Date(entry.storedAt).toLocaleString()}</option>)}
        </select></label>}
        <label className="field-label">Backup passphrase<input className="form-input" name="passphrase" type="password"
          autoComplete="off" minLength={12} maxLength={256} required readOnly={busy} /></label>
        <button className="btn-primary" type="submit" disabled={busy || (!file && !loadId)}>{busy ? "Unlocking archive…" : "Unlock archive"}</button>
      </form>
      {loadId && !file && (confirmDelete ? <div className="feature-actions mt-3">
        <button type="button" className="btn-secondary" onClick={() => setConfirmDelete(false)}>Keep local archive</button>
        <button type="button" className="btn-secondary danger-text" disabled={busy} onClick={() => void run(async (checkSession) => {
          await deleteSavedArchive(identity, loadId);
          checkSession();
          setArchives((prior) => prior.filter(({ id }) => id !== loadId));
          setOpened(null); setLoadId(""); setConfirmDelete(false);
        })}>Confirm remove archive</button>
      </div> : <button type="button" className="btn-secondary danger-text mt-3" disabled={busy}
        onClick={() => setConfirmDelete(true)}>Remove local archive</button>)}
      {opened && <div className="feature-list mt-3">
        <div className="feature-actions">
          <h3 className="member-heading">{opened.title}</h3>
          <button type="button" className="btn-secondary" onClick={() => setOpened(null)}>Lock archive</button>
        </div>
        {opened.messages.slice(-showCount).map((message) => <article className="feature-entry" key={message.id}>
          <strong>{message.sender}</strong>
          <time className="muted text-sm" dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString()}</time>
          {message.content && <p className="whitespace-pre-wrap break-words" dir="auto">{message.content}</p>}
          {message.attachment && (message.attachment.data ? <button type="button" className="btn-secondary justify-self-start"
            onClick={() => { try { recoverArchiveFile(message.attachment!); } catch { setError("This attachment could not be downloaded."); } }}>
            Download {message.attachment.fileName}
          </button> : <p className="muted">{message.attachment.fileName}</p>)}
        </article>)}
        {!opened.messages.length && <p className="muted">This archive has no messages in the selected date range.</p>}
        {opened.messages.length > showCount && <button type="button" className="btn-secondary" onClick={() => setShowCount(showCount + 50)}>Show older messages</button>}
      </div>}
    </>}
    {error && <p className="form-error mt-3" role="alert">{error}</p>}
  </Dialog>;
}
