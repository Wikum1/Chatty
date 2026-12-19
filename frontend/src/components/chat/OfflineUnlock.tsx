"use client";

import { useState, type FormEvent } from "react";
import { useAuth } from "@/contexts/AuthContext";

export function OfflineUnlock() {
  const { user, vaultExists, offlineSession, offlineUnlocked, legacyPending, recoveryNotice, unlockOffline } = useAuth();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const existing = vaultExists || offlineSession || !user;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const passphrase = String(fields.get("offline-passphrase") ?? "");
    if (!existing && passphrase !== fields.get("offline-confirm")) {
      setError("The offline passphrases do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await unlockOffline(passphrase);
      form.reset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not unlock offline storage.");
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label="Offline storage">
    {recoveryNotice && <p role="status">{recoveryNotice}</p>}
    {offlineUnlocked ? <p className="muted">Offline storage is unlocked in this tab.</p> : <>
      {legacyPending && <p role="status">Recover saved drafts and unsent messages from this browser. Recovered messages stay queued until you review and retry them.</p>}
      {!existing && <p className="muted">Choose a passphrase separate from your account password. You’ll need it to unlock saved drafts, queued messages, and offline conversations.</p>}
      <form onSubmit={submit} className="field-label">
        <label>Offline passphrase
          <input className="form-input" name="offline-passphrase" type="password" required
            autoComplete={existing ? "current-password" : "new-password"} minLength={existing ? undefined : 12} maxLength={256} />
        </label>
        {!existing && <label>Confirm offline passphrase
          <input className="form-input" name="offline-confirm" type="password" required autoComplete="new-password" minLength={12} maxLength={256} />
        </label>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <button className="btn-secondary" disabled={busy}>{existing ? "Unlock offline storage" : "Set up offline storage"}</button>
      </form>
    </>}
  </section>;
}
