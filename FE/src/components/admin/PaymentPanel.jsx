import { useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "../ui/button";
import { StatusPill } from "../ui/primitives";
import { api } from "../../lib/api";
import { formatPaise } from "../../lib/cn";
import { formatDateTime } from "../../lib/orders";
import { DISPUTE_LABELS, DISPUTE_TONES, PAYMENT_STATUS_TONES, WEBHOOK_STATUS_LABELS, WEBHOOK_STATUS_TONES } from "../../lib/payments";

// Razorpay details for one prepaid order: ids, failures, disputes, a "check with Razorpay" action
// (missed webhook) and — for admins — every payment attempt and webhook Razorpay sent about it.
export function PaymentPanel({ order, isAdmin, onOrder }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(null);
  const [paymentId, setPaymentId] = useState("");
  const [unlinked, setUnlinked] = useState(false);
  if (order.paymentMethod !== "razorpay") return null;
  const p = order.payment ?? {};
  const d = p.dispute;

  async function reconcile() {
    setBusy(true);
    setError("");
    try {
      const res = await api(`/api/admin/orders/${order.id}/reconcile`, { method: "POST" });
      onOrder(res.order, res.result === "paid" ? "Razorpay had the payment — order marked paid." : res.result === "already_paid" ? "Already paid." : "Razorpay has no successful payment for this order yet.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // A payment the system missed (customer's screenshot, bank SMS, Razorpay dashboard).
  async function claim(e) {
    e.preventDefault();
    const id = paymentId.trim();
    if (!/^pay_[A-Za-z0-9]{6,40}$/.test(id)) {
      setError("Enter the Razorpay payment id, e.g. pay_29QQoUBi66xm2f.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await api(`/api/admin/orders/${order.id}/payment/claim`, { method: "POST", body: { paymentId: id, ...(unlinked ? { allowUnlinked: true } : {}) } });
      const messages = { paid: `Payment ${id} applied — order confirmed.`, already_paid: "Already paid with that payment.", duplicate_refunded: "The order was already paid; this second payment is being refunded.", refunding: "The items sold out, so this payment is being refunded.", unpaid: "Razorpay hasn’t completed that payment yet." };
      setPaymentId("");
      setUnlinked(false);
      onOrder(res.order, messages[res.result] ?? "Checked with Razorpay.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadDetails() {
    setBusy(true);
    setError("");
    try {
      setDetails(await api(`/api/admin/orders/${order.id}/payments`));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Payment" className="flex flex-col gap-3">
      <h3 className="font-serif text-base text-cocoa-900">Payment</h3>
      {d && (
        <div role="status" className="flex items-start gap-2 rounded-md border border-danger-600/30 bg-danger-50 px-3 py-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger-600" aria-hidden="true" />
          <p>
            <StatusPill tone={DISPUTE_TONES[d.status]} className="mr-2">
              {DISPUTE_LABELS[d.status] ?? d.status}
            </StatusPill>
            {d.reason || "Chargeback"}
            {d.amount ? ` · ${formatPaise(d.amount)}` : ""}
            {d.respondBy && ["open", "action_required"].includes(d.status) ? ` · respond by ${formatDateTime(d.respondBy)}` : ""}
            <span className="block text-xs text-ink-500">Respond and upload evidence in the Razorpay dashboard → Disputes{d.id ? ` (${d.id})` : ""}.</span>
          </p>
        </div>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-ink-500">Razorpay order</dt>
        <dd className="break-all font-mono text-xs">{p.razorpayOrderId ?? "—"}</dd>
        <dt className="text-ink-500">Payment</dt>
        <dd className="break-all font-mono text-xs">{p.razorpayPaymentId ?? "—"}</dd>
        {p.capturedAt && (
          <>
            <dt className="text-ink-500">Captured</dt>
            <dd>
              {formatDateTime(p.capturedAt)}
              {p.method ? ` · ${p.method}` : ""}
            </dd>
          </>
        )}
        {p.failedAttempts > 0 && (
          <>
            <dt className="text-ink-500">Failed tries</dt>
            <dd>{p.failedAttempts}</dd>
          </>
        )}
        {p.lastError && (
          <>
            <dt className="text-ink-500">Last error</dt>
            <dd className="text-danger-600">{p.lastError}</dd>
          </>
        )}
        {p.duplicateRefunds?.length > 0 && (
          <>
            <dt className="text-ink-500">Duplicates</dt>
            <dd>{p.duplicateRefunds.map((r) => `${r.paymentId} (refund ${r.status})`).join(", ")}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap gap-2">
        {!p.capturedAt && ["payment_pending", "cancelled"].includes(order.status) && (
          <Button size="sm" variant="outline" disabled={busy} onClick={reconcile} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Check with Razorpay
          </Button>
        )}
        {isAdmin && !details && (
          <Button size="sm" variant="outline" disabled={busy} onClick={loadDetails}>
            Payment attempts & webhooks
          </Button>
        )}
      </div>
      {!p.capturedAt && ["payment_pending", "cancelled"].includes(order.status) && (
        <form onSubmit={claim} className="flex flex-col gap-2 rounded-md border border-sand-400 bg-cream-50 p-3" aria-label="Apply a payment id">
          <label htmlFor={`claim-${order.id}`} className="text-xs font-medium text-ink-700">
            Customer paid but the order isn’t confirmed? Paste the Razorpay payment id
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={`claim-${order.id}`}
              value={paymentId}
              onChange={(e) => setPaymentId(e.target.value.trim())}
              placeholder="pay_…"
              autoComplete="off"
              spellCheck={false}
              className="h-10 min-w-0 flex-1 rounded-md border border-sand-400 bg-white px-3 font-mono text-sm"
            />
            <Button type="submit" size="sm" variant="brown" disabled={busy || !paymentId}>
              Verify & apply
            </Button>
          </div>
          {isAdmin && (
            <label className="flex items-center gap-2 text-xs text-ink-700">
              <input type="checkbox" checked={unlinked} onChange={(e) => setUnlinked(e.target.checked)} />
              It was paid another way (payment link / QR) and I’ve checked the amount and customer
            </label>
          )}
          <p className="text-xs text-ink-500">Razorpay is asked to confirm the payment, its amount and that no other order uses it before anything changes.</p>
        </form>
      )}
      {error && (
        <p role="alert" className="text-danger-600">
          {error}
        </p>
      )}
      {details && (
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Attempts at Razorpay</h4>
            {details.payments.length ? (
              <ul aria-label="Payment attempts" className="divide-y divide-sand-400 rounded-md border border-sand-400">
                {details.payments.map((a) => (
                  <li key={a.id} className="flex flex-col gap-0.5 px-3 py-2">
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs">{a.id}</span>
                      <StatusPill tone={PAYMENT_STATUS_TONES[a.status]}>{a.status}</StatusPill>
                    </span>
                    <span className="text-xs text-ink-500">
                      {formatPaise(a.amount)}
                      {a.method ? ` · ${a.method}` : ""}
                      {a.createdAt ? ` · ${formatDateTime(a.createdAt)}` : ""}
                      {a.amountRefunded ? ` · refunded ${formatPaise(a.amountRefunded)}` : ""}
                    </span>
                    {a.error && <span className="text-xs text-danger-600">{a.error}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ink-500">{details.available ? "No payment attempts yet." : "Razorpay isn’t configured."}</p>
            )}
          </div>
          <div>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Webhooks received</h4>
            {details.events.length ? (
              <ul aria-label="Webhooks for this order" className="divide-y divide-sand-400 rounded-md border border-sand-400">
                {details.events.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate font-mono text-xs">{e.type}</span>
                      <span className="text-xs text-ink-500">{formatDateTime(e.receivedAt)}</span>
                    </span>
                    <StatusPill tone={WEBHOOK_STATUS_TONES[e.status]}>{WEBHOOK_STATUS_LABELS[e.status]}</StatusPill>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ink-500">None yet.</p>
            )}
            <Link to={`/admin/payments?q=${encodeURIComponent(order.orderNumber)}`} className="mt-1 inline-block text-xs font-semibold text-gold-700">
              Open in the webhook log
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
