"use client";

import { useState, type FormEvent } from "react";
import { Dialog } from "@/components/common/Dialog";
import { useToast } from "@/contexts/ToastContext";
import { apiFetch } from "@/lib/api";

export type ReportTarget = { chatId: number; targetUserId: number; messageId?: number };

export function ReportDialog({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const notify = useToast();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await apiFetch("/reports", { method: "POST", signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ ...target, reason: fields.get("reason"), note: fields.get("note") }) });
      notify("Report submitted", "success");
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not submit your report.");
    } finally { setBusy(false); }
  }

  return <Dialog title={target.messageId ? "Report message" : "Report account"} onClose={onClose}
    description="Your report includes the selected account or message reference and the detail you enter here.">
    <form className="dialog-fields" onSubmit={submit}>
      <label className="field-label">Reason<select className="form-input" name="reason" required>
        <option value="SPAM">Spam or scam</option><option value="ABUSE">Harassment or abuse</option>
        <option value="IMPERSONATION">Impersonation</option><option value="OTHER">Other</option>
      </select></label>
      <label className="field-label">Additional detail <textarea className="form-input" name="note" rows={4} maxLength={500} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="btn-primary" type="submit" disabled={busy}>{busy ? "Submitting…" : "Submit report"}</button>
    </form>
  </Dialog>;
}
