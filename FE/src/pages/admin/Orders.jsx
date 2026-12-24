import { Fragment, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { CheckCircle2, ClipboardCheck, Clock, Copy, CreditCard, Download, ExternalLink, History as HistoryIcon, Loader2, Mail, MapPin, Package, PackageCheck, Phone, Search, Truck, User2 } from "lucide-react";
import { AdminPage, Panel } from "../../components/admin/AdminPage";
import { DataTable, ErrorNote, Pager } from "../../components/admin/controls";
import { Dialog } from "../../components/ui/Dialog";
import { Field, Skeleton, StatusPill } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { useAuth } from "../../auth/context";
import { useToast } from "../../toast/context";
import { api, downloadFile } from "../../lib/api";
import { downloadCsv, downloadExcel, today } from "../../lib/exporters";
import { STATUS_LABELS, STATUS_TONES, TIMELINE, formatDate, formatDateTime, reachedStep } from "../../lib/orders";

// Customers see both as "Confirmed"; staff filtering needs to tell them apart.
const FILTER_LABELS = { paid: "Confirmed" };
import { cn, formatPaise } from "../../lib/cn";
import { ShiprocketPanel } from "../../components/admin/ShiprocketPanel";
import { PaymentPanel } from "../../components/admin/PaymentPanel";

// Mirrors BE/Services/orderState.js (the server is the authority and rejects anything else).
const NEXT = {
  paid: ["processing", "packed"],
  processing: ["packed"],
  // Local riders (instant delivery) can go straight out for delivery; shown only for those orders.
  packed: ["shipped", "out_for_delivery", "rto"],
  shipped: ["out_for_delivery", "delivered", "rto"],
  out_for_delivery: ["delivered", "rto"],
};
const CANCELLABLE = ["payment_pending", "paid", "processing", "packed"];
const ACTION_LABELS = { processing: "Start processing", packed: "Mark as packed", shipped: "Mark as shipped", out_for_delivery: "Out for delivery", delivered: "Mark as delivered", rto: "Returned to origin (RTO)" };
const STATUS_ORDER = ["paid", "processing", "packed", "shipped", "out_for_delivery", "delivered", "payment_pending", "cancelled", "rto", "refunded"];
// Older or retired payment methods (e.g. cod) still render as a readable label.
const PAYMENT = new Proxy(
  { razorpay: "Prepaid" },
  { get: (t, k) => t[k] ?? (typeof k === "string" ? k.replace(/_/g, " ").toUpperCase() : "—") }
);

const mapsUrl = (a) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([a.line1, a.line2, a.landmark, a.city, a.state, a.pincode].filter(Boolean).join(", "))}`;

function ShipForm({ onSubmit, busy }) {
  const [v, setV] = useState({ courier: "", awb: "", trackingUrl: "" });
  const bind = (k) => ({ value: v[k], onChange: (e) => setV((s) => ({ ...s, [k]: e.target.value })) });
  return (
    <form
      className="grid gap-3 rounded-md border border-sand-400 bg-cream-50 p-3 sm:grid-cols-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(Object.fromEntries(Object.entries(v).filter(([, val]) => val.trim())));
      }}
    >
      <Field label="Courier" {...bind("courier")} />
      <Field label="AWB number" {...bind("awb")} />
      <Field label="Tracking link (https)" type="url" {...bind("trackingUrl")} />
      <Button type="submit" size="sm" variant="brown" disabled={busy} className="sm:col-span-3">
        Confirm shipped
      </Button>
    </form>
  );
}

// Local / instant delivery: who is taking it (the customer sees the name and number).
function RiderForm({ onSubmit, busy, label }) {
  const [v, setV] = useState({ riderName: "", riderPhone: "", courier: "", trackingUrl: "" });
  const bind = (k) => ({ value: v[k], onChange: (e) => setV((s) => ({ ...s, [k]: e.target.value })) });
  return (
    <form
      className="grid gap-3 rounded-md border border-sand-400 bg-cream-50 p-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(Object.fromEntries(Object.entries(v).filter(([, val]) => val.trim())));
      }}
    >
      <Field label="Rider name" {...bind("riderName")} maxLength={60} />
      <Field label="Rider mobile" inputMode="numeric" pattern="[6-9][0-9]{9}" title="10-digit mobile number" {...bind("riderPhone")} />
      <Field label="Partner (optional)" placeholder="e.g. Porter, Borzo" {...bind("courier")} maxLength={60} />
      <Field label="Live tracking link (optional)" type="url" {...bind("trackingUrl")} />
      <Button type="submit" size="sm" variant="brown" disabled={busy} className="sm:col-span-2">
        {label}
      </Button>
    </form>
  );
}

const timeOf = (at) => (at ? new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "");

function InstantBadge({ order }) {
  if (order.delivery?.method !== "instant") return null;
  const open = ["paid", "processing", "packed"].includes(order.status);
  const late = open && order.delivery.promisedBy && new Date(order.delivery.promisedBy) < new Date();
  return (
    <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", late ? "bg-danger-50 text-danger-600" : "bg-gold-50 text-gold-700")}>
      Instant{open && order.delivery.promisedBy ? ` · by ${timeOf(order.delivery.promisedBy)}` : ""}
    </span>
  );
}

// OTP-gated hard delete. The backend only allows it for a cancelled order that never took money,
// never got a GST invoice and never reached a courier (Order.deleteBlocker); the server rechecks.
function DeleteOrderForm({ order, onDone, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState("");

  async function requestCode(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      setChallenge(await api(`/api/admin/orders/${order.id}/delete/challenge`, { method: "POST" }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/api/admin/orders/${order.id}`, { method: "DELETE", body: { challengeId: challenge.challengeId, code } });
      onDone(`Order ${order.orderNumber} deleted.`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <form onSubmit={confirmDelete} className="flex flex-col gap-3 rounded-md border border-danger-600/30 bg-danger-50/40 p-3" aria-label="Confirm delete">
        <p className="text-sm text-cocoa-900">
          A 6-digit code was emailed to <span className="font-mono font-semibold">{challenge.email}</span>. Enter it below to permanently delete order{" "}
          <span className="font-mono">{order.orderNumber}</span>.
        </p>
        <Field label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} autoFocus />
        {error && <p role="alert" className="text-sm text-danger-600">{error}</p>}
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="danger" disabled={busy || code.length !== 6}>
            Confirm & delete
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => { setChallenge(null); setCode(""); setError(""); }}>Back</Button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={requestCode} className="flex flex-col gap-3 rounded-md border border-sand-400 bg-cream-50 p-3" aria-label="Delete order">
      <p className="text-sm text-cocoa-900">
        Permanently delete <span className="font-mono">{order.orderNumber}</span>? The audit log is kept, everything else about the order is removed. For your protection, we’ll email you a 6-digit code to confirm.
      </p>
      {error && <p role="alert" className="text-sm text-danger-600">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="danger" disabled={busy}>
          Email a code to continue
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>Back</Button>
      </div>
    </form>
  );
}

function RefundForm({ order, onDone }) {
  const [amount, setAmount] = useState(String(order.amounts.total / 100));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState("");

  async function requestCode(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const paise = Math.round(Number(amount) * 100);
      const res = await api(`/api/admin/orders/${order.id}/refund/challenge`, { method: "POST", body: { amount: paise } });
      setChallenge({ ...res, amount: paise });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmRefund(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { order: updated } = await api(`/api/admin/orders/${order.id}/refund`, {
        method: "POST",
        body: {
          amount: challenge.amount,
          ...(note ? { note } : {}),
          challengeId: challenge.challengeId,
          code,
        },
      });
      onDone(updated, "Refund started with Razorpay.");
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <form onSubmit={confirmRefund} className="flex flex-col gap-3 rounded-md border border-danger-600/30 bg-danger-50/40 p-3" aria-label="Confirm refund">
        <div className="flex items-start gap-2 text-sm text-cocoa-900">
          <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-danger-600 text-white" aria-hidden="true">✓</span>
          <p>
            A 6-digit code was emailed to <span className="font-mono font-semibold">{challenge.email}</span>. Enter it below to refund{" "}
            <span className="font-semibold">₹{(challenge.amount / 100).toFixed(2)}</span> on order{" "}
            <span className="font-mono">{order.orderNumber}</span>.
          </p>
        </div>
        <Field
          label="Code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          pattern="\d{6}"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          autoFocus
        />
        {error && (
          <p role="alert" className="text-sm text-danger-600">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="danger" disabled={busy || code.length !== 6}>
            Confirm & refund via Razorpay
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setChallenge(null);
              setCode("");
              setError("");
            }}
          >
            Back
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={requestCode} className="flex flex-col gap-3 rounded-md border border-sand-400 bg-cream-50 p-3" aria-label="Refund">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount (₹)" type="number" min="1" step="0.01" max={order.amounts.total / 100} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <Field label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      {error && (
        <p role="alert" className="text-sm text-danger-600">
          {error}
        </p>
      )}
      <p className="text-xs text-ink-500">For your protection, we'll email you a 6-digit code to confirm this refund.</p>
      <Button type="submit" size="sm" variant="danger" disabled={busy}>
        Email a code to continue
      </Button>
    </form>
  );
}

// --- Order drawer building blocks --------------------------------------------

function relTime(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 0) return "just now";
  const min = Math.round(ms / 60000);
  if (min < 60) return `${Math.max(1, min)} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr} h ago`;
  return `${Math.round(hr / 24)} d ago`;
}

const STEP_ICONS = {
  confirmed: ClipboardCheck,
  processing: Loader2,
  packed: Package,
  shipped: Truck,
  out_for_delivery: MapPin,
  delivered: PackageCheck,
};

function shortStepTime(iso) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  }
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function OrderStepper({ order }) {
  const terminal = ["cancelled", "rto", "refunded"].includes(order.status);
  const reached = reachedStep(order);
  const terminalLabel = terminal ? STATUS_LABELS[order.status] : null;
  const total = TIMELINE.length;
  const progress = Math.max(0, Math.min(1, terminal ? (reached + 1) / total : reached / (total - 1)));

  const stepTime = new Map();
  (order.history ?? []).forEach((h) => {
    TIMELINE.forEach((step) => {
      if (step.statuses.includes(h.status) && !stepTime.has(step.key)) {
        stepTime.set(step.key, h.at);
      }
    });
  });

  return (
    <div className="relative overflow-hidden rounded-2xl border border-sand-400/80 bg-gradient-to-br from-white via-cream-50/40 to-cream-100/50 px-5 py-6 shadow-[0_1px_2px_rgba(60,40,10,0.04),0_8px_24px_-16px_rgba(60,40,10,0.15)] sm:px-7">
      <div className="mb-5 flex items-center justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-500">Fulfilment</p>
          <p className="font-serif text-base text-cocoa-900">
            {terminal ? terminalLabel : STATUS_LABELS[order.status]}
          </p>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-medium text-ink-500">
          <div className="hidden h-1.5 w-24 overflow-hidden rounded-full bg-sand-400/60 sm:block">
            <div
              className={cn("h-full rounded-full transition-all", terminal ? "bg-danger-600/70" : "bg-gradient-to-r from-gold-500 to-gold-700")}
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
          <span className="tabular-nums">{Math.round(progress * 100)}%</span>
        </div>
      </div>

      <div role="list" aria-label="Order progress" className="relative flex items-start gap-1 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {TIMELINE.map((step, i) => {
          const done = terminal ? i <= reached : i < reached;
          const current = !terminal && i === reached;
          const connectorFilled = terminal ? i <= reached - 1 : i < reached;
          const Icon = STEP_ICONS[step.key] ?? CheckCircle2;
          const t = stepTime.get(step.key);
          return (
            <Fragment key={step.key}>
              <div
                role="listitem"
                aria-current={current ? "step" : undefined}
                className="relative flex w-16 shrink-0 flex-col items-center gap-2 sm:w-24"
              >
                <div className="relative flex h-11 w-11 items-center justify-center">
                  {current && (
                    <span aria-hidden="true" className="absolute inset-0 animate-ping rounded-full bg-gold-500 opacity-25" />
                  )}
                  <span
                    className={cn(
                      "relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-all",
                      done && !current && "bg-gradient-to-br from-gold-500 to-gold-700 text-white shadow-md shadow-gold-600/30",
                      current && "bg-white text-gold-700 shadow-lg ring-2 ring-gold-600 ring-offset-2 ring-offset-cream-50",
                      !done && !current && "border border-dashed border-sand-400 bg-white/80 text-ink-500",
                      terminal && !done && "border-sand-400/60"
                    )}
                    aria-hidden="true"
                  >
                    {done && !current ? (
                      <CheckCircle2 className="h-5 w-5" strokeWidth={2.4} />
                    ) : (
                      <Icon
                        className={cn("h-[18px] w-[18px]", current && step.key === "processing" && "animate-spin")}
                        strokeWidth={2}
                      />
                    )}
                  </span>
                </div>
                <span
                  className={cn(
                    "text-center text-[11px] leading-tight",
                    current && "font-semibold text-gold-700",
                    done && !current && "font-medium text-cocoa-900",
                    !done && !current && "text-ink-500"
                  )}
                >
                  {step.label}
                </span>
                <span
                  className={cn(
                    "text-center text-[9px] uppercase tracking-wide",
                    current ? "text-gold-700" : "text-ink-500"
                  )}
                >
                  {current ? "Now" : t && done ? shortStepTime(t) : "—"}
                </span>
              </div>
              {i < TIMELINE.length - 1 && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-[22px] h-[3px] min-w-[16px] flex-1 rounded-full transition-colors",
                    connectorFilled ? "bg-gradient-to-r from-gold-500 to-gold-700" : "bg-sand-400/60"
                  )}
                />
              )}
            </Fragment>
          );
        })}
      </div>

      {terminalLabel && (
        <p className="mt-5 flex items-center gap-2 rounded-lg border border-danger-600/20 bg-danger-50 px-3 py-2 text-xs text-danger-600">
          <span aria-hidden="true" className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-danger-600" />
          {terminalLabel} — stopped after <span className="font-semibold">{reached >= 0 ? TIMELINE[reached].label : "placement"}</span>.
        </p>
      )}
    </div>
  );
}

function InfoTile({ icon, label, value }) {
  return (
    <div className="flex items-center gap-2.5 rounded-md border border-sand-400 bg-white px-3 py-2.5">
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-cream-100 text-gold-700" aria-hidden="true">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-[10px] uppercase tracking-wide text-ink-500">{label}</span>
        <span className="block truncate text-sm font-semibold text-cocoa-900">{value}</span>
      </span>
    </div>
  );
}

function SectionCard({ title, icon, action, children, className }) {
  return (
    <section className={cn("flex flex-col gap-3 rounded-md border border-sand-400 bg-white p-4", className)}>
      <header className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-serif text-base text-cocoa-900">
          {icon && (
            <span className="text-gold-700" aria-hidden="true">
              {icon}
            </span>
          )}
          {title}
        </h3>
        {action}
      </header>
      {children}
    </section>
  );
}

function CopyChip({ icon, label, href, copy }) {
  const value = copy ?? label;
  const onCopy = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (navigator.clipboard) navigator.clipboard.writeText(value).catch(() => {});
  };
  return (
    <a
      href={href}
      target={href?.startsWith("http") ? "_blank" : undefined}
      rel="noopener noreferrer"
      className="group inline-flex max-w-full items-center gap-2 rounded-full border border-sand-400 bg-cream-50 px-3 py-1.5 text-xs text-cocoa-900 hover:border-gold-700 hover:text-gold-700"
    >
      <span className="text-gold-700" aria-hidden="true">
        {icon}
      </span>
      <span className="truncate">{label}</span>
      <button
        type="button"
        onClick={onCopy}
        aria-label={`Copy ${label}`}
        className="ml-0.5 rounded-sm p-0.5 opacity-60 hover:opacity-100 focus:opacity-100 focus:outline-none"
      >
        <Copy className="h-3 w-3" />
      </button>
    </a>
  );
}

const MAIL_STATUS = { sent: "green", captured: "blue", queued: "amber", failed: "red" };
const MAIL_STATUS_LABEL = { sent: "Sent", captured: "Logged (no SMTP)", queued: "Queued", failed: "Failed" };
const MAIL_PURPOSE_LABEL = {
  "order-confirmed": "Order confirmed",
  "order-shipped": "Shipped",
  "order-delivered": "Delivered + invoice",
  "order-cancelled": "Cancelled",
  "order-refunded": "Refund notified",
};

function MailLogCard({ orderId }) {
  const [mails, setMails] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    api(`/api/admin/orders/${orderId}/mail`)
      .then((d) => !cancelled && setMails(d.mails))
      .catch((err) => !cancelled && setError(err.message));
    return () => { cancelled = true; };
  }, [orderId]);
  return (
    <SectionCard title="Emails sent to the customer" icon={<Mail className="h-4 w-4" />}>
      {error && <p role="alert" className="text-sm text-danger-600">{error}</p>}
      {!mails ? (
        <Skeleton className="h-16" />
      ) : mails.length === 0 ? (
        <p className="text-sm text-ink-500">No emails have been sent for this order yet.</p>
      ) : (
        <ul className="divide-y divide-sand-400 overflow-hidden rounded-md border border-sand-400">
          {mails.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 bg-cream-50/40 px-3 py-2.5 text-sm">
              <StatusPill tone={MAIL_STATUS[m.status] ?? "grey"}>{MAIL_STATUS_LABEL[m.status] ?? m.status}</StatusPill>
              <span className="flex-1 font-medium text-cocoa-900">{MAIL_PURPOSE_LABEL[m.purpose] ?? m.subject}</span>
              <span className="font-mono text-xs text-ink-500">{m.to}</span>
              <span className="text-xs text-ink-500">{formatDateTime(m.sentAt || m.createdAt)}</span>
              {m.error && <span className="basis-full text-xs text-danger-600">Error: {m.error}</span>}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function OrderPanel({ orderId, onChanged, onClose }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const isAdmin = user.role === "admin";
  const [order, setOrder] = useState(null);
  const [shiprocket, setShiprocket] = useState(false);
  const [partnerChoice, setPartnerChoice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState(null); // "ship" | "cancel" | "refund"
  const [cancelNote, setCancelNote] = useState("");
  const [boxId, setBoxId] = useState("");

  useEffect(() => {
    let cancelled = false;
    api(`/api/admin/orders/${orderId}`)
      .then((d) => {
        if (cancelled) return;
        setOrder(d.order);
        setShiprocket(d.shiprocket);
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  const applied = (updated, message) => {
    setOrder(updated);
    setMode(null);
    onChanged();
    if (message) toast({ message });
  };

  async function move(status, extra = {}) {
    setBusy(true);
    setError("");
    try {
      const { order: updated } = await api(`/api/admin/orders/${orderId}/status`, { method: "POST", body: { status, ...extra } });
      applied(updated, `Order marked ${STATUS_LABELS[updated.status].toLowerCase()}.`);
      if (status === "packed" && updated.shipment?.error) setError(`Courier booking failed: ${updated.shipment.error}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function retryBooking() {
    setBusy(true);
    setError("");
    try {
      const { order: updated } = await api(`/api/admin/orders/${orderId}/shipment`, { method: "POST", body: !order.shipment?.shipmentId && boxId ? { boxId } : {} });
      applied(updated, updated.shipment?.awb ? "Courier booked." : null);
      if (updated.shipment?.error) setError(`Courier booking failed: ${updated.shipment.error}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (error && !order) return <p className="p-6 text-danger-600">{error}</p>;
  if (!order) return <Skeleton className="m-6 h-96" />;

  const a = order.amounts;
  const s = order.shipment ?? {};
  const instant = order.delivery?.method === "instant";
  const onLocal = s.partner === "local";
  const otherBooking = !onLocal && !s.cancelledAt && Boolean(s.shipmentId || s.awb);
  const next = (NEXT[order.status] ?? []).filter((to) => !(order.status === "packed" && to === "out_for_delivery" && !onLocal));
  const choosePartner = instant && !otherBooking && next.includes("packed");
  const fallback = shiprocket ? "shiprocket" : "manual";
  // Instant orders go with a local rider unless staff pick the courier.
  const suggested = instant ? "local" : fallback;
  const partner = onLocal ? "local" : choosePartner ? partnerChoice || suggested : fallback;
  const books = partner !== "manual" && partner !== "local";
  const packBody = { ...(books && boxId ? { boxId } : {}), ...(choosePartner ? { partner } : {}) };
  const refundable = isAdmin && ["cancelled", "delivered", "rto"].includes(order.status) && !["pending", "processed"].includes(order.refund?.status) && Boolean(order.payment?.capturedAt);

  const itemCount = order.items.reduce((n, i) => n + i.qty, 0);
  const deliveryValue = s.courier || (instant ? "Instant" : order.delivery?.method === "express" ? "Express" : "Standard");

  return (
    <div className="flex flex-col gap-5 bg-cream-50 pb-6 text-sm">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-sand-400 bg-white/95 px-5 py-4 backdrop-blur">
        <div className="flex-1">
          <p className="text-[11px] uppercase tracking-wide text-ink-500">Placed</p>
          <p className="text-sm font-medium text-cocoa-900">{formatDateTime(order.createdAt)}</p>
          {order.invoiceNumber && <p className="font-mono text-[11px] text-ink-500">Invoice {order.invoiceNumber}</p>}
        </div>
        <div className="text-right">
          <p className="text-[11px] uppercase tracking-wide text-ink-500">Total</p>
          <p className="font-serif text-xl text-cocoa-900 tabular-nums">{formatPaise(a.total)}</p>
        </div>
        <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
          <InstantBadge order={order} />
          <StatusPill tone={STATUS_TONES[order.status]}>{STATUS_LABELS[order.status]}</StatusPill>
        </div>
      </div>

      <div className="px-5">
        <OrderStepper order={order} />
      </div>

      <div className="grid grid-cols-2 gap-3 px-5 sm:grid-cols-4">
        <InfoTile icon={<CreditCard className="h-4 w-4" />} label="Payment" value={PAYMENT[order.paymentMethod]} />
        <InfoTile icon={<Package className="h-4 w-4" />} label="Items" value={`${itemCount} unit${itemCount === 1 ? "" : "s"}`} />
        <InfoTile icon={<Clock className="h-4 w-4" />} label="Age" value={relTime(order.createdAt)} />
        <InfoTile icon={<Truck className="h-4 w-4" />} label="Delivery" value={deliveryValue} />
      </div>

      {instant && ["paid", "processing", "packed"].includes(order.status) && (
        <p role="status" className="mx-5 rounded-md border border-gold-300 bg-gold-50 px-3 py-2">
          Instant delivery{order.delivery.promisedBy ? ` — promised by ${timeOf(order.delivery.promisedBy)} today` : ""}. Pack it and hand it to a local rider (or pick another courier below).
        </p>
      )}
      {s.rider?.name && (
        <p className="mx-5 text-ink-700">
          Rider: <span className="font-medium text-cocoa-900">{s.rider.name}</span>
          {s.rider.phone ? ` · +91 ${s.rider.phone}` : ""}
          {s.courier ? ` · ${s.courier}` : ""}
        </p>
      )}

      {error && (
        <p role="alert" className="mx-5 rounded-md border border-danger-600/30 bg-danger-50 px-3 py-2 text-danger-600">
          {error}
        </p>
      )}
      {order.refund?.status && order.refund.status !== "none" && (
        <p className="mx-5 rounded-md bg-gold-50 px-3 py-2">
          Refund {order.refund.status}
          {order.refund.amount ? ` · ${formatPaise(order.refund.amount)}` : ""}
        </p>
      )}

      <section aria-label="Next steps" className="flex flex-col gap-2 px-5">
        <div className="flex flex-wrap gap-2">
          {next.map((to) =>
            to === "shipped" ? (
              <Button key={to} size="sm" variant={mode === "ship" ? "outline" : "brown"} disabled={busy} onClick={() => (s.awb ? move("shipped") : setMode(mode === "ship" ? null : "ship"))}>
                {ACTION_LABELS[to]}
              </Button>
            ) : to === "out_for_delivery" && onLocal && !s.rider?.name ? (
              <Button key={to} size="sm" variant={mode === "rider" ? "outline" : "brown"} disabled={busy} onClick={() => setMode(mode === "rider" ? null : "rider")}>
                Hand to rider
              </Button>
            ) : (
              <Button key={to} size="sm" variant={to === "rto" ? "outline" : "brown"} disabled={busy} onClick={() => move(to, to === "packed" ? packBody : {})}>
                {to === "packed" && books ? "Pack & book courier" : ACTION_LABELS[to]}
              </Button>
            )
          )}
          {order.invoiceNumber && (
            <Button size="sm" variant="outline" onClick={() => downloadFile(`/api/admin/orders/${order.id}/invoice`, `invoice-${order.orderNumber}.pdf`).catch((err) => setError(err.message))}>
              GST invoice
            </Button>
          )}
          {isAdmin && CANCELLABLE.includes(order.status) && (
            <Button size="sm" variant="danger" onClick={() => setMode(mode === "cancel" ? null : "cancel")}>
              Cancel order
            </Button>
          )}
          {refundable && (
            <Button size="sm" variant="danger" onClick={() => setMode(mode === "refund" ? null : "refund")}>
              Refund
            </Button>
          )}
          {isAdmin && order.canDelete && (
            <Button size="sm" variant="danger" onClick={() => setMode(mode === "delete" ? null : "delete")}>
              Delete order
            </Button>
          )}
        </div>
        {isAdmin && order.deleteBlocker && order.status === "cancelled" && (
          <p className="text-xs text-ink-500">Delete is not allowed: {order.deleteBlocker}</p>
        )}
        {choosePartner && (
          <label className="flex max-w-md flex-col gap-1.5 text-xs font-medium text-ink-700">
            Ship with
            <select value={partner} onChange={(e) => setPartnerChoice(e.target.value)} className="h-11 w-full rounded-md border border-sand-400 bg-white px-3 text-sm text-cocoa-900">
              <option value={fallback}>{shiprocket ? "Shiprocket" : "Another courier (enter the AWB later)"}</option>
              <option value="local">Local rider (instant delivery)</option>
            </select>
          </label>
        )}
        {mode === "ship" && (onLocal ? <RiderForm busy={busy} label="Confirm shipped" onSubmit={(shipment) => move("shipped", Object.keys(shipment).length ? { shipment } : {})} /> : <ShipForm busy={busy} onSubmit={(shipment) => move("shipped", Object.keys(shipment).length ? { shipment } : {})} />)}
        {mode === "rider" && <RiderForm busy={busy} label="Out for delivery" onSubmit={(shipment) => move("out_for_delivery", Object.keys(shipment).length ? { shipment } : {})} />}
        {mode === "cancel" && (
          <form
            className="flex flex-col gap-3 rounded-md border border-danger-600/30 bg-danger-50 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              move("cancelled", cancelNote ? { note: cancelNote } : {});
            }}
          >
            <Field label="Reason (shown to the customer)" value={cancelNote} onChange={(e) => setCancelNote(e.target.value)} maxLength={300} />
            {order.payment?.capturedAt && <p>{order.paymentMethod === "razorpay" ? "The payment will be refunded automatically through Razorpay." : "The payment will be marked for refund."}</p>}
            {s.shiprocketOrderId && !s.cancelledAt && <p>The Shiprocket shipment (AWB {s.awb ?? "—"}) will be cancelled too.</p>}
            <Button type="submit" size="sm" variant="danger" disabled={busy}>
              Confirm cancellation
            </Button>
          </form>
        )}
        {mode === "refund" && <RefundForm order={order} onDone={applied} />}
        {mode === "delete" && <DeleteOrderForm order={order} onCancel={() => setMode(null)} onDone={(msg) => { onChanged(); onClose?.(); toast({ message: msg }); }} />}
      </section>

      <div className="px-5">
        <PaymentPanel order={order} isAdmin={isAdmin} onOrder={(updated, message) => applied(updated, message)} />
      </div>

      <div className="px-5">
        <MailLogCard orderId={order.id} />
      </div>

      {(partner !== "local" || order.status === "delivered") && (
        <div className="px-5">
          <ShiprocketPanel order={order} shiprocket={shiprocket} isAdmin={isAdmin} boxId={boxId} setBoxId={setBoxId} onRetryBooking={retryBooking} onOrder={(updated, message) => applied(updated, message)} />
        </div>
      )}

      <div className="grid gap-4 px-5 lg:grid-cols-[1.4fr_1fr]">
        <SectionCard title="Items" icon={<Package className="h-4 w-4" />}>
          <ul className="divide-y divide-sand-400 overflow-hidden rounded-md border border-sand-400">
            {order.items.map((i) => (
              <li key={i.sku} className="flex items-center gap-3 bg-cream-50/40 px-3 py-2.5">
                {i.image?.url ? (
                  <img src={i.image.url} alt={i.image.alt || i.name} loading="lazy" className="h-14 w-14 shrink-0 rounded-md border border-sand-400 bg-cream-100 object-cover" />
                ) : (
                  <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border border-sand-400 bg-cream-100 text-[10px] text-ink-500" aria-hidden="true">
                    No image
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <a href={`/solutions/${i.slug}`} target="_blank" rel="noopener noreferrer" className="font-medium text-cocoa-900 hover:text-gold-700">
                    {i.name}
                  </a>
                  {i.variantLabel && <span className="text-ink-500"> · {i.variantLabel}</span>}
                  <span className="block font-mono text-xs text-ink-500">
                    {i.sku} · {formatPaise(i.price)} × {i.qty}
                  </span>
                </span>
                <span className="tabular-nums text-cocoa-900">{formatPaise(i.lineTotal)}</span>
              </li>
            ))}
          </ul>
          <dl className="ml-auto grid w-full max-w-[280px] grid-cols-2 gap-y-1 text-right">
            <dt className="text-ink-500">Subtotal</dt>
            <dd className="tabular-nums">{formatPaise(a.subtotal)}</dd>
            {a.discount > 0 && (
              <>
                <dt className="text-ink-500">Discount {order.coupon?.code}</dt>
                <dd className="tabular-nums text-gold-700">− {formatPaise(a.discount)}</dd>
              </>
            )}
            <dt className="text-ink-500">Shipping</dt>
            <dd className="tabular-nums">{a.shipping ? formatPaise(a.shipping) : "Free"}</dd>
            <dt className="mt-1 border-t border-sand-400 pt-1 font-semibold text-cocoa-900">Total</dt>
            <dd className="mt-1 border-t border-sand-400 pt-1 font-semibold tabular-nums text-cocoa-900">{formatPaise(a.total)}</dd>
          </dl>
        </SectionCard>

        <div className="flex flex-col gap-4">
          <SectionCard title="Ship to" icon={<MapPin className="h-4 w-4" />}>
            <div className="text-sm leading-relaxed">
              <p className="font-medium text-cocoa-900">{order.address.fullName}</p>
              <p className="text-ink-700">{[order.address.line1, order.address.line2, order.address.landmark].filter(Boolean).join(", ")}</p>
              <p className="text-ink-700">
                {order.address.city}, {order.address.state}{" "}
                <span className="font-mono text-cocoa-900">{order.address.pincode}</span>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <a href={mapsUrl(order.address)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-full border border-sand-400 bg-cream-50 px-3 py-1.5 text-xs font-semibold text-gold-700 hover:border-gold-700">
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" /> Open in Maps <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          </SectionCard>

          <SectionCard title="Contact" icon={<User2 className="h-4 w-4" />}>
            <p className="font-medium text-cocoa-900">{order.customerName}</p>
            <div className="flex flex-wrap gap-2">
              <CopyChip icon={<Mail className="h-3.5 w-3.5" />} label={order.email} href={`mailto:${order.email}`} />
              <CopyChip
                icon={<Phone className="h-3.5 w-3.5" />}
                label={`+91 ${order.address.phone}`}
                href={`tel:+91${order.address.phone}`}
                copy={`+91${order.address.phone}`}
              />
            </div>
          </SectionCard>
        </div>
      </div>

      <div className="px-5">
        <SectionCard title="History" icon={<HistoryIcon className="h-4 w-4" />}>
          <ol className="relative flex flex-col gap-3 border-l-2 border-sand-400 pl-5">
            {[...order.history].reverse().map((h, i) => (
              <li key={`${h.at}-${i}`} className="relative">
                <span className={cn("absolute -left-[26px] top-1 flex h-3 w-3 rounded-full border-2 bg-white", i === 0 ? "border-gold-600" : "border-sand-400")} aria-hidden="true" />
                <p className="font-medium text-cocoa-900">{STATUS_LABELS[h.status]}</p>
                <p className="text-xs text-ink-500">
                  {formatDateTime(h.at)} · {h.source}
                  {h.note ? ` · ${h.note}` : ""}
                </p>
              </li>
            ))}
          </ol>
        </SectionCard>
      </div>
    </div>
  );
}

const rupees = (p) => p / 100;
const EXPORT_COLUMNS = [
  { header: "Order", value: (r) => r.orderNumber, width: 18 },
  { header: "Invoice", value: (r) => r.invoiceNumber, width: 18 },
  { header: "Placed (IST)", value: (r) => new Date(r.placedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }), width: 22 },
  { header: "Status", value: (r) => STATUS_LABELS[r.status] ?? r.status, width: 16 },
  { header: "Payment", value: (r) => PAYMENT[r.paymentMethod], width: 9 },
  { header: "Customer", value: (r) => r.customer, width: 22 },
  { header: "Email", value: (r) => r.email, width: 28 },
  { header: "Phone", value: (r) => r.phone, width: 12 },
  { header: "City", value: (r) => r.city, width: 14 },
  { header: "State", value: (r) => r.state, width: 14 },
  { header: "PIN", value: (r) => r.pincode, width: 8 },
  { header: "Items", value: (r) => r.items, width: 36 },
  { header: "Units", value: (r) => r.units, type: Number, width: 7 },
  { header: "Subtotal (₹)", value: (r) => rupees(r.subtotal), type: Number, format: "#,##0.00", width: 12 },
  { header: "Discount (₹)", value: (r) => rupees(r.discount), type: Number, format: "#,##0.00", width: 12 },
  { header: "Coupon", value: (r) => r.coupon, width: 12 },
  { header: "Shipping (₹)", value: (r) => rupees(r.shipping), type: Number, format: "#,##0.00", width: 12 },
  { header: "Total (₹)", value: (r) => rupees(r.total), type: Number, format: "#,##0.00", width: 12 },
  { header: "Refunded (₹)", value: (r) => rupees(r.refunded), type: Number, format: "#,##0.00", width: 12 },
  { header: "Courier", value: (r) => r.courier, width: 14 },
  { header: "AWB", value: (r) => r.awb, width: 18 },
];

function ExportOrders({ status, payment }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState(() => ({ from: "", to: today() }));
  const [busy, setBusy] = useState(false);
  async function run(kind) {
    setBusy(true);
    try {
      const qs = new URLSearchParams({ ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}), ...(status ? { status } : {}), ...(payment ? { paymentMethod: payment } : {}) });
      const { rows, truncated, limit } = await api(`/api/admin/orders-export?${qs}`);
      const name = `manushyam-orders-${range.from || "all"}-to-${range.to || today()}`;
      if (kind === "csv") downloadCsv(`${name}.csv`, EXPORT_COLUMNS, rows);
      else await downloadExcel(`${name}.xlsx`, EXPORT_COLUMNS, rows);
      toast({ message: truncated ? `Exported the latest ${limit} orders — narrow the dates for the rest.` : `Exported ${rows.length} orders.` });
      setOpen(false);
    } catch (err) {
      toast({ message: err.message || "Export failed.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Download className="h-4 w-4" aria-hidden="true" /> Export
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Export orders" className="admin-scope max-w-md">
        <div className="flex flex-col gap-4 p-5 text-sm">
          <p className="text-ink-700">Uses the status and payment filters on the page. Dates are in India time; leave “From” empty for all past orders.</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="From" type="date" value={range.from} max={range.to || undefined} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
            <Field label="To" type="date" value={range.to} min={range.from || undefined} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="brown" disabled={busy} onClick={() => run("csv")}>
              Download CSV
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run("xlsx")}>
              Download Excel
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

export default function Orders() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const payment = params.get("payment") ?? "";
  const delivery = params.get("delivery") ?? "";
  const q = params.get("q") ?? "";
  const page = Number(params.get("page") ?? 1);
  const [search, setSearch] = useState(q);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  const setParam = useCallback(
    (key, value) =>
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          if (value) n.set(key, value);
          else n.delete(key);
          if (key !== "page") n.delete("page");
          return n;
        },
        { replace: true }
      ),
    [setParams]
  );

  // Debounced search box → ?q=
  useEffect(() => {
    if (search === q) return undefined;
    const t = setTimeout(() => setParam("q", search.trim()), 300);
    return () => clearTimeout(t);
  }, [search, q, setParam]);

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ page: String(page), ...(status ? { status } : {}), ...(payment ? { paymentMethod: payment } : {}), ...(delivery ? { deliveryMethod: delivery } : {}), ...(q ? { q } : {}) });
    api(`/api/admin/orders?${qs}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError("");
        // Deep link from a notification (?q=MM…): open the order straight away.
        if (q && d.orders.length === 1 && d.orders[0].orderNumber === q.toUpperCase()) setOpenId(d.orders[0].id);
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [status, payment, delivery, q, page, reloadKey]);

  const opened = data?.orders.find((o) => o.id === openId);
  return (
    <AdminPage title="Orders" subtitle={data ? `${data.total} matching` : undefined} actions={<ExportOrders status={status} payment={payment} />}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative w-full min-w-0 flex-none sm:w-auto sm:min-w-[260px] sm:flex-1">
          <label htmlFor="order-search" className="sr-only">
            Search orders
          </label>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" aria-hidden="true" />
          <input
            id="order-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Order number, name, email, phone or AWB"
            className="h-11 w-full rounded-md border border-sand-400 bg-white pl-10 pr-3 text-sm focus:outline-none"
          />
        </div>
        <label className="flex min-w-[140px] flex-1 flex-col gap-1.5 text-xs font-medium text-ink-700 sm:flex-none">
          Status
          <select value={status} onChange={(e) => setParam("status", e.target.value)} className="h-11 w-full rounded-md border border-sand-400 bg-white px-3 text-sm sm:min-w-[180px]">
            <option value="">All statuses</option>
            {STATUS_ORDER.map((st) => (
              <option key={st} value={st}>
                {FILTER_LABELS[st] ?? STATUS_LABELS[st]}
                {data?.counts?.[st] ? ` (${data.counts[st]})` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[140px] flex-1 flex-col gap-1.5 text-xs font-medium text-ink-700 sm:flex-none">
          Payment
          <select value={payment} onChange={(e) => setParam("payment", e.target.value)} className="h-11 w-full rounded-md border border-sand-400 bg-white px-3 text-sm sm:min-w-[160px]">
            <option value="">All</option>
            <option value="razorpay">Prepaid</option>
          </select>
        </label>
        <label className="flex min-w-[140px] flex-1 flex-col gap-1.5 text-xs font-medium text-ink-700 sm:flex-none">
          Delivery
          <select value={delivery} onChange={(e) => setParam("delivery", e.target.value)} className="h-11 w-full rounded-md border border-sand-400 bg-white px-3 text-sm sm:min-w-[150px]">
            <option value="">All</option>
            <option value="standard">Standard</option>
            <option value="express">Express</option>
            <option value="instant">Instant</option>
          </select>
        </label>
      </div>

      <ErrorNote>{error}</ErrorNote>
      <Panel>
        {!data ? (
          <Skeleton className="m-5 h-64" />
        ) : data.orders.length === 0 ? (
          <p className="p-8 text-center text-ink-500">No orders match these filters.</p>
        ) : (
          <DataTable caption="Orders" head={["Order", "Customer", { label: "Items", className: "text-right" }, { label: "Total", className: "text-right" }, "Payment", "Status"]}>
            {data.orders.map((o) => (
              <tr key={o.id} className={cn("cursor-pointer", o.id === openId && "bg-cream-50")} onClick={(e) => !e.target.closest("button,a") && setOpenId(o.id)}>
                <td>
                  <span className="flex items-center gap-3">
                    <span className="flex shrink-0 -space-x-3" aria-hidden="true">
                      {o.items.slice(0, 3).map((i) =>
                        i.image?.url ? <img key={i.sku} src={i.image.url} alt="" loading="lazy" className="h-9 w-9 rounded-md border-2 border-white bg-cream-100 object-cover" /> : <span key={i.sku} className="h-9 w-9 rounded-md border-2 border-white bg-cream-200" />
                      )}
                    </span>
                    <span>
                      <button type="button" onClick={() => setOpenId(o.id)} className="font-mono font-semibold text-cocoa-900 hover:text-gold-700">
                        {o.orderNumber}
                      </button>
                      <span className="block text-xs text-ink-500">{formatDate(o.createdAt)}</span>
                    </span>
                  </span>
                </td>
                <td>
                  <span>
                    {o.address?.fullName}
                    <span className="block text-xs text-ink-500">
                      {o.address?.city}, {o.address?.pincode}
                    </span>
                  </span>
                </td>
                <td className="text-right tabular-nums">{o.items.reduce((n, i) => n + i.qty, 0)}</td>
                <td className="text-right font-medium tabular-nums text-cocoa-900">{formatPaise(o.amounts.total)}</td>
                <td>{PAYMENT[o.paymentMethod]}</td>
                <td>
                  <span className="inline-flex flex-wrap items-center justify-end gap-1">
                    <InstantBadge order={o} />
                    <StatusPill tone={STATUS_TONES[o.status]}>{STATUS_LABELS[o.status]}</StatusPill>
                    {o.shipment?.error && o.status === "packed" && <span className="text-xs text-danger-600">booking failed</span>}
                    {o.shipment?.alert?.kind && ["shipped", "out_for_delivery", "packed"].includes(o.status) && <span className="text-xs text-danger-600">{o.shipment.alert.title.toLowerCase()}</span>}
                  </span>
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </Panel>
      {data && <Pager page={data.page} pages={data.pages} onPage={(p) => setParam("page", String(p))} />}

      <Dialog open={Boolean(openId)} onClose={() => setOpenId(null)} title={opened ? `Order ${opened.orderNumber}` : "Order"} side="right" className="admin-scope w-full max-w-[880px] overflow-y-auto">
        {openId && <OrderPanel key={openId} orderId={openId} onChanged={() => setReloadKey((k) => k + 1)} onClose={() => setOpenId(null)} />}
      </Dialog>
    </AdminPage>
  );
}
