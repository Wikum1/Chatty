"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "@/components/common/Dialog";
import { apiFetch } from "@/lib/api";
import { aiErrorMessage, aiLanguages, aiProviderNames, type AiProvider, type AiSummary, type AiTextMessage } from "@/lib/ai";
import { useAiStatus } from "./AiDialogs";

type Language = keyof typeof aiLanguages;
type Proposal = {
  id: string;
  creatorId: number;
  provider: AiProvider;
  language: Language;
  expiresAt: string;
  approved: boolean;
  approvedCount: number;
  requiredCount: number;
  messageCount: number;
  generating: boolean;
};
type Review = Proposal & { messages: { id: number; content: string }[] };

export function MeetingSummaryDialog({ chatId, userId, notes, onClose }: {
  chatId: number; userId: number; notes?: AiTextMessage[]; onClose: () => void;
}) {
  const status = useAiStatus();
  const [proposing, setProposing] = useState(!!notes?.length);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [review, setReview] = useState<Review>();
  const [language, setLanguage] = useState<Language>("en");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ output: AiSummary; language: Language }>();
  const pending = useRef<AbortController | null>(null);
  const path = "/ai/meetings/" + chatId;

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<{ requests: Proposal[] }>(path, { signal: controller.signal }).then(({ requests }) => {
      if (!controller.signal.aborted) setProposals(requests);
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(aiErrorMessage(cause));
    });
    return () => { controller.abort(); pending.current?.abort(); };
  }, [path]);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setBusy(true);
    try { await action(controller.signal); }
    catch (cause) { if (!controller.signal.aborted) setError(aiErrorMessage(cause)); }
    finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function refresh(signal: AbortSignal) {
    const state = await apiFetch<{ requests: Proposal[] }>(path, { signal });
    if (!signal.aborted) setProposals(state.requests);
  }

  async function openReview(id: string, signal: AbortSignal) {
    const proposal = await apiFetch<Review>(path + "/" + id, { signal });
    if (signal.aborted) return;
    setReview(proposal);
    setResult(undefined);
    setConsent(false);
    setProposing(false);
  }

  function propose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const provider = status?.provider;
    if (!provider || !notes?.length || !consent) return;
    void run(async (signal) => {
      const proposal = await apiFetch<Proposal>(path, { method: "POST", signal, body: JSON.stringify({
        consent: true, provider, language, messages: notes.map(({ id, content }) => ({ messageId: id, expectedText: content }))
      }) });
      await openReview(proposal.id, signal);
      await refresh(signal);
    });
  }

  function decide(approve: boolean) {
    if (!review || (approve && !consent)) return;
    void run(async (signal) => {
      const decision = await apiFetch<Proposal>(path + "/" + review.id, {
        method: "PUT", signal, body: JSON.stringify({ approve })
      });
      if (signal.aborted) return;
      setReview(!approve && review.creatorId === userId ? undefined : { ...review, ...decision });
      setConsent(false);
      await refresh(signal);
    });
  }

  function generate() {
    if (!review || review.creatorId !== userId || review.approvedCount !== review.requiredCount || !consent) return;
    void run(async (signal) => {
      const output = await apiFetch<AiSummary>(path + "/" + review.id + "/summary", {
        method: "POST", signal, body: JSON.stringify({ consent: true, provider: review.provider })
      });
      if (signal.aborted) return;
      setReview(undefined);
      setResult({ output, language: review.language });
      await refresh(signal);
    });
  }

  const ready = review?.approvedCount === review?.requiredCount && review?.creatorId === userId;
  return <Dialog title="Meeting summaries" onClose={onClose}>
    <div className="dialog-fields" aria-busy={busy}>
      <p className="muted">Create a summary from selected meeting notes in this group. Everyone must review and approve the same notes before Chatty shares them with the named AI provider. Calls are never recorded by this tool.</p>
      {error && <p className="danger-text" role="alert">{error}</p>}
      {proposing && notes?.length ? <form className="dialog-fields" onSubmit={propose}>
        <ol className="ai-text-preview ai-source-list" aria-label="Selected meeting notes" tabIndex={0}>
          {notes.map((note) => <li key={note.id} dir="auto">{note.content}</li>)}
        </ol>
        <label className="field-label">Summary language
          <select className="form-input" value={language} disabled={busy} onChange={(event) => setLanguage(event.target.value as Language)}>
            {Object.entries(aiLanguages).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {status?.provider ? <label className="setting-check">
          <input type="checkbox" checked={consent} disabled={busy} onChange={(event) => setConsent(event.target.checked)} />
          Allow {aiProviderNames[status.provider]} to receive these exact notes once everyone agrees
        </label> : <p className="muted" role="status">{status ? status.error || "AI is unavailable." : "Checking AI availability…"}</p>}
        <button type="submit" className="btn-primary" disabled={!consent || !status?.provider || busy}>Request group consent</button>
      </form> : review ? <>
        <p role="status">{review.approvedCount} of {review.requiredCount} approved · {aiProviderNames[review.provider]} · {aiLanguages[review.language]}</p>
        <p className="muted">This request expires at {new Date(review.expiresAt).toLocaleTimeString()}. Group members can review it from the conversation menu.</p>
        <ol className="ai-text-preview ai-source-list" aria-label="Reviewed meeting notes" tabIndex={0}>
          {review.messages.map((note) => <li key={note.id} dir="auto">{note.content}</li>)}
        </ol>
        {(!review.approved || ready) && <label className="setting-check">
          <input type="checkbox" checked={consent} disabled={busy} onChange={(event) => setConsent(event.target.checked)} />
          {ready ? "Send these notes to " : "Allow sharing these exact notes with "}{aiProviderNames[review.provider]}
        </label>}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run((signal) => openReview(review.id, signal))}>Refresh approvals</button>
          <button type="button" className="btn-secondary" disabled={busy || !review.approved} onClick={() => decide(false)}>
            {review.creatorId === userId ? "Cancel request" : "Withdraw approval"}
          </button>
          {!review.approved && <button type="button" className="btn-primary" disabled={busy || !consent} onClick={() => decide(true)}>Approve sharing</button>}
          {ready && <button type="button" className="btn-primary" disabled={busy || !consent || review.generating} onClick={generate}>Generate summary</button>}
        </div>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => { setReview(undefined); setConsent(false); }}>All requests</button>
      </> : result ? <section className="dialog-fields" aria-label="Meeting summary" lang={result.language}>
        <p dir="auto" className="ai-text-preview">{result.output.summary}</p>
        {([["Key points", result.output.keyPoints], ["Action items", result.output.actionItems]] as const).map(([label, items]) =>
          items.length > 0 && <div key={label} className="field-label"><span lang="en">{label}</span>
            <ul className="ai-text-preview ai-result-list">{items.map((item, index) => <li key={index} dir="auto">{item}</li>)}</ul>
          </div>)}
      </section> : <>
        {!proposals.length && <p role="status" className="muted">No active requests. Select the group messages containing your meeting notes to start one.</p>}
        {proposals.map((proposal) => <button type="button" className="btn-secondary" key={proposal.id} disabled={busy}
          onClick={() => void run((signal) => openReview(proposal.id, signal))}>
          Review {proposal.messageCount} {proposal.messageCount === 1 ? "note" : "notes"} · {proposal.approvedCount}/{proposal.requiredCount} approved
        </button>)}
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(refresh)}>Refresh requests</button>
      </>}
    </div>
  </Dialog>;
}
