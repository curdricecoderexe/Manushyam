import { Fragment, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { DataTable, ErrorNote, FilterSelect } from "./controls";
import { Dialog } from "../ui/Dialog";
import { Field, StatusPill } from "../ui/primitives";
import { Button } from "../ui/button";
import { useToast } from "../../toast/context";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/orders";
import { BLOCK_DURATIONS, SEVERITY_LABEL, SEVERITY_TONE, describeAgent, eventLabel, flag } from "../../lib/security";
import { cn } from "../../lib/cn";

export function SeverityPill({ severity }) {
  return (
    <StatusPill tone={SEVERITY_TONE[severity]} className={cn(severity === "critical" && "ring-1 ring-inset ring-danger-600")}>
      {SEVERITY_LABEL[severity] ?? severity}
    </StatusPill>
  );
}

// An IP address that opens the IP intelligence tab.
export function IpButton({ ip, country, onInvestigate }) {
  if (!ip) return <span className="text-ink-500">—</span>;
  return (
    <button type="button" onClick={() => onInvestigate(ip)} className="inline-flex min-h-[32px] min-w-[32px] items-center gap-1 rounded font-mono text-xs text-gold-700 underline-offset-2 hover:underline" title={`Investigate ${ip}`} aria-label={`Investigate ${ip}${country ? ` (${country})` : ""}`}>
      {country && <span aria-hidden="true">{flag(country)}</span>}
      <span className="break-all">{ip}</span>
    </button>
  );
}

function Details({ event }) {
  const rows = [
    ["Request", [event.method, event.path].filter(Boolean).join(" ") || "—"],
    ["Status", event.status ?? "—"],
    ["Device", event.userAgent ? `${describeAgent(event.userAgent)} — ${event.userAgent}` : "—"],
    ["Request id", event.requestId ?? "—"],
    ...Object.entries(event.details ?? {}).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)]),
  ];
  return (
    <dl className="grid grid-cols-[minmax(90px,auto)_1fr] gap-x-4 gap-y-1.5 text-xs">
      {rows.map(([k, v]) => (
        <Fragment key={k}>
          <dt className="capitalize text-ink-500">{k}</dt>
          <dd className="break-all font-mono text-cocoa-900">{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

// Event log table with expandable request details.
export function EventTable({ events, onInvestigate, onUser, caption = "Security events" }) {
  const [open, setOpen] = useState(null);
  return (
    <DataTable caption={caption} head={["When", "Severity", "Event", "IP", "Account", "Where"]} minWidth={860}>
      {events.map((e) => (
        <Fragment key={e.id}>
          <tr className={cn(e.severity === "critical" && "bg-danger-50/40")}>
            <td className="whitespace-nowrap text-ink-700">{formatDateTime(e.createdAt)}</td>
            <td>
              <SeverityPill severity={e.severity} />
            </td>
            <td>
              <button type="button" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)} className="text-left font-medium text-cocoa-900 underline-offset-2 hover:underline">
                {eventLabel(e.type)}
              </button>
              <span className="block font-mono text-[11px] text-ink-500">{e.type}</span>
            </td>
            <td>
              <IpButton ip={e.ip} country={e.country} onInvestigate={onInvestigate} />
            </td>
            <td className="text-xs">
              {e.account ? (
                <button type="button" onClick={() => onUser?.(e.account.id)} className="break-all text-left text-gold-700 underline-offset-2 hover:underline">
                  {e.account.email}
                </button>
              ) : (
                <span className="break-all text-ink-500">{e.email ?? "Anonymous"}</span>
              )}
            </td>
            <td className="max-w-[220px] truncate font-mono text-xs text-ink-500" title={e.path}>
              {e.path ?? "—"}
            </td>
          </tr>
          {open === e.id && (
            <tr className="bg-panel-muted">
              <td colSpan={6}>
                <Details event={e} />
              </td>
            </tr>
          )}
        </Fragment>
      ))}
    </DataTable>
  );
}

// Block (or allow-list) an address or range, with a duration and reason.
export function RuleDialog({ open, onClose, initial, onSaved }) {
  const { toast } = useToast();
  const [kind, setKind] = useState(initial?.kind ?? "block");
  const [target, setTarget] = useState(initial?.target ?? "");
  const [hours, setHours] = useState("24");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = { kind, target: target.trim(), ...(reason.trim() ? { reason: reason.trim() } : {}), ...(kind === "block" && Number(hours) ? { hours: Number(hours) } : {}) };
      const { rule } = await api("/api/admin/security/rules", { method: "POST", body });
      toast({ message: kind === "block" ? `${rule.target} is blocked.` : `${rule.target} is on the allow list.` });
      onSaved?.(rule);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={kind === "block" ? "Block IP address" : "Allow-list IP address"} side="right" className="admin-scope">
      <form aria-label="IP rule" onSubmit={submit} className="flex flex-col gap-4 p-5">
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Rule type">
          {[
            ["block", "Block", ShieldAlert, "Refuse every request"],
            ["allow", "Allow", ShieldCheck, "Never auto-block"],
          ].map(([id, label, Icon, hint]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={kind === id}
              onClick={() => setKind(id)}
              className={cn("flex flex-col items-start gap-1 rounded-md border p-3 text-left text-sm transition-colors", kind === id ? (id === "block" ? "border-danger-600 bg-danger-50" : "border-leaf-800 bg-leaf-50") : "border-sand-400 bg-white hover:bg-panel-muted")}
            >
              <span className="inline-flex items-center gap-1.5 font-semibold text-cocoa-900">
                <Icon className="h-4 w-4" aria-hidden="true" /> {label}
              </span>
              <span className="text-xs text-ink-500">{hint}</span>
            </button>
          ))}
        </div>
        <Field label="IP address or CIDR range" required value={target} onChange={(e) => setTarget(e.target.value)} placeholder="203.0.113.7 or 203.0.113.0/24" inputClassName="font-mono" />
        {kind === "block" && <FilterSelect label="Block for" value={hours} onChange={setHours} options={BLOCK_DURATIONS} />}
        <Field label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Card testing, credential stuffing" />
        {kind === "block" && <p className="text-sm text-ink-500">Blocked visitors get a 403 on every request, including the storefront API. Ranges wider than /8 (IPv4) or /24 (IPv6) are refused, and so is your own connection.</p>}
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" variant={kind === "block" ? "danger" : "brown"} size="sm" disabled={busy || !target.trim()}>
          {kind === "block" ? "Block" : "Add to allow list"}
        </Button>
      </form>
    </Dialog>
  );
}
