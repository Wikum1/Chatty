"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiFetch, apiResponse } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";

type Settings = { enabled: boolean; emailVerified: boolean; available: boolean; securityAlerts: boolean };
type Login = { id: number; userAgent: string; newBrowser: boolean; createdAt: string };
type Setup = { setupKey: string; uri: string; recoveryCodes: string[] };

export function AccountSecurity() {
  const { logout } = useAuth();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [events, setEvents] = useState<Login[]>([]);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [changing, setChanging] = useState(false);
  const [dataAction, setDataAction] = useState<"export" | "delete" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(10000), controller.signal]);
    void Promise.all([apiFetch<Settings>("/auth/security/mfa", { signal }), apiFetch<{ events: Login[] }>("/auth/security/logins", { signal })])
      .then(([status, history]) => { setSettings(status); setEvents(history.events); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load security settings."); });
    return () => controller.abort();
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save security settings."); }
    finally { setBusy(false); }
  }

  function post<T>(path: string, body: object) {
    return apiFetch<T>("/auth/security" + path, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(12000) });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      if (setup) {
        await post("/mfa/enable", { code: data.get("code") });
        setSetup(null);
        await logout();
        return;
      }
      const password = data.get("password");
      if (settings?.enabled) {
        await post("/mfa/disable", { password, code: data.get("code") });
        await logout();
      } else setSetup(await post<Setup>("/mfa/setup", { password }));
    });
  }

  function accountData(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const credentials = { password: data.get("password"), code: data.get("code") || undefined };
    void run(async () => {
      if (dataAction === "delete") {
        await post("/delete", { ...credentials, confirm: data.get("confirm") });
        await logout();
        return;
      }
      const response = await apiResponse("/auth/security/export", {
        method: "POST", body: JSON.stringify(credentials), signal: AbortSignal.timeout(65_000)
      });
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "chatty-account-data.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      setDataAction(null);
    });
  }

  return <div className="dialog-fields">
    <div className="feature-entry"><strong>Two-factor authentication</strong>
      {settings ? <p className="muted text-sm">{settings.enabled ? "Authenticator is enabled." : settings.available
        ? settings.emailVerified ? "Use a code from an authenticator app when signing in." : "Verify your email before enabling an authenticator."
        : "Authenticator setup is unavailable on this server."}</p> : !error && <p className="muted text-sm" role="status">Loading security settings…</p>}
      {!changing && settings && <button type="button" className="btn-secondary" disabled={!settings.enabled && (!settings.available || !settings.emailVerified)}
        onClick={() => setChanging(true)}>{settings.enabled ? "Disable authenticator" : "Set up authenticator"}</button>}
      {changing && <form className="dialog-fields" onSubmit={submit}>
        {setup ? <>
          <p className="muted text-sm">Enter this key in your authenticator app. Save the recovery codes somewhere private before continuing.</p>
          <div className="ai-text-preview" dir="ltr"><code>{setup.setupKey}</code></div>
          <a href={setup.uri} className="btn-secondary">Open authenticator app</a>
          <ul className="ai-text-preview" aria-label="Recovery codes">{setup.recoveryCodes.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
          <label className="setting-check"><input type="checkbox" required /> I saved the recovery codes</label>
        </> : <label className="field-label">Current password
          <input type="password" className="form-input" name="password" autoComplete="current-password" required />
        </label>}
        {(setup || settings?.enabled) && <label className="field-label">{setup ? "Authenticator code" : "Authenticator or recovery code"}
          <input className="form-input" name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={setup ? 6 : 30} required />
        </label>}
        <div className="dialog-actions"><button type="button" className="btn-secondary" disabled={busy} onClick={() => { setChanging(false); setSetup(null); }}>Cancel</button>
          <button className="btn-primary" disabled={busy} type="submit">{setup ? "Enable and sign out" : settings?.enabled ? "Disable and sign out" : "Continue"}</button></div>
      </form>}
    </div>
    {settings && <div className="feature-entry"><strong>Sign-in activity</strong>
      <label className="setting-check"><input type="checkbox" disabled={busy} checked={settings.securityAlerts}
        onChange={(event) => {
          const securityAlerts = event.target.checked;
          void run(async () => {
            await apiFetch("/auth/security/alerts", { method: "PATCH", signal: AbortSignal.timeout(10000), body: JSON.stringify({ securityAlerts }) });
            setSettings({ ...settings, securityAlerts });
          });
        }} /> Alert me in Chatty when an unfamiliar browser signs in</label>
      {events.length ? <ul className="ai-text-preview" aria-label="Recent sign-ins">
        {events.map((event) => <li className="feature-wrap" key={event.id}>{new Date(event.createdAt).toLocaleString()}{event.newBrowser && " · Unfamiliar browser"}<br />{event.userAgent}</li>)}
      </ul> : <p className="muted text-sm">No recent sign-ins recorded.</p>}
    </div>}
    {settings && <div className="feature-entry"><strong>Account data</strong>
      {!dataAction ? <div className="dialog-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setDataAction("export")}>Download my data</button>
        <button type="button" className="btn-secondary danger-text" disabled={busy} onClick={() => setDataAction("delete")}>Delete account</button>
      </div> : <form className="dialog-fields" onSubmit={accountData}>
        {dataAction === "delete" && <p className="muted text-sm">This permanently removes your sign-in and personal profile. Other participants keep shared messages and media attributed to a deleted account.</p>}
        <label className="field-label">Current password<input name="password" type="password" autoComplete="current-password" className="form-input" required /></label>
        {settings.enabled && <label className="field-label">Authenticator or recovery code
          <input name="code" autoComplete="one-time-code" className="form-input" maxLength={30} required /></label>}
        {dataAction === "delete" && <label className="field-label">Type DELETE to confirm
          <input name="confirm" className="form-input" required pattern="DELETE" autoComplete="off" /></label>}
        <div className="dialog-actions">
          <button className="btn-secondary" type="button" disabled={busy} onClick={() => setDataAction(null)}>Cancel</button>
          <button className={dataAction === "delete" ? "btn-secondary danger-text" : "btn-primary"} type="submit" disabled={busy}>
            {dataAction === "delete" ? "Permanently delete account" : "Download JSON"}
          </button>
        </div>
      </form>}
    </div>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
