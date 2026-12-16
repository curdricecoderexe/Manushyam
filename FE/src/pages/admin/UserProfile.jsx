import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ArrowLeft, Bell, ChevronDown, CreditCard, History, Mail, MessageSquare, Package, Phone, ShieldAlert, ShoppingBag, ShoppingCart, Sparkles, Star, Ticket, UserCog, Heart, MapPin, Undo2 } from "lucide-react";
import { AdminPage } from "../../components/admin/AdminPage";
import { Seo } from "../../components/Seo";
import { ErrorNote, FilterSelect, Pager } from "../../components/admin/controls";
import { AddressesTab, CartTab, Empty, OverviewTab, SecurityTab, Stat, SupportTab, Thumb, WishlistTab } from "../../components/admin/UserDetail";
import { Skeleton, StatusPill } from "../../components/ui/primitives";
import { useAuth } from "../../auth/context";
import { useToast } from "../../toast/context";
import { api } from "../../lib/api";
import { formatDate, formatDateTime, STATUS_LABELS, STATUS_TONES } from "../../lib/orders";
import { SEVERITY_TONE, eventLabel } from "../../lib/security";
import { ROLE_LABEL, ROLE_TONE, statusOf } from "../../lib/users";
import { cn, formatPaise } from "../../lib/cn";

const PAYMENT_LABEL = { razorpay: "Prepaid", cod: "Cash on Delivery" };
const REFUND_TONE = { processed: "green", pending: "amber", requested: "amber", failed: "red" };

const SECTIONS = [
  { id: "account", label: "Account & access", icon: UserCog },
  { id: "insights", label: "Buying insights", icon: Sparkles },
  { id: "cart", label: "Cart", icon: ShoppingCart },
  { id: "wishlist", label: "Wishlist", icon: Heart },
  { id: "orders", label: "Orders", icon: ShoppingBag },
  { id: "addresses", label: "Addresses", icon: MapPin },
  { id: "support", label: "Reviews & support", icon: MessageSquare },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "security", label: "Security", icon: ShieldAlert },
  { id: "history", label: "Admin history", icon: History },
];

const SECTION_IDS = SECTIONS.map((s) => s.id);

const initials = (name = "") =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("") || "?";

function Section({ id, title, icon: Icon, count, children, actions }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="admin-card min-w-0 scroll-mt-[calc(var(--admin-topbar)+4.5rem)] overflow-hidden lg:scroll-mt-[calc(var(--admin-topbar)+1.5rem)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sand-400 px-4 py-3.5 sm:px-6 sm:py-4">
        <h2 id={`${id}-title`} className="flex items-center gap-2 text-base text-cocoa-900">
          <Icon className="h-4 w-4 shrink-0 text-gold-700" aria-hidden="true" />
          {title}
          {count !== undefined && <span className="rounded-full bg-panel-muted px-2 py-0.5 text-xs font-semibold tabular-nums text-ink-700">{count}</span>}
        </h2>
        {actions}
      </div>
      <div className="p-4 text-sm sm:p-6">{children}</div>
    </section>
  );
}

// Highlights the section in view (no-op where IntersectionObserver is missing, e.g. tests).
function useActiveSection(ids, ready) {
  const [active, setActive] = useState(ids[0]);
  useEffect(() => {
    if (!ready || typeof IntersectionObserver === "undefined") return undefined;
    const seen = new Map();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting ? e.intersectionRatio : 0);
        const best = ids.find((id) => (seen.get(id) ?? 0) > 0);
        if (best) setActive(best);
      },
      { rootMargin: "-25% 0px -60% 0px", threshold: [0, 0.01] }
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [ids, ready]);
  return [active, setActive];
}

// Section menu: a sticky, swipeable chip bar on phones/tablets; a sticky sidebar from lg up.
function SectionNav({ active, onPick, counts }) {
  return (
    <>
      <nav aria-label="Profile sections" className="sticky top-[var(--admin-topbar)] z-20 -mx-4 border-b border-sand-400/70 bg-canvas/90 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6 lg:hidden">
        <ul className="flex snap-x gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {SECTIONS.map((s) => (
            <li key={s.id} className="snap-start">
              <a
                href={`#${s.id}`}
                onClick={() => onPick(s.id)}
                aria-current={active === s.id ? "true" : undefined}
                className={cn("flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium ring-1 ring-inset transition-colors", active === s.id ? "bg-brown-700 text-white ring-brown-700" : "bg-white text-cocoa-900 ring-sand-400/70 hover:bg-cream-100")}
              >
                <s.icon className="h-3.5 w-3.5" aria-hidden="true" />
                {s.label}
                {counts[s.id] ? <span className="tabular-nums opacity-70">{counts[s.id]}</span> : null}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <nav aria-label="Profile sections" className="sticky top-[calc(var(--admin-topbar)+1.5rem)] hidden max-h-[calc(100dvh-var(--admin-topbar)-3rem)] self-start overflow-y-auto lg:block">
        <ul className="flex flex-col gap-0.5">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                onClick={() => onPick(s.id)}
                aria-current={active === s.id ? "true" : undefined}
                className={cn("flex min-h-[40px] items-center gap-2.5 rounded-lg px-3 text-sm transition-colors", active === s.id ? "bg-white font-semibold text-cocoa-900 shadow-sm ring-1 ring-inset ring-sand-400/70" : "text-ink-700 hover:bg-white/60 hover:text-cocoa-900")}
              >
                <s.icon className={cn("h-4 w-4", active === s.id ? "text-gold-700" : "text-ink-500")} aria-hidden="true" />
                <span className="flex-1">{s.label}</span>
                {counts[s.id] ? <span className="text-xs tabular-nums text-ink-500">{counts[s.id]}</span> : null}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

function Header({ data }) {
  const u = data.user;
  const st = statusOf(u);
  const s = data.stats;
  const ins = data.insights;
  return (
    <div className="admin-card flex flex-col gap-5 p-4 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-brown-700 font-sans text-lg font-semibold text-white sm:h-16 sm:w-16 sm:text-xl" aria-hidden="true">
          {initials(u.name)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 break-words text-[clamp(22px,3vw,28px)] leading-tight text-cocoa-900">{u.name}</h1>
            <StatusPill tone={ROLE_TONE[u.role]}>{ROLE_LABEL[u.role]}</StatusPill>
            <StatusPill tone={st.tone}>{st.label}</StatusPill>
            {u.emailVerified && <StatusPill tone="green">Email verified</StatusPill>}
          </div>
          <ul className="mt-1.5 flex flex-col gap-1 text-sm text-ink-700 sm:flex-row sm:flex-wrap sm:gap-x-5">
            <li className="flex min-w-0 items-center gap-1.5">
              <Mail className="h-3.5 w-3.5 shrink-0 text-ink-500" aria-hidden="true" />
              <a href={`mailto:${u.email}`} className="break-all hover:text-gold-700">
                {u.email}
              </a>
            </li>
            {u.phone && (
              <li className="flex items-center gap-1.5">
                <Phone className="h-3.5 w-3.5 shrink-0 text-ink-500" aria-hidden="true" />
                <a href={`tel:+91${u.phone}`} className="hover:text-gold-700">
                  +91 {u.phone}
                </a>
              </li>
            )}
            <li className="text-ink-500">
              Joined {formatDate(u.createdAt)} · last sign-in {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "never"}
            </li>
          </ul>
        </div>
      </div>
      {u.blockedAt && (
        <p role="status" className="rounded-md border border-danger-600/30 bg-danger-50 px-3 py-2 text-sm text-danger-600">
          Blocked {formatDateTime(u.blockedAt)}
          {u.blockedReason ? ` — ${u.blockedReason}` : ""}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 xl:grid-cols-6">
        <Stat label="Orders" value={s.orders} />
        <Stat label="Spent" value={formatPaise(s.spent)} />
        <Stat label="Avg. order" value={formatPaise(s.avgOrder)} />
        <Stat label="Cancelled" value={s.cancelled} tone={s.cancelled ? "alert" : undefined} />
        <Stat label="Refunded" value={formatPaise(ins.refundedTotal)} />
        <Stat label="Customer for" value={ins.customerForDays === null ? "—" : `${ins.customerForDays} d`} />
      </div>
    </div>
  );
}

function Insights({ insights }) {
  const pay = insights.payments;
  const payTotal = Object.values(pay).reduce((n, p) => n + p.orders, 0);
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-3">
          <h3 className="flex items-center gap-2 font-serif text-base text-cocoa-900">
            <CreditCard className="h-4 w-4 text-gold-700" aria-hidden="true" /> How they pay
          </h3>
          {payTotal === 0 ? (
            <Empty>No orders yet.</Empty>
          ) : (
            <ul className="flex flex-col gap-3">
              {Object.entries(pay).map(([method, p]) => {
                const pct = Math.round((p.orders / payTotal) * 100);
                return (
                  <li key={method} className="flex flex-col gap-1.5">
                    <span className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-cocoa-900">{PAYMENT_LABEL[method] ?? method}</span>
                      <span className="tabular-nums text-ink-700">
                        {p.orders} order{p.orders === 1 ? "" : "s"} · {formatPaise(p.amount)} <span className="text-xs text-ink-500">· {pct}%</span>
                      </span>
                    </span>
                    <span className="h-1.5 overflow-hidden rounded-full bg-panel-sunken" aria-hidden="true">
                      <span className="block h-full rounded-full bg-gold-500" style={{ width: `${pct}%` }} />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-xs text-ink-500">First order {insights.firstOrderAt ? formatDate(insights.firstOrderAt) : "—"}</p>
        </div>
        <div className="flex flex-col gap-3">
          <h3 className="flex items-center gap-2 font-serif text-base text-cocoa-900">
            <Ticket className="h-4 w-4 text-gold-700" aria-hidden="true" /> Coupons used
          </h3>
          {insights.coupons.length === 0 ? (
            <Empty>No coupons used.</Empty>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {insights.coupons.map((c) => (
                <li key={`${c.orderNumber}-${c.code}`} className="flex items-center gap-2 rounded-full bg-gold-50 px-3 py-1.5 text-xs ring-1 ring-inset ring-gold-400/25">
                  <span className="font-mono font-semibold text-gold-700">{c.code}</span>
                  <span className="text-ink-700">−{formatPaise(c.discount)}</span>
                  <Link to={`/admin/orders?q=${c.orderNumber}`} className="font-mono text-ink-500 hover:text-gold-700">
                    {c.orderNumber}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="flex items-center gap-2 font-serif text-base text-cocoa-900">
          <Package className="h-4 w-4 text-gold-700" aria-hidden="true" /> Products they buy
        </h3>
        {insights.products.length === 0 ? (
          <Empty>Nothing bought yet (cancelled and unconfirmed orders aren’t counted).</Empty>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3" aria-label="Products bought">
            {insights.products.map((p) => (
              <li key={p.sku} className="flex min-w-0 items-center gap-3 rounded-md border border-sand-400 bg-white p-3">
                <Thumb image={p.image} className="h-14 w-14" />
                <span className="min-w-0 flex-1">
                  <a href={`/solutions/${p.slug}`} target="_blank" rel="noopener noreferrer" className="line-clamp-2 font-medium text-cocoa-900 hover:text-gold-700">
                    {p.name}
                  </a>
                  <span className="block truncate text-xs text-ink-500">
                    {p.variantLabel ? `${p.variantLabel} · ` : ""}
                    <span className="font-mono">{p.sku}</span>
                  </span>
                  <span className="mt-0.5 block text-xs text-ink-700">
                    <strong className="tabular-nums">{p.units}</strong> units · {formatPaise(p.spent)} · {p.orders} order{p.orders === 1 ? "" : "s"} · last {formatDate(p.lastBoughtAt)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {insights.refunds.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="flex items-center gap-2 font-serif text-base text-cocoa-900">
            <Undo2 className="h-4 w-4 text-gold-700" aria-hidden="true" /> Refunds
          </h3>
          <ul className="divide-y divide-sand-400 rounded-md border border-sand-400">
            {insights.refunds.map((r) => (
              <li key={r.orderNumber} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <Link to={`/admin/orders?q=${r.orderNumber}`} className="font-mono text-xs font-semibold text-gold-700">
                  {r.orderNumber}
                </Link>
                <span className="flex flex-wrap items-center gap-2 text-xs text-ink-700">
                  <StatusPill tone={REFUND_TONE[r.status] ?? "grey"}>{r.status}</StatusPill>
                  {r.amount ? formatPaise(r.amount) : "—"} of {formatPaise(r.orderTotal)}
                  {r.reference ? ` · ref ${r.reference}` : ""}
                  {r.processedAt ? ` · ${formatDate(r.processedAt)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// Full order history with items (paged, filterable). Cards at every width — no sideways scrolling.
function OrderHistory({ userId, total }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);

  useEffect(() => {
    let off = false;
    const qs = new URLSearchParams({ page: String(page), ...(status ? { status } : {}) });
    api(`/api/admin/users/${userId}/orders?${qs}`)
      .then((d) => {
        if (off) return;
        setData(d);
        setError("");
      })
      .catch((err) => !off && setError(err.message));
    return () => {
      off = true;
    };
  }, [userId, page, status]);

  if (total === 0) return <Empty>No orders yet.</Empty>;
  return (
    <div className="flex flex-col gap-4">
      <FilterSelect
        label="Status"
        value={status}
        onChange={(v) => {
          setStatus(v);
          setPage(1);
        }}
        options={[["", "All orders"], ...Object.entries(STATUS_LABELS)]}
        className="sm:max-w-[240px]"
      />
      <ErrorNote>{error}</ErrorNote>
      {!data ? (
        <Skeleton className="h-48" />
      ) : data.orders.length === 0 ? (
        <Empty>No orders with this status.</Empty>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Order history">
          {data.orders.map((o) => {
            const units = o.items.reduce((n, i) => n + i.qty, 0);
            const expanded = open === o.id;
            return (
              <li key={o.id} className="rounded-md border border-sand-400 bg-white">
                <button type="button" onClick={() => setOpen(expanded ? null : o.id)} aria-expanded={expanded} className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 p-3 text-left sm:flex-nowrap">
                  <span className="flex shrink-0 -space-x-3" aria-hidden="true">
                    {o.items.slice(0, 3).map((i) => (
                      <Thumb key={i.sku} image={i.image} className="h-10 w-10 border-2 border-white" />
                    ))}
                  </span>
                  <span className="min-w-0 flex-1 basis-[calc(100%-7rem)] sm:basis-auto">
                    <span className="block font-mono text-xs font-semibold text-cocoa-900">{o.orderNumber}</span>
                    <span className="block truncate text-xs text-ink-500">
                      {formatDateTime(o.createdAt)} · {units} item{units === 1 ? "" : "s"} · {o.paymentMethod === "cod" ? "COD" : "Prepaid"}
                      {o.shipTo ? ` · ${o.shipTo}` : ""}
                    </span>
                  </span>
                  <span className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-end">
                    <StatusPill tone={STATUS_TONES[o.status] ?? "grey"}>{STATUS_LABELS[o.status] ?? o.status}</StatusPill>
                    <span className="flex items-center gap-2">
                      <span className="font-medium tabular-nums text-cocoa-900">{formatPaise(o.amounts.total)}</span>
                      <ChevronDown className={cn("h-4 w-4 text-ink-500 transition-transform", expanded && "rotate-180")} aria-hidden="true" />
                    </span>
                  </span>
                </button>
                {expanded && (
                  <div className="flex flex-col gap-3 border-t border-sand-400/70 p-3">
                    <ul className="flex flex-col gap-2">
                      {o.items.map((i) => (
                        <li key={i.sku} className="flex items-center gap-3">
                          <Thumb image={i.image} className="h-12 w-12" />
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium text-cocoa-900">{i.name}</span>
                            <span className="block text-xs text-ink-500">
                              {i.variantLabel} · {i.qty} × {formatPaise(i.price)}
                            </span>
                          </span>
                          <span className="tabular-nums">{formatPaise(i.lineTotal)}</span>
                        </li>
                      ))}
                    </ul>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                      <div>
                        <dt className="text-ink-500">Subtotal</dt>
                        <dd>{formatPaise(o.amounts.subtotal)}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-500">Discount</dt>
                        <dd>
                          {o.amounts.discount ? `−${formatPaise(o.amounts.discount)}` : "—"}
                          {o.coupon ? ` (${o.coupon})` : ""}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-500">Shipping</dt>
                        <dd>{o.amounts.shipping ? formatPaise(o.amounts.shipping) : "Free"}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-500">Courier</dt>
                        <dd className="break-all">{o.awb ? `${o.courier ?? ""} ${o.awb}` : "—"}</dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap gap-3 text-xs">
                      {o.invoiceNumber && <span className="text-ink-500">Invoice {o.invoiceNumber}</span>}
                      {o.refund && <StatusPill tone={REFUND_TONE[o.refund.status] ?? "grey"}>Refund {o.refund.status}</StatusPill>}
                      <Link to={`/admin/orders?q=${o.orderNumber}`} className="inline-flex min-h-[32px] items-center font-semibold text-gold-700">
                        Open order →
                      </Link>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data && <Pager page={data.page} pages={data.pages} onPage={setPage} />}
    </div>
  );
}

function Notifications({ notifications }) {
  if (!notifications.recent.length) return <Empty>No notifications sent.</Empty>;
  return (
    <ul className="flex flex-col divide-y divide-sand-400/70">
      {notifications.recent.map((n) => (
        <li key={n.id} className="flex gap-3 py-2.5 first:pt-0 last:pb-0">
          <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.read ? "bg-sand-500" : "bg-gold-500")} aria-label={n.read ? "Read" : "Unread"} />
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-cocoa-900">{n.title}</span>
            {n.body && <span className="block break-words text-xs text-ink-700">{n.body}</span>}
            <span className="text-[11px] text-ink-500">
              {n.type} · {formatDateTime(n.createdAt)}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ContactMessages({ messages }) {
  if (!messages.length) return null;
  return (
    <div className="mt-6 flex flex-col gap-2">
      <h3 className="font-serif text-base text-cocoa-900">Contact form messages</h3>
      <ul className="flex flex-col gap-2">
        {messages.map((m) => (
          <li key={m.id} className="rounded-md border border-sand-400 p-3">
            <span className="flex flex-wrap items-center gap-2 text-xs">
              <StatusPill tone={m.status === "new" ? "amber" : "grey"}>{m.status}</StatusPill>
              <span className="font-medium capitalize text-cocoa-900">{m.subject.replace(/[-_]/g, " ")}</span>
              <span className="text-ink-500">{formatDateTime(m.createdAt)}</span>
            </span>
            <p className="mt-1.5 break-words text-ink-700">{m.preview}</p>
          </li>
        ))}
      </ul>
      <Link to="/admin/inbox" className="self-start text-xs font-semibold text-gold-700">
        Open inbox →
      </Link>
    </div>
  );
}

function SecurityEvents({ events }) {
  if (!events?.length) return null;
  return (
    <div className="mt-6 flex flex-col gap-2">
      <h3 className="font-serif text-base text-cocoa-900">Recent security events</h3>
      <ul className="flex flex-col divide-y divide-sand-400/70 rounded-md border border-sand-400">
        {events.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <StatusPill tone={SEVERITY_TONE[e.severity]}>{e.severity}</StatusPill>
            <span className="min-w-0 flex-1 font-medium text-cocoa-900">{eventLabel(e.type)}</span>
            <span className="flex w-full flex-wrap gap-x-3 text-xs text-ink-500 sm:w-auto">
              {e.ip && (
                <Link to={`/admin/security?tab=ip&ip=${encodeURIComponent(e.ip)}`} className="font-mono text-gold-700">
                  {e.ip}
                </Link>
              )}
              {formatDateTime(e.createdAt)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const show = (v) => (v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

function AdminHistory({ history }) {
  if (!history.length) return <Empty>No admin has changed this account.</Empty>;
  return (
    <ol className="flex flex-col gap-4 border-l border-sand-400 pl-4">
      {history.map((h) => {
        const keys = [...new Set([...Object.keys(h.before ?? {}), ...Object.keys(h.after ?? {})])].filter((k) => !["tokenVersion"].includes(k));
        return (
          <li key={h.id} className="relative">
            <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-gold-500 ring-4 ring-panel" aria-hidden="true" />
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="rounded-md bg-gold-50 px-2 py-0.5 font-mono text-xs font-semibold text-gold-700">{h.action}</span>
              <span className="break-all text-xs text-ink-700">
                by {h.actorEmail} ({h.actorRole})
              </span>
              <span className="text-xs text-ink-500">{formatDateTime(h.createdAt)}</span>
            </p>
            {h.summary && <p className="mt-1 break-words text-ink-700">{h.summary}</p>}
            {keys.length > 0 && (
              <dl className="mt-2 grid grid-cols-1 gap-1 text-xs sm:grid-cols-[minmax(110px,auto)_1fr]">
                {keys.map((k) => (
                  <div key={k} className="contents">
                    <dt className="font-medium text-ink-500">{k}</dt>
                    <dd className="mb-1 break-all font-mono sm:mb-0">
                      <span className="text-danger-600">{show(h.before?.[k])}</span> → <span className="text-leaf-800">{show(h.after?.[k])}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export default function UserProfile() {
  const { id } = useParams();
  const { user: me } = useAuth();
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [active, setActive] = useActiveSection(SECTION_IDS, Boolean(data));

  useEffect(() => {
    let off = false;
    api(`/api/admin/users/${id}`)
      .then((d) => !off && setData((prev) => ({ ...d, ipRules: prev?.ipRules })))
      .catch((err) => !off && setError(err.message));
    return () => {
      off = true;
    };
  }, [id, reload]);

  const run = useCallback(
    async (fn, message) => {
      setBusy(true);
      setError("");
      try {
        const result = await fn();
        if (result?.user) setData((d) => ({ ...d, user: { ...d.user, ...result.user } }));
        toast({ message });
        setReload((n) => n + 1);
        return result;
      } catch (err) {
        setError(err.message);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [toast]
  );

  if (!data) {
    return (
      <AdminPage title="Customer profile">
        {error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-96" />}
      </AdminPage>
    );
  }

  const u = data.user;
  const patch = (body, message) => run(() => api(`/api/admin/users/${u.id}`, { method: "PATCH", body }), message);
  const counts = {
    cart: data.cart.lines.length + data.cart.unavailable.length,
    orders: data.stats.orders,
    addresses: data.addresses.length,
    wishlist: data.wishlist.length,
    support: data.reviews.length + data.support.chats + data.contactMessages.length,
    notifications: data.notifications.unread,
    history: data.adminHistory.length,
  };

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 py-5 sm:gap-6 sm:px-6 sm:py-6 lg:px-10 lg:py-10">
      <Seo title={`${u.name} · Customer profile`} noindex />
      <Link to="/admin/users" className="inline-flex min-h-[40px] items-center gap-1.5 self-start text-sm font-semibold text-gold-700">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All users
      </Link>
      <Header data={data} />
      <ErrorNote>{error}</ErrorNote>
      <div className="flex flex-col gap-4 sm:gap-6 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start lg:gap-8 xl:grid-cols-[240px_minmax(0,1fr)]">
        <SectionNav active={active} onPick={setActive} counts={counts} />
        <div className="flex min-w-0 flex-col gap-4 sm:gap-6">
          <Section id="account" title="Account & access" icon={UserCog}>
            <OverviewTab data={data} busy={busy} self={u.id === me.id} run={run} patch={patch} setData={setData} onChanged={() => setReload((n) => n + 1)} showStats={false} />
          </Section>
          <Section id="insights" title="Buying insights" icon={Sparkles}>
            <Insights insights={data.insights} />
          </Section>
          <div className="grid min-w-0 gap-4 sm:gap-6 2xl:grid-cols-2">
            <Section id="cart" title="Cart" icon={ShoppingCart} count={counts.cart}>
              <CartTab cart={data.cart} />
            </Section>
            <Section id="wishlist" title="Wishlist" icon={Heart} count={counts.wishlist}>
              <WishlistTab items={data.wishlist} />
            </Section>
          </div>
          <Section id="orders" title="Orders" icon={ShoppingBag} count={counts.orders}>
            <OrderHistory userId={u.id} total={data.stats.orders} />
          </Section>
          <Section id="addresses" title="Addresses" icon={MapPin} count={counts.addresses}>
            <AddressesTab addresses={data.addresses} />
          </Section>
          <Section id="support" title="Reviews & support" icon={Star}>
            <SupportTab reviews={data.reviews} support={data.support} />
            <ContactMessages messages={data.contactMessages} />
          </Section>
          <Section id="notifications" title="Notifications" icon={Bell} count={data.notifications.unread || undefined}>
            <Notifications notifications={data.notifications} />
          </Section>
          <Section id="security" title="Security" icon={ShieldAlert}>
            <SecurityTab security={data.security} user={u} />
            <SecurityEvents events={data.security.events} />
          </Section>
          <Section id="history" title="Admin history" icon={History} count={counts.history}>
            <AdminHistory history={data.adminHistory} />
          </Section>
        </div>
      </div>
    </div>
  );
}
