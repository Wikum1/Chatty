"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { InterfaceLanguageSelect, ThemeToggle, useTheme } from "@/contexts/ThemeContext";
import { Brand } from "./Brand";

type Mode = "forgot" | "reset" | "verify";
const labels = { forgot: "Forgot your password?", reset: "Choose a new password", verify: "Verify your email" } as const;

export function AccountRecoveryForm({ mode }: { mode: Mode }) {
  const { t } = useTheme();
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (mode === "forgot") return;
    const linkToken = new URLSearchParams(window.location.hash.slice(1)).get("token");
    if (!linkToken) return;
    setToken(linkToken);
    history.replaceState(history.state, "", window.location.pathname);
  }, [mode]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (mode !== "forgot" && !token)) return;
    const values = new FormData(event.currentTarget);
    const password = String(values.get("password") ?? "");
    setError("");
    if (mode === "reset" && (password !== values.get("confirmation") || new TextEncoder().encode(password).length > 72)) {
      setError(t("Make sure the passwords match and use at most 72 UTF-8 bytes."));
      return;
    }
    setBusy(true);
    try {
      const path = { forgot: "/password/request", reset: "/password/reset", verify: "/email/verify" }[mode];
      const body = mode === "forgot" ? { email: values.get("email") } : mode === "reset" ? { token, password } : { token };
      await apiFetch("/auth" + path, { method: "POST", signal: AbortSignal.timeout(12000), body: JSON.stringify(body) });
      setToken(null);
      setDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Please try again."));
    } finally { setBusy(false); }
  }

  return <main className="auth-shell">
    <header className="auth-header"><Brand /><div className="auth-actions"><InterfaceLanguageSelect showLabel={false} /><ThemeToggle /></div></header>
    <div className="auth-frame">
      <div className="auth-visual" aria-hidden="true" />
      <section className="auth-section" aria-labelledby="auth-title"><div className="auth-content">
        <h1 id="auth-title">{t(labels[mode])}</h1>
        {done ? <p className="muted" role="status">{t(mode === "forgot"
          ? "If this address has a verified Chatty account, a reset link will be sent if email delivery is available."
          : mode === "reset" ? "Password changed. Sign in again on your devices." : "Your Chatty email is verified.")}</p>
          : <form className="auth-form" onSubmit={submit} aria-busy={busy}>
            {mode === "forgot" && <label className="field-label">{t("Email")}
              <input className="form-input" type="email" name="email" autoComplete="email" maxLength={191} required />
            </label>}
            {mode === "reset" && <>
              <label className="field-label">{t("New password")}
                <input className="form-input" type="password" name="password" autoComplete="new-password" minLength={12} required />
              </label>
              <label className="field-label">{t("Confirm password")}
                <input className="form-input" type="password" name="confirmation" autoComplete="new-password" minLength={12} required />
              </label>
            </>}
            {mode !== "forgot" && !token && <p className="muted" role="status">{t("Open the latest link from your Chatty email.")}</p>}
            {error && <p className="form-error" role="alert">{error}</p>}
            <button className="btn-primary auth-submit" type="submit" disabled={busy || (mode !== "forgot" && !token)}>
              {t(busy ? "Please wait…" : ({ forgot: "Request reset link", reset: "Change password", verify: "Verify address" } as const)[mode])}
            </button>
          </form>}
        <p className="muted auth-alternative"><Link href={mode === "verify" && done ? "/chat" : "/login"}>
          {t(mode === "verify" && done ? "Open Chatty" : "Back to sign in")}</Link></p>
      </div></section>
    </div>
  </main>;
}
