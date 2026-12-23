import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, CheckCircle2, CreditCard, RotateCw, Webhook } from "lucide-react";
import { AdminPage, Panel, StatTile } from "../../components/admin/AdminPage";
import { DataTable, ErrorNote, FilterSelect, Pager, SearchInput } from "../../components/admin/controls";
import { Dialog } from "../../components/ui/Dialog";
import { Skeleton, StatusPill } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { useToast } from "../../toast/context";
import { api, API_BASE } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useUrlParams } from "../../lib/admin";
import { formatDateTime } from "../../lib/orders";
import { PROVIDER_LABELS, WEBHOOK_STATUS_LABELS, WEBHOOK_STATUS_TONES, timeAgo } from "../../lib/payments";

const webhookUrl = (path) => `${API_BASE || window.location.origin}${path}`;

function ToggleRow({ label, hint, checked, onChange, busy, onLabel = "On", offLabel = "Off", danger }) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-md border border-sand-400 bg-white px-3 py-2.5">
      <div className="min-w-0">
        <p className="font-medium text-cocoa-900">{label}</p>
        <p className="text-xs text-ink-500">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={busy}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-gold-400",
          checked
            ? danger
              ? "border-danger-600 bg-danger-600"
              : "border-gold-600 bg-gold-600"
            : "border-sand-400 bg-sand-400/40",
          busy && "opacity-60"
        )}
        title={checked ? onLabel : offLabel}
      >
        <span
          className={cn(
            "inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform",
            checked ? "translate-x-5" : "translate-x-0.5"
          )}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}

function SetupPanel({ status, onPatched }) {
  const { toast } = useToast();
  const rz = status.razorpay;
  const codEnabled = Boolean(status.cod?.enabled);
  const [busy, setBusy] = useState(false);

  async function patch(body) {
    setBusy(true);
    try {
      const next = await api("/api/admin/payments/settings", { method: "PATCH", body });
      onPatched(next);
      toast({ message: "Saved." });
    } catch (err) {
      toast({ message: err.message || "Could not save.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  const rows = [
    ["Status", rz.configured ? (rz.mode === "live" ? "Live — taking real payments" : "Test mode — no real money moves") : "Not configured: checkout offers Cash on Delivery only", "text"],
    ["API key", rz.keyId ?? "—", "secret"],
    ["Webhook URL", webhookUrl(rz.webhookPath), "code"],
    ["Account check", rz.accountLocked ? "On — webhooks for other Razorpay accounts are ignored" : "Off (set RAZORPAY_ACCOUNT_ID to turn it on)", "text"],
    ["Refund speed", rz.refundSpeed === "optimum" ? "Instant where possible (fee applies)" : "Normal (5–7 working days)", "text"],
  ];

  return (
    <Panel
      title="Razorpay set-up"
      actions={
        rz.configured ? (
          <StatusPill tone={rz.mode === "live" ? "green" : "amber"}>{rz.mode === "live" ? "Live" : "Test mode"}</StatusPill>
        ) : (
          <StatusPill tone="red">Off</StatusPill>
        )
      }
    >
      <div className="grid gap-5 p-5 text-sm sm:p-6 lg:grid-cols-[1.2fr_1fr]">
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-[minmax(120px,auto)_1fr] gap-x-4 gap-y-2">
            {rows.map(([k, v, kind]) => (
              <div key={k} className="contents">
                <dt className="text-ink-500">{k}</dt>
                <dd>
                  {kind === "secret" ? (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-sand-400 bg-panel-sunken px-2 py-1 font-mono text-xs text-cocoa-900" title="Masked — manage the real key in your Razorpay dashboard">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                      {v}
                    </span>
                  ) : kind === "code" ? (
                    <span className="break-all font-mono text-xs leading-5">{v}</span>
                  ) : (
                    v
                  )}
                </dd>
              </div>
            ))}
          </dl>

          <div className="flex flex-col gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-500">Toggles</p>
            <ToggleRow
              label="Auto-refund cancelled prepaid orders"
              hint={rz.autoRefundOnCancel ? "When an admin cancels a paid order, Razorpay refunds the customer automatically." : "A cancelled paid order waits for an admin to click Refund manually."}
              checked={rz.autoRefundOnCancel}
              onChange={(v) => patch({ autoRefundOnCancel: v })}
              busy={busy}
            />
            <ToggleRow
              label="Accept Cash on Delivery"
              hint={codEnabled ? "Checkout shows COD alongside prepaid, where the PIN code and courier allow it." : "COD is hidden at checkout — customers must pay online."}
              checked={codEnabled}
              onChange={(v) => patch({ codEnabled: v })}
              busy={busy}
              danger={codEnabled === false}
            />
          </div>
        </div>
        <div>
          <p className="mb-2 text-ink-700">Enable these events on the webhook (Razorpay dashboard → Account & Settings → Webhooks):</p>
          <ul aria-label="Webhook events to enable" className="flex flex-wrap gap-1.5">
            {rz.events.map((e) => (
              <li key={e} className="rounded-full bg-panel-muted px-2.5 py-1 font-mono text-[11px] text-cocoa-900">
                {e}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Panel>
  );
}

function EventDialog({ id, onClose, onReplayed }) {
  const { toast } = useToast();
  const [event, setEvent] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return undefined;
    let cancelled = false;
    api(`/api/admin/payments/webhooks/${id}`)
      .then((d) => !cancelled && setEvent(d.event))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [id]);

  async function replay() {
    setBusy(true);
    setError("");
    try {
      const { event: updated } = await api(`/api/admin/payments/webhooks/${id}/replay`, { method: "POST" });
      setEvent(updated);
      onReplayed();
      toast({ message: updated.status === "processed" ? "Event applied." : "Still failing — see the error." });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const replayable = event && (event.status === "failed" || event.status === "processing");
  return (
    <Dialog open={Boolean(id)} onClose={onClose} title="Webhook event" className="admin-scope max-w-2xl">
      <div className="flex flex-col gap-4 p-5 text-sm">
        {!event && !error && <Skeleton className="h-48" />}
        {event && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-sm text-cocoa-900">{event.type}</p>
              <StatusPill tone={WEBHOOK_STATUS_TONES[event.status]}>{WEBHOOK_STATUS_LABELS[event.status]}</StatusPill>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-ink-500">Provider</dt>
              <dd>{PROVIDER_LABELS[event.provider]}</dd>
              <dt className="text-ink-500">Event id</dt>
              <dd className="break-all font-mono text-xs">{event.eventId}</dd>
              <dt className="text-ink-500">Received</dt>
              <dd>{formatDateTime(event.receivedAt)}</dd>
              {event.processedAt && (
                <>
                  <dt className="text-ink-500">Applied</dt>
                  <dd>{formatDateTime(event.processedAt)}</dd>
                </>
              )}
              <dt className="text-ink-500">Attempts</dt>
              <dd>{event.attempts}</dd>
              {event.nextAttemptAt && (
                <>
                  <dt className="text-ink-500">Next retry</dt>
                  <dd>{formatDateTime(event.nextAttemptAt)}</dd>
                </>
              )}
              {event.orderNumber && (
                <>
                  <dt className="text-ink-500">Order</dt>
                  <dd>
                    <Link to={`/admin/orders?q=${encodeURIComponent(event.orderNumber)}`} className="font-semibold text-gold-700">
                      {event.orderNumber}
                    </Link>
                  </dd>
                </>
              )}
              {event.note && (
                <>
                  <dt className="text-ink-500">Note</dt>
                  <dd>{event.note}</dd>
                </>
              )}
            </dl>
            {event.lastError && (
              <p role="alert" className="rounded-md border border-danger-600/30 bg-danger-50 px-3 py-2 text-danger-600">
                {event.lastError}
              </p>
            )}
            <div>
              <p className="mb-1 text-xs font-medium text-ink-700">Stored payload (customer contact and card details are never kept)</p>
              <pre className="max-h-72 overflow-auto rounded-md bg-panel-sunken p-3 font-mono text-[11px] leading-relaxed text-cocoa-900">{JSON.stringify(event.payload, null, 2)}</pre>
            </div>
          </>
        )}
        <ErrorNote>{error}</ErrorNote>
        {replayable && (
          <Button variant="brown" size="sm" disabled={busy} onClick={replay} className="gap-1.5 self-start">
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" /> Replay now
          </Button>
        )}
      </div>
    </Dialog>
  );
}

const STATUS_OPTIONS = [["", "All statuses"], ...Object.entries(WEBHOOK_STATUS_LABELS)];
const PROVIDER_OPTIONS = [["", "All providers"], ...Object.entries(PROVIDER_LABELS)];

export default function Payments() {
  const { get, setParam } = useUrlParams();
  const provider = get("provider");
  const status = get("status");
  const type = get("type");
  const q = get("q");
  const page = Number(get("page", "1")) || 1;
  const [health, setHealth] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    api("/api/admin/payments/status")
      .then(setHealth)
      .catch((err) => setError(err.message));
  }, [version]);

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ page: String(page), ...(provider ? { provider } : {}), ...(status ? { status } : {}), ...(type ? { type } : {}), ...(q ? { q } : {}) });
    api(`/api/admin/payments/webhooks?${qs}`)
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [provider, status, type, q, page, version]);

  const w = health?.webhooks;
  const last = w?.lastReceivedAt?.razorpay;
  return (
    <AdminPage
      title="Payments & webhooks"
      subtitle="Razorpay set-up, and every webhook Razorpay and Shiprocket sent — with retries and replays."
      actions={
        <Button size="sm" variant="outline" onClick={bump} className="gap-1.5 bg-white">
          <RotateCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh
        </Button>
      }
    >
      {error && <ErrorNote>{error}</ErrorNote>}
      {!health ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Applied (24 h)" value={w.last24h.processed ?? 0} icon={<CheckCircle2 />} hint={`Last Razorpay webhook ${timeAgo(last)}`} />
            <StatTile label="Failed — retrying" value={w.failing} tone="alert" icon={<AlertTriangle />} hint={`Retried with backoff, up to ${w.maxAttempts} tries`} />
            <StatTile label="Stuck" value={w.stuck} tone="alert" icon={<Webhook />} hint="Processing for over 5 min — the retry job picks these up" />
            <StatTile label="Ignored (24 h)" value={w.last24h.ignored ?? 0} icon={<CreditCard />} hint="Events with no handler or for another account" />
          </div>
          {health.razorpay.configured && !last && (
            <p role="status" className="rounded-md border border-warn-800/20 bg-warn-50 px-4 py-3 text-sm text-warn-800">
              No Razorpay webhook has arrived yet. Add the webhook URL below in the Razorpay dashboard — payments still go through, but refunds, disputes and missed checkouts rely on it.
            </p>
          )}
          <SetupPanel status={health} onPatched={setHealth} />
        </>
      )}

      <Panel title="Webhook log">
        <div className="flex flex-wrap items-end gap-3 border-b border-sand-400 px-5 py-4 sm:px-6">
          <SearchInput id="webhook-q" label="Search webhooks" value={q} onCommit={(v) => setParam("q", v)} placeholder="Order number, pay_…, order_…, rfnd_…, AWB" />
          <FilterSelect label="Provider" value={provider} onChange={(v) => setParam("provider", v)} options={PROVIDER_OPTIONS} />
          <FilterSelect label="Status" value={status} onChange={(v) => setParam("status", v)} options={STATUS_OPTIONS} />
          <FilterSelect label="Event" value={type} onChange={(v) => setParam("type", v)} options={[["", "All events"], ...(data?.types ?? []).map((t) => [t, t])]} />
        </div>
        {!data ? (
          <Skeleton className="m-5 h-48" />
        ) : data.events.length === 0 ? (
          <p className="px-6 py-10 text-center text-ink-500">No webhook events match.</p>
        ) : (
          <DataTable caption="Webhook events" head={["Event", "Provider", "Order", "Received", { label: "Tries", className: "text-right" }, "Status"]}>
            {data.events.map((e) => (
              <tr key={e.id}>
                <td>
                  <button type="button" onClick={() => setOpen(e.id)} className="text-left font-mono text-xs font-semibold text-gold-700 hover:underline">
                    {e.type ?? "—"}
                  </button>
                  {e.lastError && <span className="block max-w-[320px] truncate text-xs text-danger-600">{e.lastError}</span>}
                </td>
                <td>{PROVIDER_LABELS[e.provider]}</td>
                <td>{e.orderNumber ?? <span className="text-ink-500">—</span>}</td>
                <td className="whitespace-nowrap">{formatDateTime(e.receivedAt)}</td>
                <td className="text-right tabular-nums">{e.attempts}</td>
                <td>
                  <StatusPill tone={WEBHOOK_STATUS_TONES[e.status]}>{WEBHOOK_STATUS_LABELS[e.status]}</StatusPill>
                </td>
              </tr>
            ))}
          </DataTable>
        )}
        {data && (
          <div className="px-5 py-4">
            <Pager page={data.page} pages={data.pages} onPage={(p) => setParam("page", String(p))} />
          </div>
        )}
      </Panel>
      {/* Keyed so each event opens with fresh state. */}
      {open && <EventDialog key={open} id={open} onClose={() => setOpen(null)} onReplayed={bump} />}
    </AdminPage>
  );
}
