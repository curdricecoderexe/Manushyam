import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { AdminPage, Panel } from "../../components/admin/AdminPage";
import { DataTable, ErrorNote } from "../../components/admin/controls";
import { Skeleton, StatusPill } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { useUrlParams } from "../../lib/admin";
import { api } from "../../lib/api";
import { cn, formatPaise } from "../../lib/cn";
import { formatDateTime } from "../../lib/orders";

const TABS = [
  ["payments", "Payments"],
  ["refunds", "Refunds"],
  ["settlements", "Settlements"],
];
const TONES = { captured: "green", processed: "green", authorized: "blue", created: "grey", pending: "amber", failed: "red", refunded: "purple" };
const istToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const daysAgo = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - n * 86400000));
const METHOD = { card: "Card", upi: "UPI", netbanking: "Net banking", wallet: "Wallet", emi: "EMI", paylater: "Pay later" };

function OrderLink({ item }) {
  if (!item.orderNumber) return <span className="text-ink-500">—</span>;
  return item.inStore ? (
    <Link to={`/admin/orders?q=${item.orderNumber}`} className="font-semibold text-gold-700">
      {item.orderNumber}
    </Link>
  ) : (
    <span className="text-ink-700">{item.orderNumber}</span>
  );
}

function Summary({ type, items }) {
  const sum = (f) => items.reduce((s, i) => s + (f(i) ?? 0), 0);
  const cards =
    type === "payments"
      ? [
          ["Captured", formatPaise(sum((i) => (i.status === "captured" ? i.amount : 0)))],
          ["Razorpay fees + GST", formatPaise(sum((i) => i.fee))],
          ["Refunded", formatPaise(sum((i) => i.amountRefunded))],
          ["Failed attempts", String(items.filter((i) => i.status === "failed").length)],
        ]
      : type === "refunds"
        ? [
            ["Refunded", formatPaise(sum((i) => i.amount))],
            ["Processed", String(items.filter((i) => i.status === "processed").length)],
            ["Pending", String(items.filter((i) => i.status === "pending").length)],
          ]
        : [
            ["Settled to bank", formatPaise(sum((i) => i.amount))],
            ["Fees", formatPaise(sum((i) => i.fees))],
            ["GST on fees", formatPaise(sum((i) => i.tax))],
          ];
  return (
    <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="On this page">
      {cards.map(([label, value]) => (
        <li key={label} className="flex flex-col gap-1 rounded-2xl border border-sand-400/70 bg-panel p-4">
          <span className="text-xs font-medium uppercase tracking-[0.12em] text-ink-500">{label}</span>
          <span className="text-xl font-semibold tabular-nums text-cocoa-900">{value}</span>
        </li>
      ))}
    </ul>
  );
}

function Rows({ type, items }) {
  if (type === "payments")
    return (
      <DataTable caption="Razorpay payments" head={["Date", "Payment", "Order", "Method", "Customer", { label: "Amount", className: "text-right" }, "Status"]} minWidth={980}>
        {items.map((p) => (
          <tr key={p.id} className="border-b border-sand-400/60 align-top last:border-0">
            <td className="whitespace-nowrap px-3 py-3 pl-5 text-ink-700">{formatDateTime(p.createdAt)}</td>
            <td className="px-3 py-3 font-mono text-xs text-cocoa-900">{p.id}</td>
            <td className="px-3 py-3">
              <OrderLink item={p} />
            </td>
            <td className="px-3 py-3">
              <span className="block text-cocoa-900">{METHOD[p.method] ?? p.method ?? "—"}</span>
              {p.detail && <span className="block text-xs text-ink-500">{p.detail}</span>}
            </td>
            <td className="px-3 py-3">
              <span className="block break-all text-cocoa-900">{p.email ?? "—"}</span>
              {p.contact && <span className="block text-xs text-ink-500">{p.contact}</span>}
            </td>
            <td className="px-3 py-3 text-right tabular-nums">
              <span className="block font-semibold text-cocoa-900">{formatPaise(p.amount)}</span>
              {p.fee != null && <span className="block text-xs text-ink-500">Fee {formatPaise(p.fee)}</span>}
              {p.amountRefunded > 0 && <span className="block text-xs text-ink-500">Refunded {formatPaise(p.amountRefunded)}</span>}
            </td>
            <td className="px-3 py-3 pr-5">
              <StatusPill tone={TONES[p.status] ?? "grey"}>{p.status}</StatusPill>
              {p.error && <span className="mt-1 block max-w-[200px] text-xs text-danger-600">{p.error}</span>}
            </td>
          </tr>
        ))}
      </DataTable>
    );
  if (type === "refunds")
    return (
      <DataTable caption="Razorpay refunds" head={["Date", "Refund", "Payment", "Order", "Reason", { label: "Amount", className: "text-right" }, "Status"]} minWidth={900}>
        {items.map((r) => (
          <tr key={r.id} className="border-b border-sand-400/60 align-top last:border-0">
            <td className="whitespace-nowrap px-3 py-3 pl-5 text-ink-700">{formatDateTime(r.createdAt)}</td>
            <td className="px-3 py-3 font-mono text-xs text-cocoa-900">{r.id}</td>
            <td className="px-3 py-3 font-mono text-xs text-ink-700">{r.paymentId}</td>
            <td className="px-3 py-3">
              <OrderLink item={r} />
            </td>
            <td className="px-3 py-3 text-ink-700">{r.reason ?? "—"}</td>
            <td className="px-3 py-3 text-right font-semibold tabular-nums text-cocoa-900">{formatPaise(r.amount)}</td>
            <td className="px-3 py-3 pr-5">
              <StatusPill tone={TONES[r.status] ?? "grey"}>{r.status}</StatusPill>
              {r.speed && <span className="mt-1 block text-xs text-ink-500">{r.speed}</span>}
            </td>
          </tr>
        ))}
      </DataTable>
    );
  return (
    <DataTable caption="Razorpay settlements" head={["Date", "Settlement", "UTR", { label: "Fees", className: "text-right" }, { label: "Amount", className: "text-right" }, "Status"]} minWidth={820}>
      {items.map((s) => (
        <tr key={s.id} className="border-b border-sand-400/60 align-top last:border-0">
          <td className="whitespace-nowrap px-3 py-3 pl-5 text-ink-700">{formatDateTime(s.createdAt)}</td>
          <td className="px-3 py-3 font-mono text-xs text-cocoa-900">{s.id}</td>
          <td className="px-3 py-3 font-mono text-xs text-ink-700">{s.utr ?? "—"}</td>
          <td className="px-3 py-3 text-right tabular-nums text-ink-700">{formatPaise(s.fees + s.tax)}</td>
          <td className="px-3 py-3 text-right font-semibold tabular-nums text-cocoa-900">{formatPaise(s.amount)}</td>
          <td className="px-3 py-3 pr-5">
            <StatusPill tone={TONES[s.status] ?? "grey"}>{s.status}</StatusPill>
          </td>
        </tr>
      ))}
    </DataTable>
  );
}

export default function Razorpay() {
  const { get, setParam, setParamsMany } = useUrlParams();
  const type = get("type", "payments");
  const from = get("from", daysAgo(29));
  const to = get("to", istToday());
  const page = Number(get("page", "1"));
  const [result, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ type, from, to, page: String(page) });
    api(`/api/admin/razorpay/transactions?${qs}`)
      .then((d) => !cancelled && (setData({ ...d, key: qs.toString() }), setError("")))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [type, from, to, page]);

  // Stale results (from the previous tab or range) aren't shown while the next page loads.
  const current = new URLSearchParams({ type, from, to, page: String(page) }).toString();
  const data = result?.key === current ? result : null;
  const setRange = (key, value) => setParamsMany({ [key]: value });
  return (
    <AdminPage title="Razorpay" subtitle={data?.mode ? `Transaction history · ${data.mode === "live" ? "Live" : "Test"} mode` : "Transaction history"}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div role="tablist" aria-label="Transaction type" className="flex gap-1 rounded-full bg-panel-sunken p-1">
          {TABS.map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={type === key} onClick={() => setParam("type", key === "payments" ? "" : key)} className={cn("rounded-full px-4 py-1.5 text-sm font-semibold transition-colors", type === key ? "bg-white text-cocoa-900 shadow-sm" : "text-ink-700 hover:text-cocoa-900")}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-700">
            From
            <input type="date" value={from} max={to} onChange={(e) => e.target.value && setRange("from", e.target.value)} className="h-11 rounded-md border border-sand-400 bg-white px-3 text-sm text-cocoa-900" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-700">
            To
            <input type="date" value={to} min={from} max={istToday()} onChange={(e) => e.target.value && setRange("to", e.target.value)} className="h-11 rounded-md border border-sand-400 bg-white px-3 text-sm text-cocoa-900" />
          </label>
        </div>
      </div>

      <ErrorNote>{error}</ErrorNote>
      {data && !data.configured ? (
        <Panel>
          <p className="p-8 text-center text-ink-700">Razorpay isn’t connected. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to the server’s environment settings and restart it to see transactions here.</p>
        </Panel>
      ) : (
        <>
          {data && data.items.length > 0 && <Summary type={type} items={data.items} />}
          <Panel>
            {!data && !error ? (
              <Skeleton className="m-5 h-64" />
            ) : data?.items.length === 0 ? (
              <p className="p-8 text-center text-ink-500">No {type} in this date range.</p>
            ) : (
              data && <Rows type={type} items={data.items} />
            )}
          </Panel>
          {data && (page > 1 || data.hasMore) && (
            <div className="flex items-center justify-center gap-3">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setParam("page", String(page - 1))} className="gap-1.5 bg-white pl-3">
                <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Newer
              </Button>
              <span className="rounded-full bg-white px-3 py-1.5 text-xs font-medium tabular-nums text-ink-700 ring-1 ring-inset ring-sand-400/70">Page {page}</span>
              <Button size="sm" variant="outline" disabled={!data.hasMore} onClick={() => setParam("page", String(page + 1))} className="gap-1.5 bg-white pr-3">
                Older <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          )}
          <p className="text-xs text-ink-500">Figures in the summary cover the transactions on this page. Amounts come straight from Razorpay.</p>
        </>
      )}
    </AdminPage>
  );
}
