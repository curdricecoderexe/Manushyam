import { useCallback, useEffect, useState } from "react";
import { Activity, Ban, Download, Fingerprint, KeyRound, LogOut, Radar, RefreshCw, Search, ShieldAlert, ShieldCheck, ShieldOff, Siren, Trash2, Unlock, UserCheck } from "lucide-react";
import { AdminPage, Panel, StatTile } from "../../components/admin/AdminPage";
import { ColumnChart } from "../../components/admin/ColumnChart";
import { DataTable, ErrorNote, FilterSelect, Pager, SearchInput, Toggle } from "../../components/admin/controls";
import { EventTable, IpButton, RuleDialog, SeverityPill } from "../../components/admin/securityParts";
import { Tabs } from "../../components/ui/Tabs";
import { Field, Skeleton, StatusPill } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { useToast } from "../../toast/context";
import { useRealtime, useSocketEvent } from "../../realtime/context";
import { api, downloadFile } from "../../lib/api";
import { useUrlParams } from "../../lib/admin";
import { formatDate, formatDateTime } from "../../lib/orders";
import { formatPaise } from "../../lib/cn";
import { CATEGORY_OPTIONS, EVENT_TYPES, RANGE_OPTIONS, SEVERITIES, SEVERITY_LABEL, describeAgent, eventLabel, expiryLabel, flag, looksLikeIp, timeAgo } from "../../lib/security";

const TABS = ["overview", "events", "ip", "users", "rules"];

// Loads `path` and reloads when it (or `version`) changes. Returns [data, error, reload, setData].
function useLoad(path, version = 0) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return undefined;
    let cancelled = false;
    api(path)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError("");
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [path, version, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return [data, error, reload, setData];
}

function useNavigation() {
  const { setParamsMany } = useUrlParams();
  const investigate = useCallback((ip) => setParamsMany({ tab: "ip", ip, user: "" }), [setParamsMany]);
  const openUser = useCallback((user) => setParamsMany({ tab: "users", user, ip: "" }), [setParamsMany]);
  return { investigate, openUser };
}

// --- Overview ---------------------------------------------------------------------------------

function ShareBar({ label, value, total, tone = "bg-gold-500" }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <li className="flex flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-cocoa-900">{label}</span>
        <span className="tabular-nums text-ink-700">
          {value.toLocaleString("en-IN")} <span className="text-xs text-ink-500">· {pct}%</span>
        </span>
      </span>
      <span className="h-1.5 overflow-hidden rounded-full bg-panel-sunken" aria-hidden="true">
        <span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.max(pct, value ? 2 : 0)}%` }} />
      </span>
    </li>
  );
}

function Overview({ version, onBlock }) {
  const { get, setParam } = useUrlParams();
  const { investigate, openUser } = useNavigation();
  const hours = get("hours", "24");
  const [data, error] = useLoad(`/api/admin/security/overview?hours=${hours}`, version);

  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-96" />;
  const t = data.totals;
  const day = data.timeline.bucket === "day";
  const chart = data.timeline.points.map((p) => {
    const d = new Date(p.at);
    return {
      key: p.at,
      value: p.events,
      label: day ? d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : d.toLocaleTimeString("en-IN", { hour: "numeric" }),
      fullLabel: day ? formatDate(p.at) : formatDateTime(p.at),
    };
  });
  const sevTotal = SEVERITIES.reduce((s, k) => s + data.severity[k], 0);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FilterSelect label="Period" value={hours} onChange={(v) => setParam("hours", v === "24" ? "" : v)} options={RANGE_OPTIONS} />
        <p className="flex items-center gap-2 text-sm text-ink-700">
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${data.settings.autoBlock ? "bg-leaf-800" : "bg-warn-800"}`} aria-hidden="true" />
          Auto-block {data.settings.autoBlock ? `on — ${data.settings.threshold} points in ${data.settings.windowMinutes} min` : "off"}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-6">
        <StatTile label="Security events" value={t.events} hint={`${t.logins} sign-ins`} icon={<Activity aria-hidden="true" />} />
        <StatTile label="High risk" value={t.highRisk} hint="High + critical" icon={<Siren aria-hidden="true" />} tone="alert" />
        <StatTile label="Attacks blocked" value={t.threats} hint="Injection, XSS, probes, tools" icon={<ShieldAlert aria-hidden="true" />} tone="alert" />
        <StatTile label="Failed sign-ins" value={t.failedLogins} hint="Passwords, codes, lockouts" icon={<KeyRound aria-hidden="true" />} />
        <StatTile label="Blocked IPs" value={t.activeBlocks} hint={`${t.autoBlocked} auto-blocked · ${t.blockedRequests} retries`} icon={<Ban aria-hidden="true" />} />
        <StatTile label="Signed-in users" value={t.activeUsers} hint={`from ${t.loginIps} IP addresses`} icon={<UserCheck aria-hidden="true" />} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <Panel className="p-5 sm:p-6">
          <ColumnChart title={`Security events per ${day ? "day" : "hour"} (excluding sign-ins)`} data={chart} categoryLabel={day ? "Day" : "Hour"} />
        </Panel>
        <Panel title="By severity">
          <ul className="flex flex-col gap-4 p-5 sm:p-6">
            {[...SEVERITIES].reverse().map((s) => (
              <ShareBar key={s} label={SEVERITY_LABEL[s]} value={data.severity[s]} total={sevTotal} tone={s === "critical" || s === "high" ? "bg-danger-600" : s === "medium" ? "bg-warn-800" : "bg-gold-500"} />
            ))}
          </ul>
        </Panel>
      </div>

      <div className="grid gap-6 xl:grid-cols-[3fr_2fr]">
        <Panel title="Most suspicious IP addresses">
          {data.topIps.length === 0 ? (
            <p className="p-8 text-center text-ink-500">No suspicious activity in this period.</p>
          ) : (
            <DataTable caption="Most suspicious IP addresses" head={["IP", "Worst", "Events", "Score", "Last seen", ""]} minWidth={640}>
              {data.topIps.map((ip) => (
                <tr key={ip.ip}>
                  <td>
                    <IpButton ip={ip.ip} country={ip.country} onInvestigate={investigate} />
                    <span className="block text-[11px] text-ink-500">{ip.types.slice(0, 3).map(eventLabel).join(" · ")}</span>
                  </td>
                  <td>
                    <SeverityPill severity={ip.worst} />
                  </td>
                  <td className="tabular-nums">{ip.events}</td>
                  <td className="tabular-nums">{ip.score}</td>
                  <td className="whitespace-nowrap text-ink-700">{timeAgo(ip.lastSeen)}</td>
                  <td className="text-right">
                    {ip.blocked ? (
                      <StatusPill tone="red">Blocked</StatusPill>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => onBlock(ip.ip)} className="gap-1.5 bg-white">
                        <Ban className="h-3.5 w-3.5" aria-hidden="true" /> Block
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </Panel>
        <Panel title="What happened">
          {data.byType.length === 0 ? (
            <p className="p-8 text-center text-ink-500">Nothing recorded yet.</p>
          ) : (
            <ul className="flex flex-col gap-4 p-5 sm:p-6">
              {data.byType.slice(0, 10).map((b) => (
                <ShareBar key={b.type} label={eventLabel(b.type)} value={b.count} total={t.events} tone={b.type.startsWith("threat.") || b.type === "ip.auto_blocked" ? "bg-danger-600" : "bg-gold-500"} />
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="Recent high-risk events">
        {data.recent.length === 0 ? <p className="p-8 text-center text-ink-500">No high-risk events in this period.</p> : <EventTable events={data.recent} onInvestigate={investigate} onUser={openUser} caption="Recent high-risk events" />}
      </Panel>
    </div>
  );
}

// --- Event log --------------------------------------------------------------------------------

function EventsTab({ version }) {
  const { get, setParam } = useUrlParams();
  const { investigate, openUser } = useNavigation();
  const filters = { category: get("category"), type: get("type"), severity: get("severity"), ip: get("fip"), email: get("email"), from: get("from"), to: get("to") };
  const page = get("page", "1");
  const qs = new URLSearchParams({ page, ...Object.fromEntries(Object.entries({ ...filters, ip: filters.ip }).filter(([, v]) => v)) });
  const [data, error] = useLoad(`/api/admin/security/events?${qs}`, version);
  const exportQs = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, v]) => v)));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <FilterSelect label="Category" value={filters.category} onChange={(v) => setParam("category", v)} options={CATEGORY_OPTIONS} />
        <FilterSelect label="Event" value={filters.type} onChange={(v) => setParam("type", v)} options={[["", "Any event"], ...EVENT_TYPES.map((k) => [k, eventLabel(k)])]} />
        <FilterSelect label="Severity" value={filters.severity} onChange={(v) => setParam("severity", v)} options={[["", "Any"], ...SEVERITIES.map((s) => [s, `${SEVERITY_LABEL[s]} and above`])]} />
        <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-700">
          From
          <input type="date" value={filters.from} onChange={(e) => setParam("from", e.target.value)} className="h-11 rounded-md border border-sand-400 bg-white px-2.5 text-sm" />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-700">
          To
          <input type="date" value={filters.to} onChange={(e) => setParam("to", e.target.value)} className="h-11 rounded-md border border-sand-400 bg-white px-2.5 text-sm" />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput id="sec-ip" label="Filter by IP address" value={filters.ip} onCommit={(v) => setParam("fip", looksLikeIp(v) || !v ? v : filters.ip)} placeholder="IP address" />
        <SearchInput id="sec-email" label="Filter by email" value={filters.email} onCommit={(v) => setParam("email", v)} placeholder="Exact email address" />
        <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={() => downloadFile(`/api/admin/security/events.csv?${exportQs}`, "security-events.csv")}>
          <Download className="h-4 w-4" aria-hidden="true" /> Export CSV
        </Button>
      </div>
      <ErrorNote>{error}</ErrorNote>
      <Panel>
        {!data ? (
          <Skeleton className="m-5 h-64" />
        ) : data.events.length === 0 ? (
          <p className="p-8 text-center text-ink-500">No events match these filters.</p>
        ) : (
          <>
            <p className="border-b border-sand-400/60 px-5 py-3 text-xs text-ink-500">{data.total.toLocaleString("en-IN")} events</p>
            <EventTable events={data.events} onInvestigate={investigate} onUser={openUser} />
          </>
        )}
      </Panel>
      {data && <Pager page={data.page} pages={data.pages} onPage={(p) => setParam("page", String(p))} />}
    </div>
  );
}

// --- IP intelligence --------------------------------------------------------------------------

function Fact({ label, children }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className="break-all text-sm font-medium text-cocoa-900">{children}</dd>
    </div>
  );
}

function IpTab({ version, onBlock, onAllow, onRulesChanged }) {
  const { get, setParam } = useUrlParams();
  const { openUser } = useNavigation();
  const { toast } = useToast();
  const ip = get("ip");
  const [text, setText] = useState(ip);
  const [data, error, reload] = useLoad(ip ? `/api/admin/security/ip?ip=${encodeURIComponent(ip)}` : null, version);
  // Follow the URL when another tab sends us an address.
  const [shownIp, setShownIp] = useState(ip);
  if (shownIp !== ip) {
    setShownIp(ip);
    setText(ip);
  }

  async function removeRule(rule) {
    try {
      await api(`/api/admin/security/rules/${rule.id}`, { method: "DELETE" });
      toast({ message: `Removed the ${rule.kind} rule for ${rule.target}.` });
      reload();
      onRulesChanged();
    } catch (err) {
      toast({ message: err.message, tone: "error" });
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setParam("ip", text.trim());
        }}
      >
        <Field label="IP address" value={text} onChange={(e) => setText(e.target.value)} placeholder="203.0.113.7 or 2001:db8::1" className="w-full sm:w-auto sm:min-w-[240px] sm:flex-none" inputClassName="font-mono" />
        <Button type="submit" variant="brown" size="sm" className="gap-1.5" disabled={!looksLikeIp(text.trim())}>
          <Search className="h-4 w-4" aria-hidden="true" /> Investigate
        </Button>
      </form>

      {!ip ? (
        <Panel className="p-8 text-center text-ink-500">
          <Radar className="mx-auto mb-3 h-8 w-8 text-gold-700" aria-hidden="true" />
          Enter an IP address, or pick one from the overview or event log, to see everything it has done, who used it and whether it’s blocked.
        </Panel>
      ) : error ? (
        <ErrorNote>{error}</ErrorNote>
      ) : !data ? (
        <Skeleton className="h-96" />
      ) : (
        <>
          <Panel className="p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 flex-col gap-2">
                <h2 className="flex flex-wrap items-center gap-2 font-mono text-xl text-cocoa-900">
                  {data.countries[0] && <span aria-hidden="true">{flag(data.countries[0])}</span>}
                  {data.ip}
                </h2>
                <div className="flex flex-wrap gap-2">
                  {data.blockedBy ? <StatusPill tone="red">Blocked ({data.blockedBy})</StatusPill> : <StatusPill tone="green">Not blocked</StatusPill>}
                  {data.allowedBy && <StatusPill tone="blue">Allow-listed ({data.allowedBy})</StatusPill>}
                  {data.isYou && <StatusPill tone="purple">Your connection</StatusPill>}
                  <StatusPill tone="grey">
                    {data.version} · {data.scope}
                  </StatusPill>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {!data.blockedBy && !data.isYou && (
                  <Button size="sm" variant="danger" className="gap-1.5" onClick={() => onBlock(data.ip)}>
                    <Ban className="h-4 w-4" aria-hidden="true" /> Block
                  </Button>
                )}
                {!data.allowedBy && (
                  <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={() => onAllow(data.ip)}>
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" /> Allow-list
                  </Button>
                )}
              </div>
            </div>
            <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <Fact label="Hostname">{data.hostnames[0] ?? "—"}</Fact>
              <Fact label="Country">{data.countries.length ? data.countries.join(", ") : "Unknown"}</Fact>
              <Fact label="First seen">{data.firstSeen ? formatDateTime(data.firstSeen) : "—"}</Fact>
              <Fact label="Last seen">{data.lastSeen ? timeAgo(data.lastSeen) : "—"}</Fact>
              <Fact label="Events recorded">{data.totalEvents.toLocaleString("en-IN")}</Fact>
              <Fact label="Threat score now">
                <span className={data.score >= data.threshold * 0.6 ? "text-danger-600" : undefined}>
                  {data.score} / {data.threshold}
                </span>
              </Fact>
            </dl>
            {data.scope !== "public" && <p className="mt-4 text-xs text-ink-500">This is a {data.scope} address. If every visitor shows one, the API isn’t reading the real client IP — check TRUST_PROXY_HOPS.</p>}
          </Panel>

          {data.rules.length > 0 && (
            <Panel title="Rules for this address">
              <ul className="divide-y divide-sand-400/60">
                {data.rules.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                    <span className="flex flex-wrap items-center gap-2">
                      <StatusPill tone={r.kind === "block" ? "red" : "blue"}>{r.kind === "block" ? "Block" : "Allow"}</StatusPill>
                      <span className="text-ink-700">{r.reason ?? "No reason given"}</span>
                      <span className="text-xs text-ink-500">
                        {r.source === "auto" ? "automatic" : r.createdByEmail} · expires {expiryLabel(r.expiresAt).toLowerCase()} · {r.hits} hits
                      </span>
                    </span>
                    <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={() => removeRule(r)}>
                      <ShieldOff className="h-4 w-4" aria-hidden="true" /> Remove
                    </Button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          <div className="grid gap-6 xl:grid-cols-2">
            <Panel title="Accounts seen from this IP">
              {data.users.length === 0 ? (
                <p className="p-6 text-center text-ink-500">No signed-in account has used this address.</p>
              ) : (
                <ul className="divide-y divide-sand-400/60">
                  {data.users.map((u) => (
                    <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                      <button type="button" onClick={() => openUser(u.id)} className="min-w-0 break-all text-left font-medium text-gold-700 underline-offset-2 hover:underline">
                        {u.email}
                      </button>
                      <span className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
                        <StatusPill tone={u.role === "admin" ? "purple" : u.role === "staff" ? "blue" : "grey"}>{u.role}</StatusPill>
                        {u.sources.join(", ")} · {timeAgo(u.last)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title="Activity breakdown">
              {data.byType.length === 0 ? (
                <p className="p-6 text-center text-ink-500">Nothing recorded for this address.</p>
              ) : (
                <ul className="flex flex-col gap-4 p-5">
                  {data.byType.map((b) => (
                    <ShareBar key={b.type} label={eventLabel(b.type)} value={b.count} total={data.totalEvents} tone={b.type.startsWith("threat.") ? "bg-danger-600" : "bg-gold-500"} />
                  ))}
                </ul>
              )}
              {data.userAgents.length > 0 && (
                <div className="border-t border-sand-400/60 px-5 py-4">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">Devices & tools</h3>
                  <ul className="flex flex-col gap-1.5 text-xs">
                    {data.userAgents.map((ua) => (
                      <li key={ua} className="break-all">
                        <span className="font-semibold text-cocoa-900">{describeAgent(ua)}</span> <span className="font-mono text-ink-500">{ua}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Panel>
          </div>

          <Panel title="Latest events from this IP">
            {data.events.length === 0 ? <p className="p-6 text-center text-ink-500">No events.</p> : <EventTable events={data.events} onInvestigate={(v) => setParam("ip", v)} onUser={openUser} />}
          </Panel>
        </>
      )}
    </div>
  );
}

// --- User activity ----------------------------------------------------------------------------

function UserPicker() {
  const { get, setParam } = useUrlParams();
  const q = get("uq");
  const [data] = useLoad(`/api/admin/users?${new URLSearchParams({ ...(q ? { q } : {}) })}`);
  const users = data?.users ?? [];
  return (
    <div className="flex flex-col gap-4">
      <SearchInput id="sec-user" label="Search users" value={q} onCommit={(v) => setParam("uq", v)} placeholder="Search by name or email" />
      <Panel>
        {!data ? (
          <Skeleton className="m-5 h-48" />
        ) : users.length === 0 ? (
          <p className="p-8 text-center text-ink-500">No users match.</p>
        ) : (
          <DataTable caption="Users" head={["Account", "Role", "Last sign-in", ""]} minWidth={560}>
            {users.map((u) => (
              <tr key={u.id}>
                <td>
                  <span className="block font-medium text-cocoa-900">{u.name}</span>
                  <span className="break-all text-xs text-ink-500">{u.email}</span>
                </td>
                <td>
                  <StatusPill tone={u.role === "admin" ? "purple" : u.role === "staff" ? "blue" : "grey"}>{u.role}</StatusPill>
                </td>
                <td className="whitespace-nowrap text-ink-700">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : "Never"}</td>
                <td className="text-right">
                  <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={() => setParam("user", u.id)}>
                    <Fingerprint className="h-4 w-4" aria-hidden="true" /> Activity
                  </Button>
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </Panel>
    </div>
  );
}

function UserActivity({ userId, version, onBlock }) {
  const { setParam } = useUrlParams();
  const { investigate } = useNavigation();
  const { toast } = useToast();
  const [data, error, reload] = useLoad(`/api/admin/security/users/${userId}`, version);
  const [busy, setBusy] = useState(false);

  async function act(path, message) {
    setBusy(true);
    try {
      await api(`/api/admin/security/users/${userId}/${path}`, { method: "POST" });
      toast({ message });
      reload();
    } catch (err) {
      toast({ message: err.message, tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!data) return <Skeleton className="h-96" />;
  const u = data.user;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Button size="sm" variant="ghost" onClick={() => setParam("user", "")}>
          ← All users
        </Button>
      </div>
      <Panel className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-xl text-cocoa-900">{u.name}</h2>
            <p className="break-all text-sm text-ink-700">{u.email}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <StatusPill tone={u.role === "admin" ? "purple" : u.role === "staff" ? "blue" : "grey"}>{u.role}</StatusPill>
              <StatusPill tone={u.status === "active" ? "green" : u.status === "deleted" ? "red" : "amber"}>{u.status}</StatusPill>
              {u.lockedUntil && <StatusPill tone="red">Locked until {formatDateTime(u.lockedUntil)}</StatusPill>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {u.lockedUntil && (
              <Button size="sm" variant="outline" className="gap-1.5 bg-white" disabled={busy} onClick={() => act("unlock", "Sign-in unlocked.")}>
                <Unlock className="h-4 w-4" aria-hidden="true" /> Unlock sign-in
              </Button>
            )}
            <Button size="sm" variant="danger" className="gap-1.5" disabled={busy || data.sessions.length === 0} onClick={() => act("logout", `${u.email} was signed out of every device.`)}>
              <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out everywhere
            </Button>
          </div>
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <Fact label="Joined">{formatDate(u.createdAt)}</Fact>
          <Fact label="Last sign-in">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "Never"}</Fact>
          <Fact label="Sign-ins recorded">{data.stats.logins}</Fact>
          <Fact label="Failed attempts">
            <span className={data.stats.failures ? "text-danger-600" : undefined}>{data.stats.failures}</span>
          </Fact>
          <Fact label="Attacks from account">
            <span className={data.stats.threats ? "text-danger-600" : undefined}>{data.stats.threats}</span>
          </Fact>
          <Fact label="Orders">{data.stats.orders}</Fact>
        </dl>
      </Panel>

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title={`Active sessions (${data.sessions.length})`}>
          {data.sessions.length === 0 ? (
            <p className="p-6 text-center text-ink-500">Not signed in anywhere.</p>
          ) : (
            <ul className="divide-y divide-sand-400/60">
              {data.sessions.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                  <span>
                    <span className="block font-medium text-cocoa-900">{describeAgent(s.userAgent)}</span>
                    <span className="text-xs text-ink-500">Signed in {timeAgo(s.startedAt)} · expires {formatDate(s.expiresAt)}</span>
                  </span>
                  <IpButton ip={s.ip} onInvestigate={investigate} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="IP addresses used">
          {data.ips.length === 0 ? (
            <p className="p-6 text-center text-ink-500">No IP addresses recorded.</p>
          ) : (
            <DataTable caption="IP addresses used" head={["IP", "Events", "Failures", "Last seen", ""]} minWidth={480}>
              {data.ips.map((i) => (
                <tr key={i.ip}>
                  <td>
                    <IpButton ip={i.ip} country={i.country} onInvestigate={investigate} />
                  </td>
                  <td className="tabular-nums">{i.events}</td>
                  <td className={`tabular-nums ${i.failures ? "text-danger-600" : ""}`}>{i.failures}</td>
                  <td className="whitespace-nowrap text-ink-700">{timeAgo(i.lastSeen)}</td>
                  <td className="text-right">
                    {i.blocked ? (
                      <StatusPill tone="red">Blocked</StatusPill>
                    ) : (
                      <Button size="sm" variant="outline" className="bg-white" onClick={() => onBlock(i.ip)} aria-label={`Block ${i.ip}`}>
                        <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </Panel>
      </div>

      <Panel title="Security timeline">
        {data.events.length === 0 ? <p className="p-6 text-center text-ink-500">No security events for this account.</p> : <EventTable events={data.events} onInvestigate={investigate} caption="Security timeline" />}
      </Panel>

      {data.audit.length > 0 && (
        <Panel title="Admin actions by this person">
          <DataTable caption="Admin actions" head={["When", "Action", "Record", "IP"]} minWidth={620}>
            {data.audit.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap text-ink-700">{formatDateTime(a.createdAt)}</td>
                <td className="font-mono text-xs">{a.action}</td>
                <td className="text-xs text-ink-700">{a.summary ?? a.resourceId ?? "—"}</td>
                <td>
                  <IpButton ip={a.ip?.replace(/^::ffff:/, "")} onInvestigate={investigate} />
                </td>
              </tr>
            ))}
          </DataTable>
        </Panel>
      )}

      {data.orders.length > 0 && (
        <Panel title="Recent orders">
          <ul className="divide-y divide-sand-400/60">
            {data.orders.map((o) => (
              <li key={o.orderNumber} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                <span className="font-mono">{o.orderNumber}</span>
                <span className="flex items-center gap-3 text-ink-700">
                  <StatusPill tone="grey">{o.status}</StatusPill>
                  {formatPaise(o.total)} · {formatDate(o.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function UsersTab({ version, onBlock }) {
  const { get } = useUrlParams();
  const user = get("user");
  return user ? <UserActivity userId={user} version={version} onBlock={onBlock} /> : <UserPicker />;
}

// --- Blocklist & settings ---------------------------------------------------------------------

function SettingsPanel() {
  const { toast } = useToast();
  const [data, error, , setData] = useLoad("/api/admin/security/settings");
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(null);
  if (data && data !== loaded) {
    setLoaded(data);
    setDraft(data.settings);
  }

  async function save(patch) {
    setBusy(true);
    try {
      const res = await api("/api/admin/security/settings", { method: "PUT", body: patch });
      setData(res);
      toast({ message: "Security settings saved." });
    } catch (err) {
      toast({ message: err.message, tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  if (!draft) return <Panel title="Protection settings">{error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="m-5 h-48" />}</Panel>;
  const num = (k) => ({ type: "number", value: draft[k], onChange: (e) => setDraft((d) => ({ ...d, [k]: e.target.value === "" ? "" : Number(e.target.value) })) });

  return (
    <Panel title="Protection settings">
      <div className="flex flex-col gap-4 p-5 sm:p-6">
        <Toggle checked={draft.autoBlock} disabled={busy} onChange={(v) => save({ autoBlock: v })} label="Block attacking IPs automatically" />
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            save({ threshold: draft.threshold, windowMinutes: draft.windowMinutes, blockHours: draft.blockHours });
          }}
        >
          <Field label="Threat score to block" min={5} max={1000} {...num("threshold")} />
          <Field label="Within (minutes)" min={1} max={1440} {...num("windowMinutes")} />
          <Field label="Block for (hours, 0 = forever)" min={0} max={8760} {...num("blockHours")} />
          <p className="text-xs text-ink-500 sm:col-span-3">Points per event: low 1 · medium 3 · high 10 · critical 25. With the defaults, three attack requests or about ten failed sign-ins in 10 minutes block the IP for a day. Your own and allow-listed addresses are never blocked automatically.</p>
          <div className="sm:col-span-3">
            <Button type="submit" size="sm" variant="brown" disabled={busy}>
              Save thresholds
            </Button>
          </div>
        </form>
        <Toggle checked={draft.blockScanners} disabled={busy} onChange={(v) => save({ blockScanners: v })} label="Refuse known attack tools (sqlmap, nikto, nuclei…)" />
        <Toggle checked={draft.alertAdmins} disabled={busy} onChange={(v) => save({ alertAdmins: v })} label="Notify admins about high-risk events" />
        <Toggle checked={draft.customerLoginOtp} disabled={busy} onChange={(v) => save({ customerLoginOtp: v })} label="Email a 6-digit code to customers on every sign-in" />
        <p className="-mt-2 text-xs text-ink-500">Staff and admins are always asked for a code — this only controls the extra step for customers.</p>
      </div>
    </Panel>
  );
}

function RulesTab({ version, onAdd, onRulesChanged }) {
  const { get, setParam } = useUrlParams();
  const { investigate } = useNavigation();
  const { toast } = useToast();
  const kind = get("kind");
  const q = get("rq");
  const [data, error, reload] = useLoad(`/api/admin/security/rules?${new URLSearchParams({ ...(kind ? { kind } : {}), ...(q ? { q } : {}) })}`, version);

  async function remove(rule) {
    try {
      await api(`/api/admin/security/rules/${rule.id}`, { method: "DELETE" });
      toast({ message: `Removed ${rule.target}.` });
      reload();
      onRulesChanged();
    } catch (err) {
      toast({ message: err.message, tone: "error" });
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[2fr_1fr]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <FilterSelect label="Show" value={kind} onChange={(v) => setParam("kind", v)} options={[["", "All rules"], ["block", "Blocked"], ["allow", "Allow list"]]} />
          <SearchInput id="sec-rule" label="Find an address" value={q} onCommit={(v) => setParam("rq", v)} placeholder="Starts with…" />
          <Button size="sm" variant="danger" className="gap-1.5" onClick={() => onAdd("block")}>
            <Ban className="h-4 w-4" aria-hidden="true" /> Block IP
          </Button>
          <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={() => onAdd("allow")}>
            <ShieldCheck className="h-4 w-4" aria-hidden="true" /> Allow IP
          </Button>
        </div>
        {data?.yourIp && (
          <p className="text-xs text-ink-500">
            Your connection: <span className="font-mono">{data.yourIp}</span> — add your office network to the allow list so it can never be auto-blocked.
          </p>
        )}
        <ErrorNote>{error}</ErrorNote>
        <Panel>
          {!data ? (
            <Skeleton className="m-5 h-48" />
          ) : data.rules.length === 0 ? (
            <p className="p-8 text-center text-ink-500">No rules yet.</p>
          ) : (
            <DataTable caption="IP rules" head={["Address", "Rule", "Reason", "Hits", "Expires", ""]} minWidth={760}>
              {data.rules.map((r) => (
                <tr key={r.id}>
                  <td>
                    <IpButton ip={r.target} onInvestigate={(v) => (v.includes("/") ? null : investigate(v))} />
                  </td>
                  <td>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <StatusPill tone={r.kind === "block" ? "red" : "blue"}>{r.kind === "block" ? "Block" : "Allow"}</StatusPill>
                      <span className="text-[11px] text-ink-500">{r.source === "auto" ? "automatic" : r.createdByEmail}</span>
                    </span>
                  </td>
                  <td className="max-w-[260px] text-xs text-ink-700">{r.reason ?? "—"}</td>
                  <td className="tabular-nums">
                    {r.hits}
                    {r.lastHitAt && <span className="block text-[11px] text-ink-500">{timeAgo(r.lastHitAt)}</span>}
                  </td>
                  <td className="whitespace-nowrap text-ink-700">{expiryLabel(r.expiresAt)}</td>
                  <td className="text-right">
                    <Button size="sm" variant="outline" className="bg-white" onClick={() => remove(r)} aria-label={`Remove rule for ${r.target}`}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </Panel>
      </div>
      <SettingsPanel />
    </div>
  );
}

// --- Page -------------------------------------------------------------------------------------

export default function Security() {
  const { get, setParamsMany } = useUrlParams();
  const { connected } = useRealtime();
  const { toast } = useToast();
  const tab = TABS.includes(get("tab")) ? get("tab") : "overview";
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState(null); // { kind, target }
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  // High-risk events arrive live; refresh the open view at most every few seconds.
  const [pendingLive, setPendingLive] = useState(0);
  useSocketEvent(
    "security:event",
    useCallback(
      (event) => {
        setPendingLive((n) => n + 1);
        if (event.severity === "critical") toast({ message: `${eventLabel(event.type)}${event.ip ? ` from ${event.ip}` : ""}`, tone: "error" });
      },
      [toast]
    )
  );
  useEffect(() => {
    if (!pendingLive) return undefined;
    const t = setTimeout(() => {
      setPendingLive(0);
      bump();
    }, 4000);
    return () => clearTimeout(t);
  }, [pendingLive, bump]);

  const openBlock = useCallback((target) => setDialog({ kind: "block", target }), []);
  const openAllow = useCallback((target) => setDialog({ kind: "allow", target }), []);

  return (
    <AdminPage
      title="Security center"
      subtitle="Sign-ins, attacks and suspicious activity across the shop — investigate any IP or account and block it in one click."
      actions={
        <>
          <span className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-ink-700 ring-1 ring-inset ring-sand-400/70" title={connected ? "New high-risk events appear automatically" : "Live updates unavailable — use Refresh"}>
            <span className={`h-2 w-2 rounded-full ${connected ? "animate-pulse bg-leaf-800" : "bg-sand-500"}`} aria-hidden="true" />
            {connected ? "Live" : "Offline"}
          </span>
          <Button size="sm" variant="outline" className="gap-1.5 bg-white" onClick={bump}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </Button>
          <Button size="sm" variant="danger" className="gap-1.5" onClick={() => openBlock("")}>
            <Ban className="h-4 w-4" aria-hidden="true" /> Block IP
          </Button>
        </>
      }
    >
      <Tabs
        label="Security sections"
        value={tab}
        onChange={(t) => setParamsMany({ tab: t === "overview" ? "" : t })}
        tabs={[
          { id: "overview", label: "Overview", content: <Overview version={version} onBlock={openBlock} /> },
          { id: "events", label: "Event log", content: <EventsTab version={version} /> },
          { id: "ip", label: "IP intelligence", content: <IpTab version={version} onBlock={openBlock} onAllow={openAllow} onRulesChanged={bump} /> },
          { id: "users", label: "User activity", content: <UsersTab version={version} onBlock={openBlock} /> },
          { id: "rules", label: "Blocklist & settings", content: <RulesTab version={version} onAdd={(kind) => setDialog({ kind, target: "" })} onRulesChanged={bump} /> },
        ]}
      />
      {dialog && <RuleDialog key={`${dialog.kind}:${dialog.target}`} open onClose={() => setDialog(null)} initial={dialog} onSaved={bump} />}
    </AdminPage>
  );
}

