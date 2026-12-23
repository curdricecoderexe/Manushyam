import { useState } from "react";
import { Button } from "../ui/button";
import { api } from "../../lib/api";

const PAYMENT_ID = /^pay_[A-Za-z0-9]{6,40}$/;

const MESSAGES = {
  paid: "Payment found — your order is confirmed.",
  already_paid: "This order is already paid.",
  duplicate_refunded: "This order was already paid, so this second payment is being refunded to you.",
  refunding: "We received your payment, but the items sold out in the meantime — it is being refunded in full.",
  unpaid: "We couldn’t find a completed payment yet. If money left your account, paste the payment id below.",
};

// "Money deducted but the order isn't confirmed?" Asks the server to check with Razorpay, optionally
// with the payment id from the customer's Razorpay email / SMS / UPI app. Nothing changes unless
// Razorpay confirms the payment belongs to this order and covers its total.
export function PaymentClaim({ orderNumber, onUpdated, intro, className = "" }) {
  const [paymentId, setPaymentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [showInput, setShowInput] = useState(false);

  async function check(id) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await api(`/api/orders/${encodeURIComponent(orderNumber)}/payment/claim`, { method: "POST", body: id ? { paymentId: id } : {} });
      setMessage(MESSAGES[res.result] ?? "Checked.");
      if (res.result === "unpaid") setShowInput(true);
      else setPaymentId("");
      onUpdated?.(res.order, res.result);
    } catch (err) {
      setError(err.message);
      setShowInput(true);
    } finally {
      setBusy(false);
    }
  }

  function submit(e) {
    e.preventDefault();
    const id = paymentId.trim();
    if (!PAYMENT_ID.test(id)) {
      setError("The payment id starts with pay_ followed by letters and numbers, e.g. pay_29QQoUBi66xm2f.");
      return;
    }
    check(id);
  }

  return (
    <div className={`flex w-full flex-col gap-3 rounded-lg border border-sand-400 bg-cream-50 p-4 text-left text-sm ${className}`}>
      <p className="font-medium text-cocoa-900">{intro ?? "Paid, but your order isn’t confirmed yet?"}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => check()}>
          {busy && !paymentId ? "Checking…" : "Check payment status"}
        </Button>
        {!showInput && (
          <button type="button" className="text-sm font-semibold text-gold-700" onClick={() => setShowInput(true)}>
            I have a payment id
          </button>
        )}
      </div>
      {showInput && (
        <form onSubmit={submit} className="flex flex-col gap-2" aria-label="Enter your Razorpay payment id">
          <label htmlFor={`payment-id-${orderNumber}`} className="text-ink-700">
            Razorpay payment id
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={`payment-id-${orderNumber}`}
              value={paymentId}
              onChange={(e) => setPaymentId(e.target.value.trim())}
              placeholder="pay_…"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-describedby={`payment-id-help-${orderNumber}`}
              className="h-11 min-w-0 flex-1 rounded-md border border-sand-400 bg-white px-3 font-mono text-sm"
            />
            <Button type="submit" size="sm" variant="brown" disabled={busy || !paymentId}>
              {busy && paymentId ? "Verifying…" : "Verify payment"}
            </Button>
          </div>
          <p id={`payment-id-help-${orderNumber}`} className="text-xs text-ink-500">
            Find it in the payment email or SMS from Razorpay, or in your UPI app’s transaction details. It starts with “pay_”. We confirm it with Razorpay before updating your order.
          </p>
        </form>
      )}
      {message && (
        <p role="status" className="text-leaf-800">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger-600">
          {error}
        </p>
      )}
    </div>
  );
}
