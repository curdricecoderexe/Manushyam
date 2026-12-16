import { useEffect, useState } from "react";
import { CircleAlert, CircleCheck, OctagonX, TriangleAlert, Minus, Plus, ClipboardCheck } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { Field, StatusPill } from "../ui/primitives";
import { Button } from "../ui/button";
import { DataTable, ErrorNote, FilterSelect, Pager } from "./controls";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { stockLevel } from "../../lib/productForm";

const LEVELS = {
  healthy: { label: "In stock", tone: "green", Icon: CircleCheck },
  low: { label: "Low", tone: "amber", Icon: TriangleAlert },
  critical: { label: "Critical", tone: "amber", Icon: CircleAlert },
  out: { label: "Out of stock", tone: "red", Icon: OctagonX },
};

const REASON_LABELS = {
  initial: "Opening stock",
  restock: "Restock",
  sale: "Sale",
  cancellation: "Order cancelled",
  return: "Customer return",
  damage: "Damaged",
  loss: "Lost / shrinkage",
  correction: "Correction",
  transfer: "Transfer",
};

// Status always carries an icon and a label, never colour alone.
export function StockLevelPill({ stock, lowStockThreshold, className }) {
  const { label, tone, Icon } = LEVELS[stockLevel(stock, lowStockThreshold)];
  return (
    <StatusPill tone={tone} className={cn("gap-1", className)}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {label}
    </StatusPill>
  );
}

const MODES = [
  { id: "add", label: "Add", Icon: Plus, reasons: ["restock", "return", "transfer", "correction"] },
  { id: "remove", label: "Remove", Icon: Minus, reasons: ["damage", "loss", "transfer", "correction"] },
  { id: "count", label: "Stock-take", Icon: ClipboardCheck, reasons: ["correction"] },
];

// Records a stock change for one saved variant through the stock endpoint (atomic, logged).
export function AdjustStockDialog({ productId, variant, onClose, onAdjusted }) {
  const [mode, setMode] = useState("add");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("restock");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const current = Number(variant?.stock) || 0;
  const n = Number(qty);
  const validQty = qty !== "" && Number.isInteger(n) && (mode === "count" ? n >= 0 : n > 0) && n <= 1000000;
  const next = !validQty ? null : mode === "add" ? current + n : mode === "remove" ? current - n : n;
  const tooMany = next !== null && next < 0;

  function pickMode(id) {
    setMode(id);
    setReason(MODES.find((m) => m.id === id).reasons[0]);
    setError("");
  }

  async function submit(e) {
    e.preventDefault();
    if (!validQty) return setError(mode === "count" ? "Enter the counted units (0 or more)." : "Enter how many units (1 or more).");
    if (tooMany) return setError(`Only ${current} in stock.`);
    setBusy(true);
    setError("");
    try {
      const body = { sku: variant.sku, reason, ...(note.trim() ? { note: note.trim() } : {}), ...(mode === "count" ? { stock: n } : { delta: mode === "add" ? n : -n }) };
      const res = await api(`/api/admin/products/${productId}/stock`, { method: "PATCH", body });
      onAdjusted(res.product, res.change);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
    return undefined;
  }

  const modeInfo = MODES.find((m) => m.id === mode);
  return (
    <Dialog open={Boolean(variant)} onClose={onClose} title={`Adjust stock · ${variant?.sku ?? ""}`} side="right" className="admin-scope">
      <form onSubmit={submit} className="flex flex-col gap-5 p-5" aria-label="Adjust stock" noValidate>
        <div role="group" aria-label="Change type" className="grid grid-cols-3 gap-1 rounded-lg bg-panel-sunken p-1">
          {MODES.map(({ id, label, Icon }) => (
            <button key={id} type="button" aria-pressed={mode === id} onClick={() => pickMode(id)} className={cn("inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-md px-2 text-sm font-semibold", mode === id ? "bg-white text-cocoa-900 shadow-sm" : "text-ink-500")}>
              <Icon className="h-4 w-4" aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        <Field label={mode === "count" ? "Counted units" : "Units"} type="number" inputMode="numeric" min="0" step="1" value={qty} onChange={(e) => setQty(e.target.value)} required />
        <Field as="select" label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} disabled={modeInfo.reasons.length === 1}>
          {modeInfo.reasons.map((r) => (
            <option key={r} value={r}>
              {REASON_LABELS[r]}
            </option>
          ))}
        </Field>
        <Field label="Note" maxLength={300} placeholder="e.g. PO-118, batch 24B" value={note} onChange={(e) => setNote(e.target.value)} hint="Optional · saved in the stock history" />
        <dl className="grid grid-cols-2 gap-3 rounded-lg border border-sand-400 bg-panel-muted p-4 text-sm">
          <div>
            <dt className="text-ink-500">On hand now</dt>
            <dd className="text-xl tabular-nums text-cocoa-900">{current}</dd>
          </div>
          <div>
            <dt className="text-ink-500">After this change</dt>
            <dd className={cn("text-xl tabular-nums", tooMany ? "text-danger-600" : "text-cocoa-900")}>{next ?? "—"}</dd>
          </div>
        </dl>
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="brown" disabled={busy}>
            {busy ? "Saving…" : "Save adjustment"}
          </Button>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const dateFmt = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

// The product's stock ledger, newest first. `version` changes after each adjustment to refetch.
export function StockHistory({ productId, skus, version }) {
  const [sku, setSku] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ page: String(page), ...(sku ? { sku } : {}) });
    api(`/api/admin/products/${productId}/movements?${qs}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError("");
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [productId, sku, page, version]);

  return (
    <div className="flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FilterSelect
          label="Variant"
          value={sku}
          onChange={(v) => {
            setSku(v);
            setPage(1);
          }}
          options={[["", "All variants"], ...skus.map((s) => [s, s])]}
        />
        {data && (
          <p className="text-xs text-ink-500">
            {data.total} {data.total === 1 ? "entry" : "entries"}
          </p>
        )}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {data && data.movements.length === 0 && <p className="text-sm text-ink-500">No stock changes recorded yet.</p>}
      {data && data.movements.length > 0 && (
        <DataTable caption="Stock history" head={["When", "SKU", "Reason", { label: "Change", className: "text-right" }, { label: "On hand", className: "text-right" }, "By / note"]} minWidth={640}>
          {data.movements.map((m) => (
            <tr key={m.id} className="border-t border-sand-400 align-top">
              <td className="whitespace-nowrap px-4 py-3 text-ink-700">{dateFmt.format(new Date(m.createdAt))}</td>
              <td className="px-4 py-3 font-mono text-xs">{m.sku}</td>
              <td className="px-4 py-3">
                {REASON_LABELS[m.reason] ?? m.reason}
                {m.orderNumber && <span className="block text-xs text-ink-500">{m.orderNumber}</span>}
              </td>
              <td className={cn("px-4 py-3 text-right font-semibold tabular-nums", m.delta < 0 ? "text-danger-600" : "text-cocoa-900")}>{m.delta > 0 ? `+${m.delta}` : `−${Math.abs(m.delta)}`}</td>
              <td className="px-4 py-3 text-right tabular-nums">{m.stockAfter ?? "—"}</td>
              <td className="max-w-[220px] px-4 py-3 text-xs text-ink-700">
                <span className="block truncate">{m.byEmail ?? (m.source === "customer" ? "Customer order" : "System")}</span>
                {m.note && <span className="block text-ink-500">{m.note}</span>}
              </td>
            </tr>
          ))}
        </DataTable>
      )}
      {data && data.pages > 1 && <Pager page={page} pages={data.pages} onPage={setPage} />}
    </div>
  );
}
