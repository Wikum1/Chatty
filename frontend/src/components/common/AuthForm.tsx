"use client";

import Link from "next/link";
import { ArrowRight, CircleAlert, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { InterfaceLanguageSelect, ThemeToggle, useTheme } from "@/contexts/ThemeContext";
import { notificationQuery } from "@/lib/notification-link";
import { Brand } from "./Brand";
import { ApiRequestError } from "@/lib/api";
import { contactQuery, readContactLink } from "@/lib/contact-link";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const { login, register } = useAuth();
  const { t } = useTheme();
  const creating = mode === "register";
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [secondFactor, setSecondFactor] = useState(false);
  const [returnQuery, setReturnQuery] = useState("");
  useEffect(() => setReturnQuery(notificationQuery(window.location.search) || contactQuery(readContactLink(window.location.search))), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get("email") ?? "").trim();
    const password = String(fields.get("password") ?? "");
    setError("");
    setBusy(true);
    try {
      if (creating) await register(String(fields.get("name") ?? "").trim(), email, password);
      else await login(email, password, String(fields.get("code") ?? "").trim() || undefined);
    } catch (cause) {
      if (cause instanceof ApiRequestError && cause.code === "MFA_REQUIRED") setSecondFactor(true);
      setError(cause instanceof Error ? cause.message : t("Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <header className="auth-header"><Brand /><div className="auth-actions"><InterfaceLanguageSelect showLabel={false} /><ThemeToggle /></div></header>
      <div className="auth-frame">
        <div className="auth-visual">
          <p>{t("Make room for")}<br />{t("good conversations.")}</p>
        </div>
        <section aria-labelledby="auth-title" className="auth-section">
          <div className="auth-content">
            <h1 id="auth-title">{t(creating ? "Create your account" : "Welcome back")}</h1>
            <p className="muted">{t(creating ? "Start chatting with the people who matter to you." : "Sign in to pick up where you left off.")}</p>
            <form className="auth-form" onSubmit={submit} aria-busy={busy}>
              {creating && <label className="field-label">{t("Name")}
                <input className="form-input" name="name" placeholder={t("Your name")} autoComplete="name" minLength={2} maxLength={191} required />
              </label>}
              <label className="field-label">{t("Email")}
                <input className="form-input" name="email" type="email" placeholder="you@example.com" autoComplete="email" required />
              </label>
              <div className="field-label">
                <label htmlFor="auth-password">{t("Password")}</label>
                <div className="password-field">
                  <input id="auth-password" className="form-input" name="password" type={showPassword ? "text" : "password"}
                    autoComplete={creating ? "new-password" : "current-password"} placeholder={t(creating ? "At least 6 characters" : "Enter your password")}
                    minLength={creating ? 6 : undefined} required />
                  <button type="button" className="icon-button" aria-label={t(showPassword ? "Hide password" : "Show password")}
                    onClick={() => setShowPassword((value) => !value)}>
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
              {!creating && secondFactor && <label className="field-label">{t("Authenticator or recovery code")}
                <input className="form-input" name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required maxLength={30} />
              </label>}
              {!creating && <Link className="text-sm" href="/forgot-password">{t("Forgot password?")}</Link>}
              {error && <p className="form-error" role="alert"><CircleAlert size={17} />{error}</p>}
              <button type="submit" className="btn-primary auth-submit" disabled={busy}>
                {busy ? <LoaderCircle size={18} className="spin" aria-hidden="true" /> : null}
                {t(busy ? (creating ? "Creating account…" : "Signing in…") : (creating ? "Create account" : "Sign in"))}
                {!busy && <ArrowRight size={17} aria-hidden="true" />}
              </button>
            </form>
            <p className="muted auth-alternative">
              {t(creating ? "Already have an account?" : "New to Chatty?")}{" "}
              <Link href={(creating ? "/login" : "/register") + returnQuery}>{t(creating ? "Sign in" : "Create an account")}</Link>
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
