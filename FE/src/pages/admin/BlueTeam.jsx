import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Download, Play, Plus, RefreshCw, ShieldAlert, Siren, Timer } from "lucide-react";
import { AdminPage, Panel, StatTile } from "../../components/admin/AdminPage";
import { DataTable, ErrorNote, FilterSelect, Pager, SearchInput, Toggle } from "../../components/admin/controls";
import { AttackMatrix, BarList, Heatmap, IncidentStatusPill, PostureIcon, PostureScore } from "../../components/admin/blueTeamParts";
import { IncidentPanel } from "../../components/admin/IncidentPanel";
import { SeverityPill } from "../../components/admin/securityParts";
import { Tabs } from "../../components/ui/Tabs";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Skeleton, StatusPill } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { useToast } from "../../toast/context";
import { useRealtime, useSocketEvent } from "../../realtime/context";
import { api, downloadFile } from "../../lib/api";
import { useUrlParams } from "../../lib/admin";
import { formatDateTime } from "../../lib/orders";
import { RANGE_OPTIONS, SEVERITIES, SEVERITY_LABEL, flag, timeAgo } from "../../lib/security";
import { INCIDENT_STATUS_LABEL, POSTURE_STATUS, THREAT_LEVELS, formatMinutes } from "../../lib/blueTeam";
import { cn } from "../../lib/cn";

const TABS = ["overview", "incidents", "detections", "posture", "intel"];

function MetricTile({ label, value, hint, icon }) {
  return (
    <div className="admin-card flex h-full flex-col gap-3 p-4 sm:p-5">
      <span className="flex items-start justify-between gap-3">
        <span className="pt-0.5 text-[14px] font-medium text-ink-700">{label}</span>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gold-100 [&>svg]:h-[18px] [&>svg]:w-[18px] [&>svg]:text-gold-700" aria-hidden="true">
          {icon}
        </span>
      </span>
      <span className="font-sans text-[30px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-cocoa-900">{value}</span>
      {hint && <span className="text-xs leading-snug text-ink-500">{hint}</span>}
    </div>
  );
}

function IncidentRow({ incident, onOpen }) {
  return (
    <li>
      <button type="button" onClick={() => onOpen(incident.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-panel-muted">
        <SeverityPill severity={incident.severity} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-cocoa-900">{incident.title}</span>
          <span className="block text-xs text-ink-500">
            {incident.number} · {incident.eventCount} events · {timeAgo(incident.lastSeen)}
          </span>
        </span>
        <IncidentStatusPill status={incident.status} />
      </button>
    </li>
  );
}

// --- Overview --------------------------------------------------------------------------------------

function Overview({ version, onOpen, onRan }) {
  const { get, setParam } = useUrlParams();
  const hours = get("hours", "168");
  const [data, setData] = useState(null);
  const [titles, setTitles] = useState({});
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api(`/api/admin/security/soc?hours=${hours}`), api("/api/admin/security/detections")])
      .then(([soc, det]) => {
        if (cancelled) return;
        setData(soc);
        setTitles(Object.fromEntries(det.detections.map((d) => [d.id, d.title])));
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [hours, version]);

  async function runNow() {
    setRunning(true);
    try {
      const { result } = await api("/api/admin/security/detections/run", { method: "POST" });
      onRan(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  }

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!data) return <Skeleton className="h-96" />;
  const level = THREAT_LEVELS[data.threat.level];
  const i = data.incidents;
  const pipelineStale = !data.pipeline || data.pipeline.stale;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FilterSelect label="Period" value={hours} onChange={(v) => setParam("hours", v === "168" ? "" : v)} options={RANGE_OPTIONS} />
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-700">
          <span className={cn("inline-flex items-center gap-1.5", pipelineStale && "font-semibold text-warn-800")}>
            <PostureIcon status={pipelineStale ? "warn" : "pass"} />
            Detections {data.pipeline ? `ran ${timeAgo(data.pipeline.lastRunAt)}` : "have never run"}
          </span>
          <Button size="sm" variant="outline" className="gap-1.5 bg-white" disabled={running} onClick={runNow}>
            <Play className="h-3.5 w-3.5" aria-hidden="true" /> Run detections now
          </Button>
        </div>
      </div>

      <section aria-label="Threat level" className="admin-card flex flex-wrap items-center gap-4 p-5 sm:p-6">
        <span className={cn("flex h-14 w-14 items-center justify-center rounded-full", level.tone === "red" ? "bg-danger-50 text-danger-600" : level.tone === "amber" ? "bg-warn-50 text-warn-800" : level.tone === "green" ? "bg-leaf-50 text-leaf-800" : "bg-info-50 text-info-800")} aria-hidden="true">
          <Siren className="h-7 w-7" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-500">Threat level</p>
          <p className="text-2xl font-semibold text-cocoa-900">
            {data.threat.label} <StatusPill tone={level.tone} className="ml-2 align-middle">{level.hint}</StatusPill>
          </p>
          <p className="text-sm text-ink-700">{data.threat.reason}</p>
        </div>
      </section>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <StatTile label="Open incidents" value={i.openTotal} tone="alert" icon={<ShieldAlert />} hint={`${i.open.critical} critical · ${i.open.high} high`} />
        <StatTile label="Awaiting triage" value={i.openByStatus.open} tone="alert" icon={<Siren />} hint="Not yet picked up" />
        <MetricTile label="Mean time to acknowledge" value={formatMinutes(i.mttaMinutes)} icon={<Timer />} hint="Detection → first analyst action" />
        <MetricTile label="Mean time to contain" value={formatMinutes(i.mttcMinutes)} icon={<Timer />} hint="Detection → block / suspension" />
        <MetricTile label="Mean time to resolve" value={formatMinutes(i.mttrMinutes)} icon={<Timer />} hint={i.falsePositiveRate === null ? "No closed incidents yet" : `${i.falsePositiveRate}% false positives`} />
        <StatTile label="Attacks blocked" value={data.totals.threats} icon={<ShieldAlert />} hint={`${data.totals.activeBlocks} IPs on the blocklist`} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
        <Panel title="Active incidents" actions={<Link to="/admin/blue-team?tab=incidents" className="text-xs font-semibold text-gold-700">All incidents</Link>}>
          {i.recent.length ? (
            <ul aria-label="Active incidents" className="divide-y divide-sand-400/60">
              {i.recent.map((x) => (
                <IncidentRow key={x.id} incident={x} onOpen={onOpen} />
              ))}
            </ul>
          ) : (
            <p className="px-6 py-10 text-center text-ink-500">No active incidents. 🎉</p>
          )}
        </Panel>
        <Panel title="Identity attacks">
          <dl className="grid grid-cols-2 gap-4 p-5 text-sm">
            {[
              ["Sign-ins", data.auth.logins],
              ["Failed sign-ins", data.auth.failed],
              ["Failure rate", data.auth.failureRate === null ? "—" : `${data.auth.failureRate}%`],
              ["IPs failing sign-in", data.auth.attackingIps],
              ["Accounts locked", data.auth.locked],
              ["Stolen tokens reused", data.auth.tokenReuse],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-ink-500">{k}</dt>
                <dd className={cn("text-xl font-semibold tabular-nums text-cocoa-900", k === "Stolen tokens reused" && v > 0 && "text-danger-600")}>{v}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      </div>

      <Panel>
        <div className="p-5 sm:p-6">
          <AttackMatrix tactics={data.attack} detectionTitles={titles} />
        </div>
      </Panel>

      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
        <Panel>
          <div className="p-5 sm:p-6">
            <Heatmap grid={data.heatmap} />
          </div>
        </Panel>
        <Panel>
          <div className="grid gap-6 p-5 sm:p-6">
            <BarList title="Most targeted endpoints" items={data.endpoints.map((e) => ({ key: e.path, label: e.path, value: e.events, suffix: `${e.ips} IP${e.ips === 1 ? "" : "s"}`, hint: e.types.join(", ") }))} empty="No attacks on any endpoint." />
            <BarList title="Attack origins" items={data.countries.map((c) => ({ key: c.country, label: `${flag(c.country)} ${c.country}`, value: c.events, suffix: `${c.ips} IP${c.ips === 1 ? "" : "s"}` }))} empty="No country data (needs a CDN country header)." />
          </div>
        </Panel>
      </div>
    </div>
  );
}

// --- Incidents ---------------------------------------------------------------------------------------

function NewIncident({ onClose, onCreated }) {
  const [v, setV] = useState({ title: "", severity: "medium", summary: "", ips: "", emails: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const list = (s) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { incident } = await api("/api/admin/security/incidents", { method: "POST", body: { title: v.title.trim(), severity: v.severity, ...(v.summary.trim() ? { summary: v.summary.trim() } : {}), ips: list(v.ips), emails: list(v.emails) } });
      onCreated(incident);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  const bind = (k) => ({ value: v[k], onChange: (e) => setV((s) => ({ ...s, [k]: e.target.value })) });
  return (
    <Dialog open onClose={onClose} title="New incident" className="admin-scope max-w-lg">
      <form onSubmit={submit} aria-label="New incident" className="flex flex-col gap-4 p-5">
        <Field label="Title" required maxLength={200} {...bind("title")} />
        <label className="flex flex-col gap-1.5 text-sm font-medium text-cocoa-900">
          Severity
          <select {...bind("severity")} className="h-11 rounded-md border border-sand-400 bg-white px-3 text-sm">
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {SEVERITY_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <Field as="textarea" label="What happened" maxLength={500} {...bind("summary")} inputClassName="min-h-[80px]" />
        <Field label="IP addresses" hint="Separate with commas or spaces" {...bind("ips")} />
        <Field label="Account emails" hint="Separate with commas or spaces" {...bind("emails")} />
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" variant="brown" size="sm" disabled={busy || !v.title.trim()}>
          Open incident
        </Button>
      </form>
    </Dialog>
  );
}

const STATUS_FILTER = [["active", "Active"], ["all", "All"], ["closed", "Closed"], ...Object.entries(INCIDENT_STATUS_LABEL)];

function Incidents({ version, onOpen, onCreated }) {
  const { get, setParam } = useUrlParams();
  const status = get("status", "active");
  const severity = get("severity");
  const detection = get("detection");
  const q = get("q");
  const page = Number(get("page", "1")) || 1;
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ page: String(page), ...(status !== "all" ? { status } : {}), ...(severity ? { severity } : {}), ...(detection ? { detection } : {}), ...(q ? { q } : {}) });
    api(`/api/admin/security/incidents?${qs}`)
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [status, severity, detection, q, page, version]);

  const analyst = (id) => data?.analysts.find((a) => a.id === id)?.email;
  return (
    <Panel
      title="Incidents"
      actions={
        <Button size="sm" variant="brown" className="gap-1.5" onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" /> New incident
        </Button>
      }
    >
      <div className="flex flex-wrap items-end gap-3 border-b border-sand-400 px-5 py-4 sm:px-6">
        <SearchInput id="incident-q" label="Search incidents" value={q} onCommit={(v) => setParam("q", v)} placeholder="INC number, IP, email or title" />
        <FilterSelect label="Status" value={status} onChange={(v) => setParam("status", v === "active" ? "" : v)} options={STATUS_FILTER} />
        <FilterSelect label="Severity" value={severity} onChange={(v) => setParam("severity", v)} options={[["", "Any severity"], ...SEVERITIES.map((s) => [s, SEVERITY_LABEL[s]])]} />
        <FilterSelect label="Detection" value={detection} onChange={(v) => setParam("detection", v)} options={[["", "Any detection"], ...(data?.detections ?? []).map((d) => [d.id, d.title]), ["manual", "Raised manually"]]} />
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!data ? (
        <Skeleton className="m-5 h-48" />
      ) : data.incidents.length === 0 ? (
        <p className="px-6 py-10 text-center text-ink-500">No incidents match.</p>
      ) : (
        <DataTable caption="Incidents" head={["Incident", "Severity", "Status", "Entities", { label: "Events", className: "text-right" }, "Last seen", "Owner"]} minWidth={940}>
          {data.incidents.map((x) => (
            <tr key={x.id} className={cn(x.severity === "critical" && x.status === "open" && "bg-danger-50/40")}>
              <td>
                <button type="button" onClick={() => onOpen(x.id)} className="text-left">
                  <span className="block font-mono text-xs text-ink-500">{x.number}</span>
                  <span className="font-medium text-gold-700 hover:underline">{x.title}</span>
                </button>
              </td>
              <td>
                <SeverityPill severity={x.severity} />
              </td>
              <td>
                <IncidentStatusPill status={x.status} />
              </td>
              <td className="text-xs text-ink-700">
                {[x.entities.ips.length && `${x.entities.ips.length} IP${x.entities.ips.length === 1 ? "" : "s"}`, (x.entities.users.length || x.entities.emails.length) && `${Math.max(x.entities.users.length, x.entities.emails.length)} account${Math.max(x.entities.users.length, x.entities.emails.length) === 1 ? "" : "s"}`].filter(Boolean).join(" · ") || "—"}
              </td>
              <td className="text-right tabular-nums">{x.eventCount.toLocaleString("en-IN")}</td>
              <td className="whitespace-nowrap text-ink-700">{timeAgo(x.lastSeen)}</td>
              <td className="text-xs text-ink-700">{analyst(x.assignee) ?? <span className="text-ink-500">—</span>}</td>
            </tr>
          ))}
        </DataTable>
      )}
      {data && (
        <div className="px-5 py-4">
          <Pager page={data.page} pages={data.pages} onPage={(p) => setParam("page", String(p))} />
        </div>
      )}
      {creating && (
        <NewIncident
          onClose={() => setCreating(false)}
          onCreated={(incident) => {
            setCreating(false);
            onCreated(incident);
          }}
        />
      )}
    </Panel>
  );
}

// --- Detections -------------------------------------------------------------------------------------

function ThresholdInput({ detection, onSave }) {
  const [value, setValue] = useState(String(detection.threshold));
  const changed = Number(value) !== detection.threshold && Number(value) >= 1;
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) onSave({ threshold: Number(value) });
      }}
    >
      <label className="sr-only" htmlFor={`thr-${detection.id}`}>
        Threshold for {detection.title}
      </label>
      <input id={`thr-${detection.id}`} type="number" min="1" max="10000" value={value} onChange={(e) => setValue(e.target.value)} className="h-9 w-20 rounded-md border border-sand-400 bg-white px-2 text-sm tabular-nums" />
      {changed && (
        <Button type="submit" size="sm" variant="outline">
          Save
        </Button>
      )}
    </form>
  );
}

function Detections({ version, onRan }) {
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api("/api/admin/security/detections")
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [version, reload]);

  async function save(d, patch) {
    try {
      await api(`/api/admin/security/detections/${d.id}`, { method: "PATCH", body: patch });
      toast({ message: patch.enabled === false ? `“${d.title}” turned off.` : patch.enabled ? `“${d.title}” turned on.` : `Threshold for “${d.title}” saved.` });
      setReload((n) => n + 1);
    } catch (err) {
      toast({ message: err.message, tone: "error" });
    }
  }

  async function runNow() {
    setRunning(true);
    try {
      const { result } = await api("/api/admin/security/detections/run", { method: "POST" });
      onRan(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  }

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!data) return <Skeleton className="h-96" />;
  return (
    <div className="flex flex-col gap-6">
      <Panel
        title="Detection rules"
        actions={
          <Button size="sm" variant="outline" className="gap-1.5 bg-white" disabled={running} onClick={runNow}>
            <Play className="h-3.5 w-3.5" aria-hidden="true" /> Run now
          </Button>
        }
      >
        <DataTable caption="Detection rules" head={["Rule", "ATT&CK", "Fires at", "Incidents (7 d / all)", "Last fired", "On"]} minWidth={980}>
          {data.detections.map((d) => (
            <tr key={d.id} className={cn(!d.enabled && "opacity-60")}>
              <td className="max-w-[340px]">
                <span className="flex items-center gap-2 font-medium text-cocoa-900">
                  {d.title} <SeverityPill severity={d.severity} />
                </span>
                <span className="block text-xs text-ink-500">{d.description}</span>
              </td>
              <td className="text-xs">
                {d.techniques.map((t) => (
                  <span key={t.id} className="block" title={t.name}>
                    <span className="font-mono">{t.id}</span> <span className="text-ink-500">{t.name}</span>
                  </span>
                ))}
              </td>
              <td>
                <ThresholdInput key={d.threshold} detection={d} onSave={(patch) => save(d, patch)} />
                <span className="mt-1 block text-[11px] text-ink-500">
                  {d.unit} · {d.windowMinutes} min window{d.threshold !== d.defaultThreshold ? ` · default ${d.defaultThreshold}` : ""}
                </span>
              </td>
              <td className="tabular-nums">
                {d.stats.week} / {d.stats.total}
                {d.stats.active > 0 && <span className="block text-xs font-semibold text-danger-600">{d.stats.active} active</span>}
                {d.stats.falsePositives > 0 && <span className="block text-xs text-ink-500">{d.stats.falsePositives} false positive{d.stats.falsePositives === 1 ? "" : "s"}</span>}
              </td>
              <td className="whitespace-nowrap text-ink-700">{d.stats.lastFiredAt ? timeAgo(d.stats.lastFiredAt) : "Never"}</td>
              <td>
                <Toggle label={`${d.title} enabled`} hideLabel checked={d.enabled} onChange={(enabled) => save(d, { enabled })} />
              </td>
            </tr>
          ))}
        </DataTable>
      </Panel>
      <Panel title="Recent runs">
        {data.runs.length ? (
          <ul aria-label="Recent detection runs" className="divide-y divide-sand-400/60 text-sm">
            {data.runs.map((r) => (
              <li key={r.at} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
                <span className="text-ink-700">{formatDateTime(r.at)}</span>
                <span className="text-xs text-ink-500">
                  {r.hits} hit{r.hits === 1 ? "" : "s"} · {r.created} new · {r.updated} updated · {r.durationMs} ms
                </span>
                {r.errors.length > 0 && <span className="w-full text-xs text-danger-600">{r.errors.join("; ")}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-6 py-8 text-center text-ink-500">Detections haven’t run yet. Schedule POST /api/cron/security-detect every 5 minutes, or press Run now.</p>
        )}
      </Panel>
    </div>
  );
}

// --- Posture ---------------------------------------------------------------------------------------

function Posture({ version }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    api("/api/admin/security/posture")
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [version]);
  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!data) return <Skeleton className="h-96" />;
  const areas = [...new Set(data.checks.map((c) => c.area))];
  const rank = { fail: 0, warn: 1, pass: 2, info: 3 };
  return (
    <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
      <Panel title="Security posture">
        <div className="p-5">
          <PostureScore score={data.score} grade={data.grade} counts={data.counts} />
          <p className="mt-4 text-xs text-ink-500">Checked {formatDateTime(data.checkedAt)}. Weighted by impact; informational checks don’t count.</p>
        </div>
      </Panel>
      <div className="flex flex-col gap-6">
        {areas.map((area) => (
          <Panel key={area} title={area}>
            <ul aria-label={area} className="divide-y divide-sand-400/60">
              {data.checks
                .filter((c) => c.area === area)
                .sort((a, b) => rank[a.status] - rank[b.status])
                .map((c) => (
                  <li key={c.id} className="flex gap-3 px-5 py-3.5">
                    <span className="pt-0.5">
                      <PostureIcon status={c.status} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-cocoa-900">{c.title}</span>
                        <StatusPill tone={POSTURE_STATUS[c.status].tone}>{POSTURE_STATUS[c.status].label}</StatusPill>
                        <span className="text-[11px] uppercase tracking-wide text-ink-500">{c.impact} impact</span>
                      </span>
                      <span className="block text-sm text-ink-700">{c.detail}</span>
                      {c.fix && ["warn", "fail"].includes(c.status) && <span className="mt-0.5 block text-sm text-cocoa-900">→ {c.fix}</span>}
                    </span>
                  </li>
                ))}
            </ul>
          </Panel>
        ))}
      </div>
    </div>
  );
}

// --- Threat intel ------------------------------------------------------------------------------------

function Intel({ version }) {
  const { get, setParam } = useUrlParams();
  const days = get("days", "7");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    api(`/api/admin/security/iocs?days=${days}`)
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [days, version]);
  const download = (format, name) => downloadFile(`/api/admin/security/iocs?days=${days}&format=${format}`, name).catch((err) => setError(err.message));
  return (
    <Panel
      title="Indicators of compromise"
      actions={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={() => download("txt", `blocklist-${days}d.txt`)}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Firewall list (.txt)
          </Button>
          <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={() => download("csv", `iocs-${days}d.csv`)}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> CSV
          </Button>
          <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={() => download("json", `iocs-${days}d.json`)}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> JSON
          </Button>
        </div>
      }
    >
      <div className="flex flex-wrap items-end gap-3 border-b border-sand-400 px-5 py-4 sm:px-6">
        <FilterSelect label="Period" value={days} onChange={(v) => setParam("days", v === "7" ? "" : v)} options={[["1", "Last 24 hours"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]]} />
        <p className="max-w-xl text-sm text-ink-700">Attacker IPs from incidents, high-risk events and the blocklist — load the .txt into Cloudflare / your firewall, or the CSV into a SIEM. Private and allow-listed addresses are never included.</p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!data ? (
        <Skeleton className="m-5 h-48" />
      ) : data.indicators.length === 0 ? (
        <p className="px-6 py-10 text-center text-ink-500">No indicators in this period.</p>
      ) : (
        <DataTable caption="Indicators of compromise" head={["IP address", "Sources", { label: "Events", className: "text-right" }, "Last seen", "Incidents", "ATT&CK"]} minWidth={860}>
          {data.indicators.slice(0, 200).map((x) => (
            <tr key={x.ip}>
              <td>
                <Link to={`/admin/security?tab=ip&ip=${encodeURIComponent(x.ip)}`} className="font-mono text-xs text-gold-700 hover:underline">
                  {x.country && <span aria-hidden="true">{flag(x.country)} </span>}
                  {x.ip}
                </Link>
              </td>
              <td className="text-xs text-ink-700">{x.sources.join(", ")}</td>
              <td className="text-right tabular-nums">{x.events}</td>
              <td className="whitespace-nowrap text-ink-700">{x.lastSeen ? timeAgo(x.lastSeen) : "—"}</td>
              <td className="font-mono text-xs">{x.incidents.join(", ") || "—"}</td>
              <td className="font-mono text-xs">{x.techniques.join(", ") || "—"}</td>
            </tr>
          ))}
        </DataTable>
      )}
      {data && <p className="px-5 py-3 text-xs text-ink-500">{data.count} indicator{data.count === 1 ? "" : "s"}{data.count > 200 ? " — the first 200 are shown; downloads include all" : ""}.</p>}
    </Panel>
  );
}

// --- Page --------------------------------------------------------------------------------------------

export default function BlueTeam() {
  const { get, setParamsMany } = useUrlParams();
  const { connected } = useRealtime();
  const { toast } = useToast();
  const tab = TABS.includes(get("tab")) ? get("tab") : "overview";
  const openId = get("incident");
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const open = useCallback((id) => setParamsMany({ incident: id, tab: get("tab") }), [setParamsMany, get]);

  // New / escalated incidents arrive live.
  useSocketEvent(
    "security:incident",
    useCallback(
      (incident) => {
        if (incident.status === "open" && ["high", "critical"].includes(incident.severity)) toast({ message: `${incident.number}: ${incident.title}`, tone: "error" });
        bump();
      },
      [toast, bump]
    )
  );
  const ran = (result) => {
    toast({ message: `Detections ran: ${result.created} new incident${result.created === 1 ? "" : "s"}, ${result.updated} updated.` });
    bump();
  };

  return (
    <AdminPage
      title="Blue team ops"
      subtitle="Detections correlate security events into incidents mapped to MITRE ATT&CK. Triage, respond, measure and harden from one place."
      actions={
        <>
          <span className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-ink-700 ring-1 ring-inset ring-sand-400/70" title={connected ? "New incidents appear automatically" : "Live updates unavailable — use Refresh"}>
            <span className={`h-2 w-2 rounded-full ${connected ? "animate-pulse bg-leaf-800" : "bg-sand-500"}`} aria-hidden="true" />
            {connected ? "Live" : "Offline"}
          </span>
          <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={bump}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </Button>
          <Button as={Link} to="/admin/security" size="sm" variant="outline" className="bg-white">
            Security center
          </Button>
        </>
      }
    >
      <Tabs
        label="Blue team sections"
        value={tab}
        onChange={(t) => setParamsMany({ tab: t === "overview" ? "" : t })}
        tabs={[
          { id: "overview", label: "SOC overview", content: <Overview version={version} onOpen={open} onRan={ran} /> },
          { id: "incidents", label: "Incidents", content: <Incidents version={version} onOpen={open} onCreated={(incident) => { bump(); open(incident.id); }} /> },
          { id: "detections", label: "Detections", content: <Detections version={version} onRan={ran} /> },
          { id: "posture", label: "Posture", content: <Posture version={version} /> },
          { id: "intel", label: "Threat intel", content: <Intel version={version} /> },
        ]}
      />
      {openId && <IncidentPanel key={openId} id={openId} onClose={() => setParamsMany({ incident: "", tab: get("tab") })} onChanged={bump} onOpen={open} />}
    </AdminPage>
  );
}
