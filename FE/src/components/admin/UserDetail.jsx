import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Ban, ExternalLink, LogOut, MapPin, MessageSquare, Package, ShieldAlert, ShieldCheck } from "lucide-react";
import { Checkbox, ErrorNote, FilterSelect } from "./controls";
import { Tabs } from "../ui/Tabs";
import { Field, Skeleton, StatusPill } from "../ui/primitives";
import { Button } from "../ui/button";
import { useAuth } from "../../auth/context";
import { useToast } from "../../toast/context";
import { api } from "../../lib/api";
import { formatDate, formatDateTime, STATUS_LABELS, STATUS_TONES } from "../../lib/orders";
import { describeAgent } from "../../lib/security";
import { formatPaise } from "../../lib/cn";
import { ROLE_LABEL, ROLE_TONE, statusOf } from "../../lib/users";

const PAYMENT_LABEL = { razorpay: "Prepaid", cod: "COD" };
const REVIEW_TONE = { published: "green", hidden: "grey" };
const CHAT_TONE = { pending: "amber", active: "blue", closed: "grey" };

export function Stat({ label, value, tone }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border border-sand-400 bg-white px-3 py-2.5">
      <span className="text-[11px] font-medium uppercase tracking-wide text-ink-500">{label}</span>
      <span className={`font-sans text-lg font-semibold tabular-nums ${tone === "alert" ? "text-danger-600" : "text-cocoa-900"}`}>{value}</span>
    </div>
  );
}

export function Empty({ children }) {
  return <p className="rounded-md border border-dashed border-sand-400 p-6 text-center text-ink-500">{children}</p>;
}

export function Thumb({ image, className = "h-12 w-12" }) {
  return image?.url ? (
    <img src={image.url} alt={image.alt ?? ""} loading="lazy" className={`${className} shrink-0 rounded-md border border-sand-400 bg-cream-100 object-cover`} />
  ) : (
    <span className={`${className} flex shrink-0 items-center justify-center rounded-md border border-sand-400 bg-cream-100 text-ink-500`} aria-hidden="true">
      <Package className="h-4 w-4" />
    </span>
  );
}

const ROLE_HELP = {
  admin: "Admins can change every setting, see revenue, manage users and refunds.",
  staff: "Staff can process orders, manage inventory and answer support chats.",
  customer: "Customers can only shop and see their own orders.",
};

export function RoleControl({ user, onChange, busy }) {
  const [pending, setPending] = useState(null);
  return (
    <div className="flex flex-col gap-2">
      <FilterSelect
        label="Role"
        value={pending ?? user.role}
        onChange={(role) => {
          if (role === user.role) return setPending(null);
          // Giving someone more access is confirmed first; taking it away applies straight away.
          if (role === "customer") return onChange(role);
          return setPending(role);
        }}
        options={Object.entries(ROLE_LABEL)}
      />
      {pending && (
        <div role="group" aria-label="Confirm role change" className="flex flex-col gap-2 rounded-md border border-warn-800/30 bg-warn-50 p-3">
          <p>
            Make {user.name} <strong>{ROLE_LABEL[pending].toLowerCase()}</strong>? {ROLE_HELP[pending]} They’ll be signed out everywhere and must sign in again with an emailed code.
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="brown"
              disabled={busy}
              onClick={async () => {
                await onChange(pending);
                setPending(null);
              }}
            >
              Make {ROLE_LABEL[pending].toLowerCase()}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPending(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {!pending && <p className="text-xs text-ink-500">{ROLE_HELP[user.role]} Changing the role signs them out of every device.</p>}
    </div>
  );
}

export function BlockForm({ user, busy, onBlock, onCancel }) {
  const [reason, setReason] = useState("");
  const [blockIps, setBlockIps] = useState(false);
  return (
    <form
      aria-label="Block account"
      className="flex flex-col gap-3 rounded-md border border-danger-600/40 bg-danger-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onBlock({ reason: reason.trim(), blockIps });
      }}
    >
      <p>{user.name} won’t be able to sign in, every session ends now, and open support chats go back to the queue. Orders and history are kept.</p>
      <Field label="Reason (internal)" required value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Chargeback fraud, abusive messages" />
      <Checkbox label="Also block the IP addresses they signed in from (last 90 days)" checked={blockIps} onChange={setBlockIps} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="danger" disabled={busy || reason.trim().length < 3}>
          Block account
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// `showStats={false}` when the page already shows these figures (the full profile header).
export function OverviewTab({ data, busy, self, run, patch, setData, onChanged, showStats = true }) {
  const u = data.user;
  const [confirm, setConfirm] = useState(null); // "soft" | "hard" | "block"
  const st = statusOf(u);
  return (
    <div className="flex flex-col gap-5">
      {showStats && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Orders" value={data.stats.orders} />
          <Stat label="Spent" value={formatPaise(data.stats.spent)} />
          <Stat label="Avg. order" value={formatPaise(data.stats.avgOrder)} />
          <Stat label="Cancelled" value={data.stats.cancelled} tone={data.stats.cancelled ? "alert" : undefined} />
        </div>
      )}
      <dl className="grid grid-cols-[minmax(120px,auto)_1fr] gap-x-4 gap-y-2">
        <dt className="text-ink-500">Email</dt>
        <dd className="flex flex-wrap items-center gap-2 break-all">
          {u.email} {u.emailVerified ? <StatusPill tone="green">Verified</StatusPill> : <StatusPill tone="amber">Not verified</StatusPill>}
        </dd>
        <dt className="text-ink-500">Mobile</dt>
        <dd>{u.phone ? `+91 ${u.phone}` : "—"}</dd>
        <dt className="text-ink-500">Joined</dt>
        <dd>{formatDateTime(u.createdAt)}</dd>
        <dt className="text-ink-500">Last sign-in</dt>
        <dd>{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "Never"}</dd>
        <dt className="text-ink-500">Last order</dt>
        <dd>{data.stats.lastOrderAt ? formatDate(data.stats.lastOrderAt) : "—"}</dd>
        <dt className="text-ink-500">Cart</dt>
        <dd>{data.cart.lines.length ? `${data.cart.count} item${data.cart.count === 1 ? "" : "s"} · ${formatPaise(data.cart.total)}` : "Empty"}</dd>
        {u.lockedUntil && (
          <>
            <dt className="text-ink-500">Sign-in</dt>
            <dd className="text-danger-600">Locked until {formatDateTime(u.lockedUntil)} after failed attempts</dd>
          </>
        )}
      </dl>

      {u.blockedAt && (
        <div role="status" className="flex flex-col gap-2 rounded-md border border-danger-600/40 bg-danger-50 p-3">
          <p className="flex items-center gap-2 font-semibold text-danger-600">
            <Ban className="h-4 w-4" aria-hidden="true" /> Blocked {formatDateTime(u.blockedAt)}
          </p>
          {u.blockedReason && <p>Reason: {u.blockedReason}</p>}
          <Button
            size="sm"
            variant="brown"
            className="self-start"
            disabled={busy}
            onClick={async () => {
              const r = await run(() => api(`/api/admin/users/${u.id}/unblock`, { method: "POST" }), "Account unblocked. They can sign in again.");
              if (r?.ipRules?.length) setData((d) => ({ ...d, ipRules: r.ipRules }));
            }}
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" /> Unblock
          </Button>
        </div>
      )}
      {data.ipRules?.length > 0 && !u.blockedAt && (
        <p className="rounded-md bg-gold-50 px-3 py-2 text-xs">
          {data.ipRules.length} IP address{data.ipRules.length === 1 ? " is" : "es are"} still blocked from when this account was blocked ({data.ipRules.map((r) => r.target).join(", ")}).{" "}
          <Link to="/admin/security?tab=rules" className="font-semibold text-gold-700">
            Review in Security center
          </Link>
        </p>
      )}

      {!u.deletedAt && !self && (
        <section aria-label="Access" className="flex flex-col gap-3 rounded-md border border-sand-400 p-3">
          {!u.blockedAt && <RoleControl user={u} busy={busy} onChange={(role) => patch({ role }, `Role changed to ${ROLE_LABEL[role]}. Their sessions were signed out.`)} />}
          <div className="flex flex-wrap gap-2">
            {!u.blockedAt &&
              (u.isActive ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => patch({ isActive: false }, "Account deactivated.")}>
                  Deactivate
                </Button>
              ) : (
                <Button size="sm" variant="brown" disabled={busy} onClick={() => patch({ isActive: true }, "Account activated.")}>
                  Activate
                </Button>
              ))}
            <Button size="sm" variant="outline" disabled={busy || data.security.sessions.length === 0} onClick={() => run(() => api(`/api/admin/security/users/${u.id}/logout`, { method: "POST" }), "Signed out of every device.").then(() => onChanged?.())}>
              <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out everywhere
            </Button>
            {!u.blockedAt && (
              <Button size="sm" variant="danger" disabled={busy} onClick={() => setConfirm(confirm === "block" ? null : "block")}>
                <Ban className="h-4 w-4" aria-hidden="true" /> Block…
              </Button>
            )}
            <Button size="sm" variant="danger" disabled={busy} onClick={() => setConfirm("soft")}>
              Delete…
            </Button>
          </div>
          {confirm === "block" && (
            <BlockForm
              user={u}
              busy={busy}
              onCancel={() => setConfirm(null)}
              onBlock={async (body) => {
                const r = await run(() => api(`/api/admin/users/${u.id}/block`, { method: "POST", body }), "Account blocked.");
                if (r) {
                  setConfirm(null);
                  setData((d) => ({ ...d, security: { ...d.security, sessions: [] }, ipRules: r.blockedIps ?? [] }));
                }
              }}
            />
          )}
        </section>
      )}
      {u.deletedAt && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-danger-50 p-3">
          <span>Deleted {formatDate(u.deletedAt)}. They can’t sign in.</span>
          <Button size="sm" variant="brown" disabled={busy} onClick={() => run(() => api(`/api/admin/users/${u.id}/restore`, { method: "POST" }), "Account restored.")}>
            Restore
          </Button>
          {u.orders === 0 && (
            <Button size="sm" variant="danger" disabled={busy} onClick={() => setConfirm("hard")}>
              Delete permanently…
            </Button>
          )}
        </div>
      )}
      {(confirm === "soft" || confirm === "hard") && (
        <div role="group" aria-label="Confirm delete" className="flex flex-col gap-3 rounded-md border border-danger-600/40 bg-danger-50 p-3">
          {confirm === "soft" ? <p>The account will be hidden and can’t sign in. Orders and history are kept, and you can restore it later.</p> : <p>This removes the account, addresses, cart, wishlist, reviews and chats for good. It can’t be undone.</p>}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={async () => {
                const r = await run(() => api(`/api/admin/users/${u.id}${confirm === "hard" ? "?mode=hard" : ""}`, { method: "DELETE" }), confirm === "hard" ? "Account deleted permanently." : "Account deleted.");
                setConfirm(null);
                if (r?.deleted === "soft") setData((d) => ({ ...d, user: { ...d.user, deletedAt: new Date().toISOString(), isActive: false } }));
              }}
            >
              {confirm === "hard" ? "Delete permanently" : "Delete account"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>
              Keep
            </Button>
          </div>
        </div>
      )}
      <p className="text-xs text-ink-500">
        Status: <StatusPill tone={st.tone}>{st.label}</StatusPill>
      </p>
    </div>
  );
}

export function CartTab({ cart }) {
  if (!cart.lines.length && !cart.unavailable.length) return <Empty>Their cart is empty.</Empty>;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-ink-500">
        Priced from today’s catalogue{cart.updatedAt ? ` · last changed ${formatDateTime(cart.updatedAt)}` : ""}. This is a read-only view — the customer’s cart isn’t changed.
      </p>
      <ul className="divide-y divide-sand-400 rounded-md border border-sand-400" aria-label="Cart items">
        {cart.lines.map((l) => (
          <li key={l.sku} className="flex flex-wrap items-start gap-3 px-3 py-2.5 sm:flex-nowrap sm:items-center">
            <Thumb image={l.image} />
            <span className="min-w-0 flex-1 basis-[calc(100%-4rem)] sm:basis-auto">
              <a href={`/solutions/${l.slug}`} target="_blank" rel="noopener noreferrer" className="font-medium text-cocoa-900 hover:text-gold-700">
                {l.name}
              </a>
              <span className="block text-xs text-ink-500">
                {l.variantLabel} · <span className="font-mono">{l.sku}</span>
              </span>
              <span className="mt-0.5 flex flex-wrap gap-1.5">
                {!l.inStock && <StatusPill tone="red">Out of stock</StatusPill>}
                {l.inStock && l.availableQty < l.qty && <StatusPill tone="amber">Only {l.availableQty} left</StatusPill>}
                {l.inStock && l.lowStock && l.availableQty >= l.qty && <StatusPill tone="amber">Low stock ({l.lowStock})</StatusPill>}
              </span>
            </span>
            <span className="flex w-full items-baseline justify-between gap-3 pl-[60px] sm:w-auto sm:justify-end sm:pl-0">
              <span className="text-xs text-ink-700 sm:text-right">
                {l.qty} × {formatPaise(l.price)}
                {l.mrp > l.price && <s className="ml-1 text-ink-500">{formatPaise(l.mrp)}</s>}
              </span>
              <span className="font-medium tabular-nums text-cocoa-900 sm:w-20 sm:text-right">{formatPaise(l.lineTotal)}</span>
            </span>
          </li>
        ))}
        {cart.unavailable.map((l) => (
          <li key={l.sku} className="flex items-center gap-3 px-3 py-2.5 text-ink-500">
            <Thumb image={null} />
            <span className="flex-1">
              <span className="font-mono">{l.sku}</span> × {l.qty}
              <span className="block text-xs">No longer sold — it will drop out when they open their cart.</span>
            </span>
          </li>
        ))}
      </ul>
      <dl className="ml-auto grid w-full grid-cols-2 gap-1 text-right sm:w-auto sm:min-w-[240px]">
        <dt className="text-ink-500">Subtotal</dt>
        <dd className="tabular-nums">{formatPaise(cart.subtotal)}</dd>
        {cart.coupon && (
          <>
            <dt className="text-ink-500">Coupon {cart.coupon.code}</dt>
            <dd className={cart.coupon.applied ? "tabular-nums" : "text-xs text-danger-600"}>{cart.coupon.applied ? `− ${formatPaise(cart.discount)}` : cart.coupon.message}</dd>
          </>
        )}
        <dt className="font-semibold text-cocoa-900">Total</dt>
        <dd className="font-semibold tabular-nums text-cocoa-900">{formatPaise(cart.total)}</dd>
      </dl>
      {cart.issues.length > 0 && (
        <ul className="rounded-md bg-warn-50 px-3 py-2 text-xs text-warn-800">
          {cart.issues.map((i) => (
            <li key={`${i.sku}-${i.type}`}>{i.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function OrdersTab({ orders }) {
  if (!orders.length) return <Empty>No orders yet.</Empty>;
  return (
    <ul className="divide-y divide-sand-400 rounded-md border border-sand-400" aria-label="Orders">
      {orders.map((o) => (
        <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 sm:flex-nowrap">
          <Thumb image={o.image} className="h-10 w-10" />
          <span className="min-w-0 flex-1 basis-[calc(100%-3.5rem)] sm:basis-auto">
            <Link to={`/admin/orders?q=${o.orderNumber}`} className="font-mono text-xs font-semibold text-gold-700">
              {o.orderNumber}
            </Link>
            <span className="block truncate text-xs text-ink-500">
              {formatDate(o.createdAt)} · {o.items ?? "—"} item{o.items === 1 ? "" : "s"}
              {o.firstItem ? ` · ${o.firstItem}` : ""} · {PAYMENT_LABEL[o.paymentMethod] ?? o.paymentMethod}
            </span>
          </span>
          <span className="flex w-full items-center justify-between gap-3 pl-[52px] sm:w-auto sm:pl-0">
            <StatusPill tone={STATUS_TONES[o.status] ?? "grey"}>{STATUS_LABELS[o.status] ?? o.status}</StatusPill>
            <span className="tabular-nums sm:w-20 sm:text-right">{formatPaise(o.total)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function AddressesTab({ addresses }) {
  if (!addresses.length) return <Empty>No saved addresses.</Empty>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2" aria-label="Addresses">
      {addresses.map((a) => (
        <li key={a.id} className="flex flex-col gap-0.5 rounded-md border border-sand-400 p-3">
          <span className="flex flex-wrap items-center gap-2 font-medium text-cocoa-900">
            <MapPin className="h-4 w-4 text-gold-700" aria-hidden="true" />
            {a.label || a.fullName}
            {a.isDefault && <StatusPill tone="green">Default</StatusPill>}
          </span>
          <span>{a.fullName}</span>
          <span>{[a.line1, a.line2, a.landmark].filter(Boolean).join(", ")}</span>
          <span>
            {a.city}, {a.state} {a.pincode}
          </span>
          {a.phone && <a href={`tel:+91${a.phone}`}>+91 {a.phone}</a>}
        </li>
      ))}
    </ul>
  );
}

export function WishlistTab({ items }) {
  if (!items.length) return <Empty>Nothing saved to their wishlist.</Empty>;
  return (
    <ul className="divide-y divide-sand-400 rounded-md border border-sand-400" aria-label="Wishlist">
      {items.map((p) => (
        <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
          <Thumb image={p.image} />
          <a href={`/solutions/${p.slug}`} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 font-medium text-cocoa-900 hover:text-gold-700">
            {p.name}
          </a>
          {p.status !== "published" ? <StatusPill tone="grey">{p.status}</StatusPill> : !p.inStock && <StatusPill tone="red">Out of stock</StatusPill>}
          <span className="tabular-nums">{formatPaise(p.price)}</span>
        </li>
      ))}
    </ul>
  );
}

export function SupportTab({ reviews, support }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Reviews" value={reviews.length} />
        <Stat label="Chats" value={support.chats} />
        <Stat label="Contact forms" value={support.contactMessages} />
        <Stat label="Newsletter" value={support.newsletter ? support.newsletter : "No"} />
      </div>
      <section aria-label="Reviews">
        <h3 className="mb-1.5 font-serif text-base text-cocoa-900">Reviews</h3>
        {reviews.length === 0 ? (
          <Empty>No reviews written.</Empty>
        ) : (
          <ul className="divide-y divide-sand-400 rounded-md border border-sand-400">
            {reviews.map((r) => (
              <li key={r.id} className="flex flex-col gap-1 px-3 py-2.5">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-gold-700" aria-label={`${r.rating} out of 5`}>
                    {"★".repeat(r.rating)}
                    <span className="text-sand-500">{"★".repeat(5 - r.rating)}</span>
                  </span>
                  <span className="font-medium text-cocoa-900">{r.title || r.product?.name}</span>
                  <StatusPill tone={REVIEW_TONE[r.status] ?? "grey"}>{r.status}</StatusPill>
                </span>
                <span className="line-clamp-2 text-xs text-ink-700">{r.body}</span>
                <span className="text-[11px] text-ink-500">
                  {r.product?.name} · {formatDate(r.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Support chats">
        <h3 className="mb-1.5 font-serif text-base text-cocoa-900">Support chats</h3>
        {support.recentChats.length === 0 ? (
          <Empty>No support chats.</Empty>
        ) : (
          <ul className="divide-y divide-sand-400 rounded-md border border-sand-400">
            {support.recentChats.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <span className="flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-gold-700" aria-hidden="true" /> Started {formatDate(c.createdAt)}
                </span>
                <span className="flex items-center gap-2 text-xs text-ink-500">
                  last message {formatDateTime(c.lastMessageAt)} <StatusPill tone={CHAT_TONE[c.status] ?? "grey"}>{c.status}</StatusPill>
                </span>
              </li>
            ))}
          </ul>
        )}
        {support.chats > 0 && (
          <Link to="/admin/support" className="mt-2 inline-block text-sm font-semibold text-gold-700">
            Open Support desk
          </Link>
        )}
      </section>
    </div>
  );
}

export function SecurityTab({ security, user }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="Active sessions" value={security.sessions.length} />
        <Stat label="Failed sign-ins (30 d)" value={security.failedLogins30d} tone={security.failedLogins30d ? "alert" : undefined} />
        <Stat label="IP addresses" value={security.ips.length} />
      </div>
      <section aria-label="Active sessions">
        <h3 className="mb-1.5 font-serif text-base text-cocoa-900">Active sessions</h3>
        {security.sessions.length === 0 ? (
          <Empty>Not signed in anywhere.</Empty>
        ) : (
          <ul className="divide-y divide-sand-400 rounded-md border border-sand-400">
            {security.sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <span>
                  <span className="block font-medium text-cocoa-900">{describeAgent(s.userAgent)}</span>
                  <span className="text-xs text-ink-500">
                    Signed in {formatDateTime(s.startedAt)} · expires {formatDate(s.expiresAt)}
                  </span>
                </span>
                {s.ip && (
                  <Link to={`/admin/security?tab=ip&ip=${encodeURIComponent(s.ip)}`} className="font-mono text-xs text-gold-700">
                    {s.ip}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="IP addresses">
        <h3 className="mb-1.5 font-serif text-base text-cocoa-900">Recent IP addresses</h3>
        {security.ips.length === 0 ? (
          <Empty>No IP addresses recorded yet.</Empty>
        ) : (
          <ul className="divide-y divide-sand-400 rounded-md border border-sand-400">
            {security.ips.map((i) => (
              <li key={i.ip} className="flex items-center justify-between gap-2 px-3 py-2">
                <Link to={`/admin/security?tab=ip&ip=${encodeURIComponent(i.ip)}`} className="font-mono text-xs text-gold-700">
                  {i.ip}
                </Link>
                <span className="text-xs text-ink-500">
                  {i.events} events · last {formatDateTime(i.lastSeen)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Link to={security.link} className="inline-flex items-center gap-1.5 self-start text-sm font-semibold text-gold-700">
        <ShieldAlert className="h-4 w-4" aria-hidden="true" /> Full activity for {user.name} in the Security center
      </Link>
    </div>
  );
}

export function UserPanel({ userId, onChanged }) {
  const { user: me } = useAuth();
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("overview");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api(`/api/admin/users/${userId}`)
      .then((d) => !cancelled && setData((prev) => ({ ...d, ipRules: prev?.ipRules })))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [userId, reload]);

  async function run(fn, message) {
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      if (result?.user) setData((d) => ({ ...d, user: { ...d.user, ...result.user } }));
      onChanged(result);
      toast({ message });
      return result;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  if (!data) return error ? <p className="p-5 text-danger-600">{error}</p> : <Skeleton className="m-5 h-72" />;
  const u = data.user;
  const self = u.id === me.id;
  const st = statusOf(u);
  const patch = (body, message) => run(() => api(`/api/admin/users/${u.id}`, { method: "PATCH", body }), message);
  const cartCount = data.cart.lines.length + data.cart.unavailable.length;

  return (
    <div className="flex flex-col gap-4 p-5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={ROLE_TONE[u.role]}>{ROLE_LABEL[u.role]}</StatusPill>
        <StatusPill tone={st.tone}>{st.label}</StatusPill>
        {self && <span className="text-xs text-ink-500">This is you</span>}
        <span className="ml-auto break-all text-xs text-ink-500">{u.email}</span>
      </div>
      <Link to={`/admin/users/${u.id}`} className="inline-flex min-h-[40px] items-center gap-1.5 self-start text-sm font-semibold text-gold-700">
        <ExternalLink className="h-4 w-4" aria-hidden="true" /> Open full profile
      </Link>
      <ErrorNote>{error}</ErrorNote>
      <Tabs
        label="Account details"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "overview", label: "Overview", content: <OverviewTab data={data} busy={busy} self={self} run={run} patch={patch} setData={setData} onChanged={() => setReload((n) => n + 1)} /> },
          { id: "cart", label: `Cart${cartCount ? ` (${cartCount})` : ""}`, content: <CartTab cart={data.cart} /> },
          { id: "orders", label: `Orders (${data.stats.orders})`, content: <OrdersTab orders={data.recentOrders} /> },
          { id: "addresses", label: `Addresses (${data.addresses.length})`, content: <AddressesTab addresses={data.addresses} /> },
          { id: "wishlist", label: `Wishlist (${data.wishlist.length})`, content: <WishlistTab items={data.wishlist} /> },
          { id: "support", label: "Reviews & support", content: <SupportTab reviews={data.reviews} support={data.support} /> },
          { id: "security", label: "Security", content: <SecurityTab security={data.security} user={u} /> },
        ]}
      />
    </div>
  );
}

