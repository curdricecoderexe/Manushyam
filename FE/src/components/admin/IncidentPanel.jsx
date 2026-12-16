import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Ban, LogOut, UserX } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { Field, Skeleton, StatusPill } from "../ui/primitives";
import { Button } from "../ui/button";
import { ErrorNote } from "./controls";
import { SeverityPill } from "./securityParts";
import { IncidentStatusPill } from "./blueTeamParts";
import { useToast } from "../../toast/context";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/orders";
import { BLOCK_DURATIONS, SEVERITIES, SEVERITY_LABEL, eventLabel, flag } from "../../lib/security";
import { ACTION_LABEL, INCIDENT_STATUS_LABEL, TIMELINE_LABEL } from "../../lib/blueTeam";
import { cn } from "../../lib/cn";

const select = "h-11 w-full rounded-md border border-sand-400 bg-white px-3 text-sm text-cocoa-900";
const CLOSED = ["resolved", "false_positive"];

function Section({ title, children, className }) {
  return (
    <section aria-label={title} className={cn("flex flex-col gap-2", className)}>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-500">{title}</h3>
      {children}
    </section>
  );
}

function Triage({ incident, analysts, onSaved }) {
  const [status, setStatus] = useState(incident.status);
  const [severity, setSeverity] = useState(incident.severity);
  const [assignee, setAssignee] = useState(incident.assignee ?? "");
  const [resolution, setResolution] = useState(incident.resolution ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const closing = CLOSED.includes(status);
  const dirty = status !== incident.status || severity !== incident.severity || assignee !== (incident.assignee ?? "") || (closing && resolution !== (incident.resolution ?? ""));

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const body = {};
    if (status !== incident.status) body.status = status;
    if (severity !== incident.severity) body.severity = severity;
    if (assignee !== (incident.assignee ?? "")) body.assignee = assignee || null;
    if (closing && resolution.trim() && resolution !== (incident.resolution ?? "")) body.resolution = resolution.trim();
    try {
      const res = await api(`/api/admin/security/incidents/${incident.id}`, { method: "PATCH", body });
      onSaved(res.incident, "Incident updated.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} aria-label="Triage" className="grid gap-3 rounded-lg border border-sand-400 bg-panel p-4 sm:grid-cols-3">
      <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-700">
        Status
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={select}>
          {Object.entries(INCIDENT_STATUS_LABEL).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-700">
        Severity
        <select value={severity} onChange={(e) => setSeverity(e.target.value)} className={select}>
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {SEVERITY_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-700">
        Owner
        <select value={assignee} onChange={(e) => setAssignee(e.target.value)} className={select}>
          <option value="">Unassigned</option>
          {analysts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.email}
            </option>
          ))}
        </select>
      </label>
      {closing && (
        <Field as="textarea" className="sm:col-span-3" label="Resolution" required maxLength={1000} value={resolution} onChange={(e) => setResolution(e.target.value)} hint={status === "false_positive" ? "Why it isn't malicious. The same activity won't open a new incident for 7 days." : "What happened and what was done."} />
      )}
      <div className="flex items-center gap-3 sm:col-span-3">
        <Button type="submit" size="sm" variant="brown" disabled={busy || !dirty || (closing && !resolution.trim())}>
          Save
        </Button>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </form>
  );
}

function Responses({ incident, onDone }) {
  const { toast } = useToast();
  const [hours, setHours] = useState("24");
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const blockable = incident.ips.filter((i) => !i.blocked && !i.allowed && i.scope !== "loopback");
  const activeUsers = incident.users.filter((u) => u.status !== "blocked");

  async function run(action) {
    setBusy(true);
    setError("");
    try {
      const res = await api(`/api/admin/security/incidents/${incident.id}/actions`, { method: "POST", body: { action, ...(action === "block_ips" ? { hours: Number(hours) } : {}) } });
      const { done, skipped } = res.result;
      toast({ message: `${ACTION_LABEL[action]}: ${done.length ? done.join(", ") : "nothing to do"}${skipped.length ? ` (skipped ${skipped.join(", ")})` : ""}` });
      setConfirm(null);
      onDone(res.incident);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Two-step confirm for destructive actions (no browser dialogs).
  const confirmable = (action, children, tone = "danger") =>
    confirm === action ? (
      <span className="inline-flex flex-wrap items-center gap-2">
        <Button size="sm" variant={tone} disabled={busy} onClick={() => run(action)}>
          Confirm {ACTION_LABEL[action].toLowerCase()}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>
          Cancel
        </Button>
      </span>
    ) : (
      children
    );

  return (
    <Section title="Response playbook">
      <div className="flex flex-col gap-3 rounded-lg border border-sand-400 bg-panel p-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-700">
            Block for
            <select value={hours} onChange={(e) => setHours(e.target.value)} className={cn(select, "w-40")}>
              {BLOCK_DURATIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          {confirmable(
            "block_ips",
            <Button size="sm" variant="danger" disabled={!blockable.length || busy} onClick={() => setConfirm("block_ips")} className="gap-1.5">
              <Ban className="h-4 w-4" aria-hidden="true" /> Block {blockable.length || ""} IP{blockable.length === 1 ? "" : "s"}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {confirmable(
            "sign_out_users",
            <Button size="sm" variant="outline" disabled={!incident.users.length || busy} onClick={() => setConfirm("sign_out_users")} className="gap-1.5">
              <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out linked accounts
            </Button>,
            "brown"
          )}
          {confirmable(
            "suspend_users",
            <Button size="sm" variant="outline" disabled={!activeUsers.length || busy} onClick={() => setConfirm("suspend_users")} className="gap-1.5">
              <UserX className="h-4 w-4" aria-hidden="true" /> Suspend linked accounts
            </Button>
          )}
        </div>
        <p className="text-xs text-ink-500">Blocking or suspending contains the incident. Your own connection, allow-listed IPs and the last admin are always skipped. Every action is written to the timeline and the audit log.</p>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Section>
  );
}

function Timeline({ incident, onSaved }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function add(e) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await api(`/api/admin/security/incidents/${incident.id}/notes`, { method: "POST", body: { text: text.trim() } });
      setText("");
      onSaved(res.incident);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title="Timeline">
      <ol aria-label="Incident timeline" className="flex flex-col gap-0 border-l-2 border-sand-400 pl-4">
        {[...incident.timeline].reverse().map((t, i) => (
          <li key={`${t.at}-${i}`} className="relative pb-3">
            <span className={cn("absolute -left-[23px] top-1 h-3 w-3 rounded-full ring-2 ring-cream-50", t.kind === "action" ? "bg-danger-600" : t.kind === "note" ? "bg-gold-500" : "bg-cocoa-800")} aria-hidden="true" />
            <p className="text-xs text-ink-500">
              {formatDateTime(t.at)} · {TIMELINE_LABEL[t.kind]}
              {t.byEmail ? ` · ${t.byEmail}` : ""}
            </p>
            <p className="whitespace-pre-wrap text-sm text-cocoa-900">{t.text}</p>
          </li>
        ))}
      </ol>
      <form onSubmit={add} className="flex flex-col gap-2" aria-label="New note">
        <Field as="textarea" label="Add a note" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} inputClassName="min-h-[80px]" />
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" variant="outline" disabled={busy || !text.trim()}>
            Add note
          </Button>
          <ErrorNote>{error}</ErrorNote>
        </div>
      </form>
    </Section>
  );
}

export function IncidentPanel({ id, onClose, onChanged, onOpen }) {
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api(`/api/admin/security/incidents/${id}`)
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [id]);

  const applied = (incident, message) => {
    setData((d) => ({ ...d, incident }));
    onChanged();
    if (message) toast({ message });
  };
  const inc = data?.incident;

  return (
    <Dialog open onClose={onClose} title={inc ? `${inc.number} · ${inc.title}` : "Incident"} side="right" className="admin-scope w-full max-w-[760px] overflow-y-auto">
      {!inc ? (
        error ? <p className="p-6 text-danger-600">{error}</p> : <Skeleton className="m-6 h-96" />
      ) : (
        <div className="flex flex-col gap-6 p-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityPill severity={inc.severity} />
            <IncidentStatusPill status={inc.status} />
            <span className="text-xs text-ink-500">
              {inc.eventCount.toLocaleString("en-IN")} events · first {formatDateTime(inc.firstSeen)} · last {formatDateTime(inc.lastSeen)}
            </span>
          </div>
          {inc.summary && <p className="text-cocoa-900">{inc.summary}</p>}
          <div className="rounded-lg bg-panel-muted p-3">
            <p className="font-semibold text-cocoa-900">{inc.detectionInfo.title}</p>
            {inc.detectionInfo.description && <p className="text-ink-700">{inc.detectionInfo.description}</p>}
            {inc.techniqueInfo.length > 0 && (
              <ul aria-label="ATT&CK techniques" className="mt-2 flex flex-wrap gap-1.5">
                {inc.techniqueInfo.map((t) => (
                  <li key={t.id}>
                    <a href={`https://attack.mitre.org/techniques/${t.id.replace(".", "/")}/`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs text-cocoa-900 ring-1 ring-inset ring-sand-400 hover:ring-gold-500">
                      <span className="font-mono">{t.id}</span> {t.name}
                      {t.tactic && <span className="text-ink-500">· {t.tactic}</span>}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Triage key={`${inc.status}:${inc.severity}:${inc.assignee}`} incident={inc} analysts={data.analysts} onSaved={applied} />
          {!CLOSED.includes(inc.status) && <Responses incident={inc} onDone={(updated) => applied(updated)} />}

          <div className="grid gap-5 md:grid-cols-2">
            <Section title={`IP addresses (${inc.ips.length})`}>
              {inc.ips.length ? (
                <ul className="divide-y divide-sand-400 rounded-md border border-sand-400">
                  {inc.ips.map((i) => (
                    <li key={i.ip} className="flex items-center justify-between gap-2 px-3 py-2">
                      <Link to={`/admin/security?tab=ip&ip=${encodeURIComponent(i.ip)}`} className="break-all font-mono text-xs text-gold-700 hover:underline">
                        {i.ip}
                      </Link>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {i.score > 0 && <span className="text-xs tabular-nums text-ink-500">score {i.score}</span>}
                        {i.blocked ? <StatusPill tone="red">Blocked</StatusPill> : i.allowed ? <StatusPill tone="green">Allow-listed</StatusPill> : <StatusPill tone="grey">{i.scope}</StatusPill>}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-ink-500">None.</p>
              )}
            </Section>
            <Section title={`Accounts (${inc.users.length + inc.entities.emails.filter((e) => !inc.users.some((u) => u.email === e)).length})`}>
              {inc.users.length || inc.entities.emails.length ? (
                <ul className="divide-y divide-sand-400 rounded-md border border-sand-400">
                  {inc.users.map((u) => (
                    <li key={u.id} className="flex items-center justify-between gap-2 px-3 py-2">
                      <Link to={`/admin/users/${u.id}`} className="min-w-0 truncate text-gold-700 hover:underline">
                        {u.email}
                      </Link>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="text-xs text-ink-500">{u.role}</span>
                        <StatusPill tone={u.status === "blocked" ? "red" : u.status === "active" ? "green" : "grey"}>{u.status}</StatusPill>
                      </span>
                    </li>
                  ))}
                  {inc.entities.emails
                    .filter((e) => !inc.users.some((u) => u.email === e))
                    .slice(0, 10)
                    .map((e) => (
                      <li key={e} className="truncate px-3 py-2 text-ink-700" title="No account with this email">
                        {e} <span className="text-xs text-ink-500">· no account</span>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="text-ink-500">None.</p>
              )}
            </Section>
          </div>
          {inc.entities.paths.length > 0 && (
            <Section title="Targeted endpoints">
              <ul className="flex flex-wrap gap-1.5">
                {inc.entities.paths.map((p) => (
                  <li key={p} className="rounded bg-panel-muted px-2 py-0.5 font-mono text-xs text-cocoa-900">
                    {p}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Timeline incident={inc} onSaved={(updated) => applied(updated)} />

          <Section title={`Evidence (latest ${inc.events.length} of ${inc.eventCount})`}>
            <ul aria-label="Evidence" className="divide-y divide-sand-400 rounded-md border border-sand-400">
              {inc.events.map((e) => (
                <li key={e.id} className="flex flex-col gap-0.5 px-3 py-2">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-cocoa-900">{eventLabel(e.type)}</span>
                    <span className="text-xs text-ink-500">{formatDateTime(e.createdAt)}</span>
                  </span>
                  <span className="break-all text-xs text-ink-700">
                    {e.country && <span aria-hidden="true">{flag(e.country)} </span>}
                    {[e.ip, e.email, [e.method, e.path].filter(Boolean).join(" "), e.details?.rule].filter(Boolean).join(" · ")}
                  </span>
                  {e.details?.sample && <code className="break-all text-[11px] text-danger-600">{e.details.sample}</code>}
                </li>
              ))}
            </ul>
          </Section>

          {inc.related.length > 0 && (
            <Section title="Related incidents">
              <ul className="divide-y divide-sand-400 rounded-md border border-sand-400">
                {inc.related.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => onOpen(r.id)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-panel-muted">
                      <span className="min-w-0">
                        <span className="font-mono text-xs text-ink-500">{r.number}</span> <span className="text-cocoa-900">{r.title}</span>
                      </span>
                      <IncidentStatusPill status={r.status} />
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}
    </Dialog>
  );
}
