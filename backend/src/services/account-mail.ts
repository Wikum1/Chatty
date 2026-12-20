import { config } from "../config.js";
import { ApiError } from "../utils/api-error.js";
import { validateAccountMail } from "../config-validation.js";

type AccountMail = { to: string; subject: string; text: string };

export function createAccountMailer(env: NodeJS.ProcessEnv = process.env, send: typeof fetch = fetch) {
  let mail;
  try { mail = validateAccountMail(env, config.clientUrl); }
  catch { return null; }
  if (!mail) return null;
  const { key, from, base } = mail;
  return {
    url(path: "/verify-email" | "/reset-password", token: string) {
      const url = new URL(path, base.origin);
      url.hash = new URLSearchParams({ token }).toString();
      return url.toString();
    },
    async deliver(message: AccountMail) {
      try {
        const response = await send("https://api.resend.com/emails", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(7000),
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from, ...message })
        });
        await response.body?.cancel().catch(() => undefined);
        if (response.ok) return;
      } catch {}
      throw new ApiError(503, "ACCOUNT_MAIL_FAILED", "Account email could not be sent. Try again later.");
    }
  };
}

export type AccountMailer = ReturnType<typeof createAccountMailer>;
