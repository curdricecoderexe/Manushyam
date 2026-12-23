import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { Seo } from "../../components/Seo";
import { Card, Skeleton } from "../../components/ui/primitives";
import { buttonVariants } from "../../components/ui/button-variants";
import { PathIcon } from "../../components/ui/icons";
import { ICONS } from "../../components/ui/icon-paths";
import { SproutMark } from "../../components/ui/ornaments";
import { api } from "../../lib/api";
import { PaymentClaim } from "../../components/order/PaymentClaim";
import { useCart } from "../../cart/context";
import { deliveryEta } from "../../lib/orders";
import { cn, formatPaise } from "../../lib/cn";

const POLL_MS = 3000;
const MAX_POLLS = 10;

function useOrder(orderNumber, { pollWhilePending = false } = {}) {
  const [order, setOrder] = useState(null);
  const [error, setError] = useState("");
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let polls = 0;
    let timer;
    const load = () =>
      api(`/api/orders/${encodeURIComponent(orderNumber)}`)
        .then(({ order: o }) => {
          if (cancelled) return;
          setOrder(o);
          // A payment confirmed only by Razorpay's webhook can land a few seconds later.
          if (pollWhilePending && o.status === "payment_pending") {
            if (++polls < MAX_POLLS) timer = setTimeout(load, POLL_MS);
            else setGaveUp(true);
          }
        })
        .catch((err) => !cancelled && setError(err.message));
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [orderNumber, pollWhilePending]);
  return { order, setOrder, error, gaveUp };
}

export function OrderPlaced() {
  const { orderNumber } = useParams();
  const { order, setOrder, error, gaveUp } = useOrder(orderNumber, { pollWhilePending: true });
  const { reload } = useCart();
  const pending = order?.status === "payment_pending";
  // An order that ended up cancelled (payment window closed and the hold ran out) isn't a success.
  const notPaid = order?.status === "cancelled" && order.paymentMethod === "razorpay" && order.canClaimPayment;
  const claimed = async (o, result) => {
    setOrder(o);
    if (result === "paid") await reload();
  };

  return (
    <div className="container-page flex justify-center pb-24 pt-10">
      <Seo title="Order placed" noindex />
      <Card className="flex w-full max-w-[640px] flex-col items-center gap-5 bg-grad-cream p-8 text-center sm:p-12">
        <SproutMark className="h-10 w-10 text-gold-600" />
        {error ? (
          <p role="alert" className="text-danger-600">
            {error}
          </p>
        ) : !order ? (
          <Skeleton className="h-40 w-full" />
        ) : pending ? (
          <>
            <h1 className="text-[clamp(30px,3.4vw,42px)]">Confirming your payment…</h1>
            <p role="status">This usually takes a few seconds. You’ll get an email as soon as it’s confirmed — you don’t need to pay again.</p>
            {gaveUp && <PaymentClaim orderNumber={order.orderNumber} intro="Still waiting? If money has left your account, check again or paste your payment id." onUpdated={claimed} />}
          </>
        ) : notPaid ? (
          <>
            <h1 className="text-[clamp(30px,3.4vw,42px)]">Payment not completed</h1>
            <p role="status">Order {order.orderNumber} wasn’t paid in time, so it was cancelled and nothing was charged. Your items are still in your cart.</p>
            <PaymentClaim orderNumber={order.orderNumber} intro="Money was deducted anyway?" onUpdated={claimed} />
          </>
        ) : (
          <>
            <h1 className="text-[clamp(30px,3.4vw,42px)]">Thank you for your order</h1>
            <p className="text-[17px]">
              Order <strong className="font-semibold text-cocoa-900">{order.orderNumber}</strong> is confirmed. We’ve emailed you the details.
            </p>
            <dl className="grid w-full gap-3 rounded-lg border border-sand-400 bg-cream-50 p-5 text-left text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-500">Arriving</dt>
                <dd className="mt-1 text-cocoa-900">{deliveryEta(order.delivery, new Date(order.createdAt))}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-500">Payment</dt>
                <dd className="mt-1 text-cocoa-900">{order.paymentMethod === "cod" ? "Cash on Delivery" : "Paid online"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-500">Total</dt>
                <dd className="mt-1 font-serif text-lg font-bold text-brown-700">{formatPaise(order.amounts.total)}</dd>
              </div>
            </dl>
          </>
        )}
        <div className="flex flex-wrap justify-center gap-3">
          <Link to={`/account/orders/${orderNumber}`} className={cn(buttonVariants({ variant: "brown" }))}>
            View order
          </Link>
          <Link to="/solutions" className={cn(buttonVariants({ variant: "outline" }))}>
            Continue shopping
          </Link>
        </div>
      </Card>
    </div>
  );
}

export function PaymentFailed() {
  const { orderNumber } = useParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const { reload } = useCart();
  return (
    <div className="container-page flex justify-center pb-24 pt-10">
      <Seo title="Payment not completed" noindex />
      <Card className="flex w-full max-w-[600px] flex-col items-center gap-5 p-8 text-center sm:p-12">
        <span className="flex h-16 w-16 items-center justify-center rounded-full border border-danger-600/30 bg-danger-50 text-danger-600">
          <PathIcon d={ICONS.cash} size={28} strokeWidth={1.5} />
        </span>
        <h1 className="text-[clamp(28px,3.2vw,38px)]">Payment not completed</h1>
        <p role="status">
          {state?.reason ? `${state.reason} ` : ""}No money was taken for order {orderNumber}. Your items are still in your cart, so you can try again or choose Cash on Delivery.
        </p>
        <p className="text-sm text-ink-500">If money was deducted, it will be confirmed or refunded automatically within 5–7 working days — or confirm it now:</p>
        <PaymentClaim
          orderNumber={orderNumber}
          intro="Money deducted?"
          onUpdated={async (o, result) => {
            if (result !== "paid" && result !== "already_paid") return;
            await reload();
            navigate(`/checkout/success/${o.orderNumber}`, { replace: true });
          }}
        />
        <div className="flex flex-wrap justify-center gap-3">
          <Link to="/checkout" className={cn(buttonVariants({ variant: "green" }))}>
            Try again
          </Link>
          <Link to="/contact" className={cn(buttonVariants({ variant: "outline" }))}>
            Contact support
          </Link>
        </div>
      </Card>
    </div>
  );
}
