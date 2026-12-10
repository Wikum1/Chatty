"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "@/components/common/Dialog";
import { ThemeToggle } from "@/contexts/ThemeContext";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";

type Role = "ADMIN" | "MODERATOR";
type Tab = "Overview" | "Reports" | "Users" | "Audit log";
type ReportStatus = "OPEN" | "REVIEWED" | "DISMISSED";
export type ServiceStatus = { maintenance: boolean; announcement: string; updatedAt: string | null };
type Overview = {
  analytics: { users: number; registeredRecently: number; messagesRecently: number; openReports: number; days: number };
  storage: { files: number; bytes: number };
  health: { database: string; uptimeSeconds: number; memoryBytes: number };
  status: ServiceStatus;
  metrics: {
    ai: Record<string, { completed: number; rejected: number; failed: number; interrupted: number }>;
    aiWindow: string;
    errors: { status: number; code: string; occurredAt: string }[];
  };
};
type Member = { id: number; name: string; username: string | null; emailVerifiedAt: string | null; createdAt: string; suspendedAt: string | null };
type Report = { id: string; reporterId: number; targetUserId: number; reason: string; note: string; status: ReportStatus;
  reviewedAt: string | null; createdAt: string; source: "account" | "message" };
type Audit = { id: number; actorId: number; action: string; target: string | null; createdAt: string };
type Result = {
  overview?: Overview; users?: { users: Member[]; next: number | null };
  reports?: { reports: Report[]; next: number | null }; audit?: { entries: Audit[] };
};

const count = new Intl.NumberFormat();
const date = (value: string) => new Date(value).toLocaleString();
const mib = (value: number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value / 1_048_576) + " MiB";
const reportStatuses: ReportStatus[] = ["OPEN", "REVIEWED", "DISMISSED"];
const reportStatusTitle = { OPEN: "Open", REVIEWED: "Reviewed", DISMISSED: "Dismissed" };
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : "The request failed. Try again.";

function SettingsForm({ initial, save, busy }: { initial: ServiceStatus; save: (path: string, body: object) => Promise<void>; busy: boolean }) {
  const [announcement, setAnnouncement] = useState(initial.announcement);
  const [maintenance, setMaintenance] = useState(initial.maintenance);
  return <form className="dialog-fields" onSubmit={(event) => {
    event.preventDefault();
    void save("/status", { announcement, maintenance });
  }}>
    <label className="field-label">System announcement
      <textarea className="form-input" rows={3} maxLength={500} value={announcement} onChange={(event) => setAnnouncement(event.target.value)} />
    </label>
    <label className="setting-check"><input type="checkbox" checked={maintenance} onChange={(event) => setMaintenance(event.target.checked)} />
      Pause new messages, calls, and most account changes
    </label>
    <button type="submit" className="btn-primary" disabled={busy}>Save service status</button>
  </form>;
}

function AdminPanels({ role }: { role: Role }) {
  const [tab, setTab] = useState<Tab>(role === "ADMIN" ? "Overview" : "Reports");
  const [filter, setFilter] = useState<ReportStatus>("OPEN");
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<Result>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [target, setTarget] = useState<Member>();
  const mutation = useRef<AbortController | null>(null);

  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    setLoading(true);
    setError("");
    setData({});
    const requests = {
      Overview: () => apiFetch<Overview>("/admin/overview", { signal }).then((overview) => ({ overview })),
      Reports: () => apiFetch<Result["reports"]>("/admin/reports?status=" + filter + "&offset=" + page, { signal }).then((reports) => ({ reports })),
      Users: () => apiFetch<Result["users"]>("/admin/users?query=" + encodeURIComponent(query) + (page ? "&before=" + page : ""), { signal }).then((users) => ({ users })),
      "Audit log": () => apiFetch<Result["audit"]>("/admin/audit", { signal }).then((audit) => ({ audit }))
    };
    void requests[tab]().then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch((cause) => { if (!controller.signal.aborted) setError(errorText(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [tab, filter, page, query, revision]);

  async function save(path: string, body: object) {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiFetch("/admin" + path, { method: "PUT", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]), body: JSON.stringify(body) });
      if (controller.signal.aborted) return;
      setTarget(undefined);
      setNotice("Changes saved.");
      setRevision((value) => value + 1);
    } catch (cause) { if (!controller.signal.aborted) setError(errorText(cause)); }
    finally {
      if (mutation.current === controller) mutation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function findUsers(event: FormEvent) {
    event.preventDefault();
    const search = searchInput.trim();
    if (search === query && !page) setRevision((value) => value + 1);
    setPage(0);
    setQuery(search);
  }

  const { overview, users, reports, audit } = data;
  return <>
    <nav className="feature-tabs" aria-label="Administration sections">
      {((role === "ADMIN" ? ["Overview", "Reports", "Users", "Audit log"] : ["Reports"]) as Tab[]).map((value) =>
        <button type="button" className="btn-secondary" key={value} aria-pressed={value === tab} disabled={busy}
          onClick={() => { setTab(value); setPage(0); setNotice(""); }}>{value}</button>)}
      <button type="button" className="btn-secondary" disabled={busy || loading} onClick={() => setRevision((value) => value + 1)}>Refresh</button>
    </nav>
    {error && <p className="form-error" role="alert">{error}</p>}
    {notice && <p className="muted" role="status">{notice}</p>}
    {loading && <p className="muted" role="status">Loading administration data…</p>}

    {tab === "Overview" && overview && <>
      <div className="admin-columns">
        <section className="admin-panel">
          <h2>Activity</h2>
          <dl>
            <div><dt>Accounts</dt><dd>{count.format(overview.analytics.users)}</dd></div>
            <div><dt>New accounts in {overview.analytics.days} days</dt><dd>{count.format(overview.analytics.registeredRecently)}</dd></div>
            <div><dt>Messages in {overview.analytics.days} days</dt><dd>{count.format(overview.analytics.messagesRecently)}</dd></div>
            <div><dt>Open reports</dt><dd>{count.format(overview.analytics.openReports)}</dd></div>
          </dl>
        </section>
        <section className="admin-panel">
          <h2>Server and storage</h2>
          <dl>
            <div><dt>Database</dt><dd>{overview.health.database}</dd></div>
            <div><dt>Uptime</dt><dd>{count.format(overview.health.uptimeSeconds)} seconds</dd></div>
            <div><dt>Resident memory</dt><dd>{mib(overview.health.memoryBytes)}</dd></div>
            <div><dt>Stored attachments</dt><dd>{count.format(overview.storage.files)} files · {mib(overview.storage.bytes)}</dd></div>
          </dl>
        </section>
      </div>
      <section className="admin-panel">
        <h2>Service status</h2>
        <SettingsForm key={overview.status.updatedAt ?? "initial"} initial={overview.status} save={save} busy={busy} />
      </section>
      <section className="admin-panel">
        <h2>AI requests</h2>
        <p className="muted">Outcomes since {date(overview.metrics.aiWindow)} on this server.</p>
        {Object.keys(overview.metrics.ai).length ? <div className="admin-table"><table>
          <thead><tr>{["Operation", "Completed", "Rejected", "Failed", "Interrupted"].map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
          <tbody>{Object.entries(overview.metrics.ai).map(([operation, values]) => <tr key={operation}>
            <th scope="row">{operation}</th><td>{values.completed}</td><td>{values.rejected}</td><td>{values.failed}</td><td>{values.interrupted}</td>
          </tr>)}</tbody>
        </table></div> : <p className="muted">No AI requests during this period.</p>}
      </section>
      <section className="admin-panel">
        <h2>Recent server errors</h2>
        {overview.metrics.errors.length ? <ul className="admin-log">{overview.metrics.errors.map((entry, index) =>
          <li key={index}><span>{entry.status} {entry.code}</span><time dateTime={entry.occurredAt}>{date(entry.occurredAt)}</time></li>)}
        </ul> : <p className="muted">No server errors recorded in this process.</p>}
      </section>
    </>}

    {tab === "Reports" && <section className="admin-panel">
      <h2>Abuse reports</h2>
      <label className="field-label">Status
        <select className="form-input" value={filter} onChange={(event) => { setPage(0); setFilter(event.target.value as ReportStatus); }}>
          {reportStatuses.map((status) => <option key={status} value={status}>{reportStatusTitle[status]}</option>)}
        </select>
      </label>
      {reports && !reports.reports.length && <p className="muted">No reports match this status.</p>}
      {reports?.reports.map((report) => <article className="admin-record" key={report.id}>
        <h3>{report.reason} · {report.source === "message" ? "Reported message" : "Reported account"}</h3>
        <p className="muted">Account {report.targetUserId} · From account {report.reporterId} · {date(report.createdAt)}</p>
        {report.note && <p dir="auto" className="admin-note">{report.note}</p>}
        <div className="dialog-actions">
          {reportStatuses.filter((status) => status !== report.status).map((status) =>
            <button type="button" className="btn-secondary" key={status} disabled={busy}
              onClick={() => void save("/reports/" + report.id, { status })}>
              {status === "OPEN" ? "Reopen" : status === "REVIEWED" ? "Mark reviewed" : "Dismiss"}
            </button>)}
        </div>
      </article>)}
      {reports && <div className="dialog-actions">
        {!!page && <button type="button" className="btn-secondary" onClick={() => setPage(0)}>First page</button>}
        {reports.next !== null && <button type="button" className="btn-secondary" onClick={() => setPage(reports.next!)}>More reports</button>}
      </div>}
    </section>}

    {tab === "Users" && <section className="admin-panel">
      <h2>User management</h2>
      <form className="admin-search" onSubmit={findUsers}>
        <label className="field-label">Name, username, or account ID
          <input type="search" className="form-input" value={searchInput} maxLength={100} onChange={(event) => setSearchInput(event.target.value)} />
        </label>
        <button type="submit" className="btn-secondary">Search</button>
      </form>
      {users && !users.users.length && <p className="muted">No matching accounts.</p>}
      {users?.users.map((member) => <article className="admin-record admin-account" key={member.id}>
        <div><h3 dir="auto">{member.name}{member.username && " · @" + member.username}</h3>
          <p className="muted">Account {member.id} · {member.suspendedAt ? "Suspended" : "Active"} · {member.emailVerifiedAt ? "Email verified" : "Email unverified"}</p>
        </div>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => { setTarget(member); setError(""); }}>
          {member.suspendedAt ? "Restore access" : "Suspend"}
        </button>
      </article>)}
      {users && <div className="dialog-actions">
        {!!page && <button type="button" className="btn-secondary" onClick={() => setPage(0)}>First page</button>}
        {users.next !== null && <button type="button" className="btn-secondary" onClick={() => setPage(users.next!)}>More users</button>}
      </div>}
    </section>}

    {tab === "Audit log" && audit && <section className="admin-panel">
      <h2>Admin audit log</h2>
      {audit.entries.length ? <div className="admin-table"><table>
        <thead><tr>{["Action", "Actor", "Target", "Time"].map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
        <tbody>{audit.entries.map((entry) => <tr key={entry.id}><th scope="row">{entry.action}</th>
          <td>{entry.actorId || "Server operator"}</td><td>{entry.target || "Service"}</td><td><time dateTime={entry.createdAt}>{date(entry.createdAt)}</time></td>
        </tr>)}</tbody>
      </table></div> : <p className="muted">No administration changes recorded.</p>}
    </section>}

    {target && <Dialog title={target.suspendedAt ? "Restore account access?" : "Suspend account?"} onClose={() => { if (!busy) setTarget(undefined); }}>
      <p dir="auto">{target.name} · Account {target.id}</p>
      <p className="muted">{target.suspendedAt ? "This person can sign in again." : "Active sessions will end. The account and its messages are retained."}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setTarget(undefined)}>Cancel</button>
        <button type="button" className="btn-primary" disabled={busy}
          onClick={() => void save("/users/" + target.id + "/suspension", { suspended: !target.suspendedAt })}>
          {target.suspendedAt ? "Restore access" : "Suspend account"}
        </button>
      </div>
    </Dialog>}
  </>;
}

export function AdminDashboard() {
  const { user, isLoading } = useAuth();
  const [access, setAccess] = useState<{ userId: number; role: Role | null; error?: string }>();
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    void apiFetch<{ role: Role | null }>("/admin/access", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
      .then(({ role }) => { if (!controller.signal.aborted) setAccess({ userId, role }); })
      .catch((cause) => { if (!controller.signal.aborted) setAccess({ userId, role: null, error: errorText(cause) }); });
    return () => controller.abort();
  }, [userId]);
  const current = access && access.userId === userId ? access : null;
  return <main className="admin-shell">
    <header className="admin-heading">
      <div><h1>Chatty administration</h1>{current?.role && <p className="muted">{current.role === "ADMIN" ? "Administrator" : "Moderator"}</p>}</div>
      <div className="dialog-actions"><ThemeToggle /><Link className="btn-secondary" href={userId ? "/chat" : "/login"}>
        {userId ? "Back to chats" : "Sign in"}
      </Link></div>
    </header>
    {isLoading || (userId && !current) ? <p className="muted" role="status">Checking access…</p>
      : current?.role ? <AdminPanels key={userId + ":" + current.role} role={current.role} />
        : <p className="muted" role="status">{current?.error || (userId ? "Administration access is required." : "Sign in with an administration account.")}</p>}
  </main>;
}
