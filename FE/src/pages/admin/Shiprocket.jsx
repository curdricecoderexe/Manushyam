import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ExternalLink, RefreshCw, Wallet } from "lucide-react";
import { AdminPage, Panel } from "../../components/admin/AdminPage";
import { DataTable, ErrorNote, Pager, SearchInput } from "../../components/admin/controls";
import { Skeleton, StatusPill } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { useAuth } from "../../auth/context";
import { useUrlParams } from "../../lib/admin";
import { api } from "../../lib/api";
import { cn, formatPaise } from "../../lib/cn";
import { STATUS_LABELS, STATUS_TONES, formatDate, formatDateTime } from "../../lib/orders";

const GROUPS = [
  ["all", "All"],
  ["awaiting_pickup", "Awaiting pickup"],
  ["in_transit", "In transit"],
  ["delivered", "Delivered"],
  ["rto", "RTO"],
  ["issue", "Needs attention"],
];
// Below this the next few AWBs may fail to book (Shiprocket deducts the charge when an AWB is assigned).
const LOW_BALANCE = 50000;

function WalletCard() {
  const [wallet, setWallet] = useState(null);
  const [busy, setBusy] = useState(false);
  const fetchWallet = useCallback(
    () =>
      api("/api/admin/shiprocket/wallet")
        .then(setWallet)
        .catch((err) => setWallet({ configured: true, error: err.message })),
    []
  );
  useEffect(() => {
    fetchWallet();
  }, [fetchWallet]);
  const load = () => {
    setBusy(true);
    fetchWallet().finally(() => setBusy(false));
  };

  const low = wallet?.balance != null && wallet.balance < LOW_BALANCE;
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-5 p-5">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-cream-200 text-gold-700">
          <Wallet className="h-6 w-6" aria-hidden="true" />
        </span>
        <div className="flex min-w-[200px] flex-1 flex-col gap-0.5">
          <span className="text-xs font-medium uppercase tracking-[0.12em] text-ink-500">Shiprocket wallet</span>
          {!wallet ? (
            <Skeleton className="h-8 w-40" />
          ) : !wallet.configured ? (
            <span className="text-sm text-ink-700">Shiprocket isn’t connected. Add the Shiprocket API user in Settings → Shipping integrations.</span>
          ) : wallet.error ? (
            <span className="text-sm text-danger-600">Couldn’t read the balance: {wallet.error}</span>
          ) : (
            <>
              <span className="flex items-baseline gap-3">
                <span className="text-3xl font-semibold tabular-nums text-cocoa-900">{formatPaise(wallet.balance)}</span>
                {low ? <StatusPill tone="amber">Low balance</StatusPill> : <StatusPill tone="green">OK</StatusPill>}
              </span>
              <span className="text-xs text-ink-500">
                Shipping charges are taken from this wallet when a courier is assigned. Updated {formatDateTime(wallet.fetchedAt)}.
              </span>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={load} disabled={busy} className="gap-1.5 bg-white">
            <RefreshCw className={cn("h-4 w-4", busy && "animate-spin")} aria-hidden="true" /> Refresh
          </Button>
          {wallet?.rechargeUrl && (
            <a href={wallet.rechargeUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-brown-700 px-4 text-sm font-semibold text-white hover:bg-brown-800 hover:text-white">
              Recharge wallet <ExternalLink className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only">(opens Shiprocket in a new tab)</span>
            </a>
          )}
        </div>
      </div>
    </Panel>
  );
}

export default function Shiprocket() {
  const { user } = useAuth();
  const { get, setParam } = useUrlParams();
  const status = get("status", "all");
  const q = get("q");
  const page = Number(get("page", "1"));
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ status, page: String(page), ...(q ? { q } : {}) });
    api(`/api/admin/shiprocket/shipments?${qs}`)
      .then((d) => !cancelled && (setData(d), setError("")))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [status, q, page]);

  return (
    <AdminPage title="Shiprocket" subtitle="Wallet, shipments and courier status">
      {user.role === "admin" && <WalletCard />}

      <div className="flex flex-col gap-3">
        <div role="tablist" aria-label="Shipment status" className="flex flex-wrap gap-2">
          {GROUPS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={status === key}
              onClick={() => setParam("status", key === "all" ? "" : key)}
              className={cn("inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium ring-1 ring-inset transition-colors", status === key ? "bg-brown-700 text-white ring-brown-700" : "bg-white text-cocoa-900 ring-sand-400 hover:bg-cream-100")}
            >
              {label}
              {data?.counts && <span className={cn("rounded-full px-1.5 text-xs tabular-nums", status === key ? "bg-white/20" : "bg-cream-200 text-ink-700")}>{data.counts[key] ?? 0}</span>}
            </button>
          ))}
        </div>
        <SearchInput id="sr-search" label="Search by order number or AWB" value={q} onCommit={(v) => setParam("q", v)} placeholder="Search order number or AWB…" className="sm:max-w-md" />
      </div>

      <ErrorNote>{error}</ErrorNote>
      <Panel>
        {!data ? (
          <Skeleton className="m-5 h-64" />
        ) : data.shipments.length === 0 ? (
          <p className="p-8 text-center text-ink-500">No Shiprocket shipments match.</p>
        ) : (
          <DataTable caption="Shiprocket shipments" head={["Order", "Products", "Ship to", "Courier & AWB", "Status", ""]} minWidth={980}>
            {data.shipments.map((s) => (
              <tr key={s.id} className="border-b border-sand-400/60 align-top last:border-0">
                <td className="px-3 py-3.5 pl-5">
                  <Link to={`/admin/orders?q=${s.orderNumber}`} className="font-semibold text-gold-700">
                    {s.orderNumber}
                  </Link>
                  <span className="block text-xs text-ink-500">{formatDate(s.createdAt)}</span>
                  <span className="block text-xs text-ink-500">
                    {formatPaise(s.total)} · {s.paymentMethod === "cod" ? "COD" : "Prepaid"}
                  </span>
                </td>
                <td className="px-3 py-3.5">
                  <ul className="flex flex-col gap-1">
                    {s.items.map((i) => (
                      <li key={`${i.sku}-${i.variant}`} className="text-cocoa-900">
                        {i.name}
                        {i.variant && <span className="text-ink-500"> · {i.variant}</span>} <span className="tabular-nums text-ink-500">× {i.qty}</span>
                      </li>
                    ))}
                  </ul>
                  {(s.shipment.box || s.shipment.weightGrams) && (
                    <span className="mt-1 block text-xs text-ink-500">
                      {[s.shipment.box, s.shipment.weightGrams && `${(s.shipment.weightGrams / 1000).toFixed(2)} kg`].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </td>
                <td className="px-3 py-3.5">
                  <span className="block text-cocoa-900">{s.customer}</span>
                  <span className="block text-xs text-ink-500">
                    {s.destination.city}, {s.destination.state} {s.destination.pincode}
                  </span>
                </td>
                <td className="px-3 py-3.5">
                  <span className="block text-cocoa-900">{s.shipment.courier ?? "Not assigned"}</span>
                  {s.shipment.awb && <span className="block font-mono text-xs text-ink-700">{s.shipment.awb}</span>}
                  {s.shipment.pickupDate && <span className="block text-xs text-ink-500">Pickup {s.shipment.pickupDate}</span>}
                </td>
                <td className="px-3 py-3.5">
                  <StatusPill tone={STATUS_TONES[s.status]}>{STATUS_LABELS[s.status] ?? s.status}</StatusPill>
                  {s.shipment.lastStatus && <span className="mt-1 block text-xs text-ink-500">Courier: {s.shipment.lastStatus}</span>}
                  {(s.shipment.alert || s.shipment.error) && <span className="mt-1 block text-xs font-medium text-danger-600">{s.shipment.alert ?? s.shipment.error}</span>}
                </td>
                <td className="px-3 py-3.5 pr-5 text-right">
                  {s.shipment.trackingUrl && (
                    <a href={s.shipment.trackingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-semibold text-gold-700">
                      Track <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </Panel>
      {data && <Pager page={data.page} pages={data.pages} onPage={(p) => setParam("page", String(p))} />}
    </AdminPage>
  );
}
