import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ExternalLink, Mail, Phone, X } from "lucide-react";
import { Tabs } from "../ui/Tabs";
import { Skeleton, StatusPill } from "../ui/primitives";
import { Button } from "../ui/button";
import { FilterSelect } from "./controls";
import { AddressesTab, CartTab, Empty, Stat, Thumb, WishlistTab } from "./UserDetail";
import { api } from "../../lib/api";
import { formatDate, formatDateTime, STATUS_LABELS, STATUS_TONES } from "../../lib/orders";
import { formatPaise } from "../../lib/cn";

const PAYMENT_LABEL = { razorpay: "Prepaid", cod: "COD" };
const ACCOUNT = { active: ["green", "Active"], blocked: ["red", "Blocked"], inactive: ["grey", "Deactivated"], deleted: ["grey", "Deleted"] };
const STATUS_OPTIONS = [["", "All statuses"], ...Object.entries(STATUS_LABELS)];

// Every order, newest first, 20 at a time, with the items inside each one.
function OrdersList({ chatId, first }) {
  const [status, setStatus] = useState("");
  const [data, setData] = useState(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(
    async (page, filter, append) => {
      setBusy(true);
      setError("");
      try {
        const qs = new URLSearchParams({ page: String(page), ...(filter ? { status: filter } : {}) });
        const next = await api(`/api/chat/${chatId}/customer/orders?${qs}`);
        setData((cur) => (append ? { ...next, orders: [...cur.orders, ...next.orders] } : next));
      } catch (err) {
        setError(err.message);
      } finally {
        setBusy(false);
      }
    },
    [chatId]
  );

  function changeStatus(value) {
    setStatus(value);
    load(1, value, false);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end justify-between gap-3">
        <FilterSelect label="Status" value={status} onChange={changeStatus} options={STATUS_OPTIONS} className="flex-none" />
        <span className="pb-3 text-xs text-ink-500">
          {data.orders.length} of {data.total}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger-600">
          {error}
        </p>
      )}
      {data.orders.length === 0 ? (
        <Empty>{status ? "No orders with this status." : "No orders yet."}</Empty>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Orders">
          {data.orders.map((o) => (
            <li key={o.id} className="rounded-md border border-sand-400 bg-white">
              <details className="group">
                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
                  <span className="min-w-0 flex-1">
                    <span className="font-mono text-xs font-semibold text-gold-700">{o.orderNumber}</span>
                    <span className="block text-xs text-ink-500">
                      {formatDate(o.createdAt)} · {o.items.reduce((n, i) => n + i.qty, 0)} item{o.items.reduce((n, i) => n + i.qty, 0) === 1 ? "" : "s"} · {PAYMENT_LABEL[o.paymentMethod] ?? o.paymentMethod}
                    </span>
                  </span>
                  <StatusPill tone={STATUS_TONES[o.status] ?? "grey"}>{STATUS_LABELS[o.status] ?? o.status}</StatusPill>
                  <span className="w-16 text-right text-sm tabular-nums">{formatPaise(o.amounts.total)}</span>
                </summary>
                <div className="flex flex-col gap-2 border-t border-sand-400 px-3 py-2.5 text-xs">
                  <ul className="flex flex-col gap-1.5">
                    {o.items.map((i) => (
                      <li key={i.sku} className="flex items-center gap-2">
                        <Thumb image={i.image} className="h-8 w-8" />
                        <span className="min-w-0 flex-1 truncate">
                          {i.name}
                          {i.variantLabel ? ` · ${i.variantLabel}` : ""}
                        </span>
                        <span className="tabular-nums text-ink-700">
                          {i.qty} × {formatPaise(i.price)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ink-700">
                    {o.shipTo && (
                      <>
                        <dt className="text-ink-500">Ship to</dt>
                        <dd>{o.shipTo}</dd>
                      </>
                    )}
                    {o.awb && (
                      <>
                        <dt className="text-ink-500">AWB</dt>
                        <dd className="font-mono">
                          {o.awb}
                          {o.courier ? ` · ${o.courier}` : ""}
                        </dd>
                      </>
                    )}
                    {o.coupon && (
                      <>
                        <dt className="text-ink-500">Coupon</dt>
                        <dd>{o.coupon}</dd>
                      </>
                    )}
                    {o.refund && (
                      <>
                        <dt className="text-ink-500">Refund</dt>
                        <dd>
                          {o.refund.status}
                          {o.refund.amount != null ? ` · ${formatPaise(o.refund.amount)}` : ""}
                        </dd>
                      </>
                    )}
                    {o.deliveredAt && (
                      <>
                        <dt className="text-ink-500">Delivered</dt>
                        <dd>{formatDateTime(o.deliveredAt)}</dd>
                      </>
                    )}
                  </dl>
                  <Link to={`/admin/orders?q=${o.orderNumber}`} className="self-start font-semibold text-gold-700">
                    Open order {o.orderNumber}
                  </Link>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
      {data.page < data.pages && (
        <Button size="sm" variant="outline" className="self-center" disabled={busy} onClick={() => load(data.page + 1, status, true)}>
          {busy ? "Loading…" : "Show more orders"}
        </Button>
      )}
    </div>
  );
}

// The customer behind a support conversation: profile, every order, live cart, addresses and wishlist.
// Read-only. The server only answers for people who may open the chat itself.
export function ChatCustomerPanel({ chatId, isAdmin, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("orders");

  useEffect(() => {
    let cancelled = false;
    api(`/api/chat/${chatId}/customer`)
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [chatId]);

  if (error) return <p className="p-5 text-sm text-danger-600">{error}</p>;
  if (!data)
    return (
      <div className="flex flex-col gap-3 p-5" aria-busy="true" aria-label="Loading customer details">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-24 w-full" />
      </div>
    );

  const { customer: c, stats, cart } = data;
  const [tone, label] = ACCOUNT[c.status] ?? ACCOUNT.active;
  const tabs = [
    { id: "orders", label: `Orders (${data.orders.total})`, content: <OrdersList chatId={chatId} first={data.orders} /> },
    { id: "cart", label: `Cart (${cart.count})`, content: <CartTab cart={cart} /> },
    { id: "addresses", label: `Addresses (${data.addresses.length})`, content: <AddressesTab addresses={data.addresses} /> },
    { id: "wishlist", label: `Wishlist (${data.wishlist.length})`, content: <WishlistTab items={data.wishlist} /> },
  ];

  return (
    <section aria-label="Customer details" className="flex flex-col gap-4 p-4 sm:p-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-lg text-cocoa-900">{c.name}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-2">
            <StatusPill tone={tone}>{label}</StatusPill>
            {!c.emailVerified && <StatusPill tone="amber">Email not verified</StatusPill>}
          </p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Hide customer details" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-ink-500 hover:bg-panel-muted hover:text-cocoa-900">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </header>
      <ul className="flex flex-col gap-1.5 text-sm">
        <li className="flex items-center gap-2">
          <Mail className="h-4 w-4 shrink-0 text-gold-700" aria-hidden="true" />
          <a href={`mailto:${c.email}`} className="truncate text-cocoa-900">
            {c.email}
          </a>
        </li>
        {c.phone && (
          <li className="flex items-center gap-2">
            <Phone className="h-4 w-4 shrink-0 text-gold-700" aria-hidden="true" />
            <a href={`tel:+91${c.phone}`} className="text-cocoa-900">
              +91 {c.phone}
            </a>
          </li>
        )}
        <li className="text-xs text-ink-500">
          Customer since {formatDate(c.createdAt)}
          {c.lastLoginAt ? ` · last signed in ${formatDateTime(c.lastLoginAt)}` : ""}
        </li>
      </ul>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Orders" value={stats.orders} />
        <Stat label="Spent" value={formatPaise(stats.spent)} />
        <Stat label="Last order" value={stats.lastOrderAt ? formatDate(stats.lastOrderAt, { day: "numeric", month: "short" }) : "—"} />
      </div>
      {isAdmin && (
        <Link to={`/admin/users/${c.id}`} className="inline-flex items-center gap-1.5 self-start text-sm font-semibold text-gold-700">
          Open full profile <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      )}
      <Tabs tabs={tabs} value={tab} onChange={setTab} label="Customer records" />
    </section>
  );
}
