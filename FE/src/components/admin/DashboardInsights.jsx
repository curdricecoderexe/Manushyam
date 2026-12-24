import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";
import { Panel } from "./AdminPage";
import { Change, ShareRow } from "./analyticsParts";
import { ColumnChart } from "./ColumnChart";
import { AreaTrend, Donut, Funnel, Heatmap, RateMeter } from "./insightCharts";
import { Skeleton } from "../ui/primitives";
import { api } from "../../lib/api";
import { formatPaise } from "../../lib/cn";

const day = (iso, opts) => new Date(`${iso}T00:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", ...opts });
const STAGES = { placed: "Placed", confirmed: "Confirmed", shipped: "Shipped", delivered: "Delivered" };
const compactPaise = (p) => {
  const r = p / 100;
  if (r >= 1e7) return `₹${(r / 1e7).toFixed(1)}Cr`;
  if (r >= 1e5) return `₹${(r / 1e5).toFixed(1)}L`;
  if (r >= 1e3) return `₹${(r / 1e3).toFixed(r >= 1e4 ? 0 : 1)}k`;
  return `₹${Math.round(r)}`;
};

function Kpi({ label, value, change }) {
  return (
    <li className="flex flex-col gap-1 rounded-2xl border border-sand-400/70 bg-panel p-4">
      <span className="text-xs font-medium uppercase tracking-[0.12em] text-ink-500">{label}</span>
      <span className="text-2xl font-semibold tabular-nums text-cocoa-900">{value}</span>
      <span className="text-xs text-ink-500">{change}</span>
    </li>
  );
}

// Admin dashboard: the last 30 days in charts (sales report + order-timing, geography and funnel insights).
export function DashboardInsights() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    Promise.all([api("/api/admin/analytics/sales"), api("/api/admin/analytics/insights")])
      .then(([sales, insights]) => !cancelled && setData({ sales, insights }))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) return <p className="text-sm text-danger-600">Insights couldn’t load: {error}</p>;
  if (!data)
    return (
      <div className="grid gap-6 xl:grid-cols-3">
        <Skeleton className="h-72 rounded-2xl xl:col-span-2" />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
    );

  const { sales, insights } = data;
  const { kpis, previous, range } = sales;
  const days = range.days;
  const trend = sales.trend.map((t) => ({ key: t.key, label: day(t.key, { day: "numeric", month: "short" }), fullLabel: day(t.key, { weekday: "short", day: "numeric", month: "short" }), value: t.revenue, orders: t.orders }));
  const paymentName = { razorpay: "Online (Razorpay)", cod: "Cash on Delivery" };
  const stateTotal = insights.states.reduce((s, r) => s + r.revenue, 0);
  const productTotal = sales.topProducts.reduce((s, r) => s + r.revenue, 0);

  return (
    <section aria-labelledby="insights-title" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="insights-title" className="text-xl text-cocoa-900">
            Insights
          </h2>
          <p className="text-sm text-ink-500">
            Last {days} days · {day(range.from, { day: "numeric", month: "short" })} – {day(range.to, { day: "numeric", month: "short" })} · confirmed orders, India time
          </p>
        </div>
        <Link to="/admin/analytics" className="inline-flex items-center gap-1.5 text-sm font-semibold text-gold-700">
          Full sales report <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>

      <ul className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Key figures">
        <Kpi label="Revenue" value={formatPaise(kpis.revenue)} change={<Change now={kpis.revenue} before={previous.revenue} days={days} />} />
        <Kpi label="Orders" value={kpis.orders.toLocaleString("en-IN")} change={<Change now={kpis.orders} before={previous.orders} days={days} empty="No orders" />} />
        <Kpi label="Avg. order value" value={formatPaise(kpis.aov)} change={<Change now={kpis.aov} before={previous.aov} days={days} />} />
        <Kpi label="Customers" value={kpis.customers.toLocaleString("en-IN")} change={<Change now={kpis.customers} before={previous.customers} days={days} empty="No customers" />} />
      </ul>

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel>
          <div className="p-5">
            <AreaTrend title="Revenue per day" subtitle="Net of cancellations and refunds" data={trend} format={compactPaise} emptyText="No sales in this period yet." />
          </div>
        </Panel>
        <Panel>
          <div className="p-5">
            <ColumnChart title="Orders per day" data={trend.map((t) => ({ key: t.key, label: t.label, fullLabel: t.fullLabel, value: t.orders }))} height={220} />
          </div>
        </Panel>
      </div>

      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-4">
        <Panel>
          <div className="p-5">
            <Donut title="Payment mix" subtitle="Revenue by payment method" format={compactPaise} parts={["razorpay", "cod"].map((m) => ({ name: paymentName[m], value: sales.payments.find((p) => p.method === m)?.revenue ?? 0 }))} />
          </div>
        </Panel>
        <Panel>
          <div className="p-5">
            <Donut
              title="New vs returning"
              subtitle="Customers in this period"
              centerLabel="Customers"
              parts={[
                { name: "New", value: sales.customers.new.customers },
                { name: "Returning", value: sales.customers.returning.customers },
              ]}
            />
          </div>
        </Panel>
        <Panel>
          <div className="p-5">
            <Funnel title="Order funnel" subtitle="Orders placed in this period" stages={insights.funnel.map((s) => ({ label: STAGES[s.stage], count: s.count }))} />
          </div>
        </Panel>
        <Panel>
          <div className="p-5">
            <RateMeter title="Return to origin (RTO)" subtitle="Of parcels that reached an outcome" rate={sales.rto.rate} detail={`${sales.rto.rto} RTO (${sales.rto.codRto} COD) · ${sales.rto.delivered} delivered`} />
          </div>
        </Panel>
      </div>

      <Panel>
        <div className="p-5">
          <Heatmap title="When orders come in" subtitle="Confirmed orders by weekday and hour, India time." grid={insights.heatmap} />
        </div>
      </Panel>

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel title="Top states">
          {insights.states.length ? (
            <ul className="flex flex-col gap-4 p-5">
              {insights.states.map((s) => (
                <ShareRow key={s.state} name={s.state} value={s.revenue} total={stateTotal} detail={`${s.orders} order${s.orders === 1 ? "" : "s"}`} />
              ))}
            </ul>
          ) : (
            <p className="p-5 text-sm text-ink-500">No orders in this period yet.</p>
          )}
        </Panel>
        <Panel title="Top products">
          {sales.topProducts.length ? (
            <ul className="flex flex-col gap-4 p-5">
              {sales.topProducts.slice(0, 6).map((p) => (
                <ShareRow key={`${p.sku}`} name={`${p.name}${p.variant ? ` · ${p.variant}` : ""}`} value={p.revenue} total={productTotal} detail={`${p.qty} sold · ${p.orders} order${p.orders === 1 ? "" : "s"}`} />
              ))}
            </ul>
          ) : (
            <p className="p-5 text-sm text-ink-500">No sales in this period yet.</p>
          )}
        </Panel>
      </div>
    </section>
  );
}
