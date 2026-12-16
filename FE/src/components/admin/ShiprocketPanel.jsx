import { useEffect, useState } from "react";
import { AlertTriangle, Ban, Box, CalendarClock, Check, ExternalLink, FileText, History, Printer, Receipt, RefreshCw, RotateCcw, RotateCw, Send, Truck, Undo2 } from "lucide-react";
import { Field, Skeleton, StatusPill } from "../ui/primitives";
import { Button } from "../ui/button";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/orders";
import { cn, formatPaise } from "../../lib/cn";
import { safeHref } from "../../lib/url";

const kg = (g) => (g === null || g === undefined ? "—" : `${(g / 1000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} kg`);
const boxDims = (b) => `${b.lengthCm} × ${b.breadthCm} × ${b.heightCm} cm`;

const BEFORE_PICKUP = ["paid", "cod_confirmed", "processing", "packed"];
const IN_TRANSIT = ["shipped", "out_for_delivery"];
const LOG_LABELS = {
  push: "Pushed to Shiprocket",
  update: "Details re-sent",
  awb: "Courier assigned",
  awb_cancel: "Courier released",
  pickup: "Pickup scheduled",
  label: "Label generated",
  invoice: "Invoice generated",
  cancel: "Shiprocket order cancelled",
  ndr: "NDR action",
  return: "Return booked",
  return_awb: "Return courier assigned",
  return_cancel: "Return cancelled",
};

// Box to ship in: the suggested one is pre-selected; staff can switch before booking the courier.
export function BoxPicker({ orderId, value, onChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let off = false;
    api(`/api/admin/orders/${orderId}/packaging`)
      .then((d) => {
        if (off) return;
        setData(d.packaging);
        onChange(d.packaging.suggested.box.id ?? "");
      })
      .catch((err) => !off && setError(err.message));
    return () => {
      off = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per order
  }, [orderId]);
  if (error) return <p className="text-xs text-danger-600">{error}</p>;
  if (!data) return <Skeleton className="h-11 w-full max-w-md" />;
  const s = data.suggested;
  if (data.usingFallback) {
    return (
      <p className="flex items-center gap-2 text-xs text-ink-700">
        <Box className="h-4 w-4" aria-hidden="true" /> Ships in a standard {boxDims(s.box)} carton ({kg(s.weightGrams)}).{" "}
        <a href="/admin/boxes" className="font-semibold text-gold-700">
          Set up box sizes
        </a>
      </p>
    );
  }
  const chosen = data.boxes.find((b) => b.id === value) ?? data.boxes.find((b) => b.id === s.box.id);
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex max-w-md flex-col gap-1.5 text-xs font-medium text-ink-700">
        Box
        <select value={value} onChange={(e) => onChange(e.target.value)} className="h-11 w-full rounded-md border border-sand-400 bg-white px-3 text-sm text-cocoa-900">
          {data.boxes.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} · {boxDims(b)}
              {b.id === s.box.id ? " (suggested)" : ""}
              {b.fits ? "" : " — too small"}
            </option>
          ))}
        </select>
      </label>
      {chosen && (
        <p className={cn("text-xs", chosen.fits ? "text-ink-500" : "text-danger-600")}>
          {s.units} unit{s.units === 1 ? "" : "s"} · ships at {kg(chosen.weightGrams)} · volumetric {kg(chosen.volumetricWeightGrams)} · billed as {kg(chosen.chargeableWeightGrams)}
          {chosen.fits ? "" : " · over this box’s limit"}
        </p>
      )}
    </div>
  );
}

// Progress across the forward shipment.
function Steps({ order }) {
  const s = order.shipment ?? {};
  const steps = [
    ["Pushed", Boolean(s.shipmentId)],
    ["Courier", Boolean(s.awb)],
    ["Pickup", Boolean(s.pickupScheduledAt) || IN_TRANSIT.includes(order.status) || order.status === "delivered"],
    ["Label", Boolean(s.labelUrl)],
    ["In transit", IN_TRANSIT.includes(order.status) || order.status === "delivered"],
    ["Delivered", order.status === "delivered"],
  ];
  return (
    <ol aria-label="Shipment progress" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
      {steps.map(([label, done]) => (
        <li key={label} className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset", done ? "bg-leaf-50 text-leaf-800 ring-leaf-800/20" : "bg-white text-ink-500 ring-sand-400/70")}>
          {done ? <Check className="h-3 w-3" aria-hidden="true" /> : <span className="h-1.5 w-1.5 rounded-full bg-sand-500" aria-hidden="true" />}
          {label}
          <span className="sr-only">{done ? " (done)" : " (pending)"}</span>
        </li>
      ))}
    </ol>
  );
}

function Fact({ label, children, mono }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-ink-500">{label}</dt>
      <dd className={cn("break-all text-cocoa-900", mono && "font-mono text-xs")}>{children ?? "—"}</dd>
    </div>
  );
}

function LinkButton({ href, icon: Icon, children }) {
  const url = safeHref(href);
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3 text-xs font-semibold text-gold-700 ring-1 ring-inset ring-sand-400/70 hover:bg-cream-100">
      <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {children}
    </a>
  );
}

function CourierPicker({ orderId, onAssign, busy }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let off = false;
    api(`/api/admin/orders/${orderId}/shiprocket/couriers`)
      .then((d) => !off && setData(d))
      .catch((err) => !off && setError(err.message));
    return () => {
      off = true;
    };
  }, [orderId]);
  if (error) return <p className="text-xs text-danger-600">{error}</p>;
  if (!data) return <Skeleton className="h-24" />;
  if (!data.couriers.length) return <p className="text-xs text-danger-600">No courier serves PIN {data.pincode}{data.cod ? " with Cash on Delivery" : ""}.</p>;
  return (
    <div className="rounded-md border border-sand-400 bg-white">
      <p className="border-b border-sand-400/70 px-3 py-2 text-[11px] text-ink-500">
        Couriers for PIN {data.pincode} · {kg(data.weightGrams)} · {data.cod ? "COD" : "Prepaid"} · cheapest first
      </p>
      <ul aria-label={`Couriers for PIN ${data.pincode}`} className="divide-y divide-sand-400/60">
        {data.couriers.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 text-xs">
            <span className="min-w-0 flex-1 basis-[60%] sm:basis-auto">
              <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-cocoa-900">
                {c.name}
                {c.recommended && <StatusPill tone="green" className="px-2 py-0.5 text-[10px]">Recommended</StatusPill>}
              </span>
              <span className="text-ink-500">
                {c.etaDays ? `${c.etaDays} days` : (c.etd ?? "ETA —")}
                {c.rating !== null ? ` · rated ${c.rating}` : ""}
                {c.cod ? " · COD" : ""}
              </span>
            </span>
            <span className="text-sm font-semibold tabular-nums text-cocoa-900">{formatPaise(c.rate)}</span>
            <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => onAssign(c.id)} aria-label={`Assign ${c.name}`}>
              Assign
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function nextDays(n = 7) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const d = new Date(Date.now() + i * 86400000);
    out.push([d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }), i === 0 ? "Today" : i === 1 ? "Tomorrow" : d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" })]);
  }
  return out;
}

function NdrForm({ onSubmit, busy, phone }) {
  const [action, setAction] = useState("re-attempt");
  const [v, setV] = useState({ comments: "", phone: "", address: "" });
  const bind = (k) => ({ value: v[k], onChange: (e) => setV((s) => ({ ...s, [k]: e.target.value })) });
  return (
    <form
      aria-label="Failed delivery"
      className="flex flex-col gap-3 rounded-md border border-warn-800/30 bg-warn-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ action, ...Object.fromEntries(Object.entries(v).filter(([, val]) => val.trim()).map(([k, val]) => [k, val.trim()])) });
      }}
    >
      <div className="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label="What should the courier do?">
        {[
          ["re-attempt", "Re-attempt delivery"],
          ["return", "Return to us (RTO)"],
        ].map(([id, label]) => (
          <label key={id} className="flex items-center gap-2">
            <input type="radio" name="ndr-action" className="accent-brown-700" checked={action === id} onChange={() => setAction(id)} />
            {label}
          </label>
        ))}
      </div>
      <Field label="Note for the courier" maxLength={200} placeholder="e.g. Customer available after 6 pm" {...bind("comments")} />
      {action === "re-attempt" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Alternate mobile (optional)" inputMode="numeric" maxLength={10} placeholder={phone} {...bind("phone")} />
          <Field label="Corrected address (optional)" maxLength={200} {...bind("address")} />
        </div>
      )}
      <Button type="submit" size="sm" variant={action === "return" ? "danger" : "brown"} disabled={busy} className="self-start">
        {action === "return" ? "Send back to origin" : "Request re-attempt"}
      </Button>
    </form>
  );
}

function ReturnForm({ order, onSubmit, busy }) {
  const [qty, setQty] = useState(() => Object.fromEntries(order.items.map((i) => [i.sku, i.qty])));
  const [reason, setReason] = useState("");
  const items = Object.entries(qty)
    .filter(([, q]) => q > 0)
    .map(([sku, q]) => ({ sku, qty: q }));
  return (
    <form
      aria-label="Return pickup"
      className="flex flex-col gap-3 rounded-md border border-sand-400 bg-cream-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ reason: reason.trim(), items });
      }}
    >
      <p className="text-xs text-ink-700">The courier collects these from the customer’s address and brings them to your Shiprocket pickup address.</p>
      <ul className="flex flex-col gap-2">
        {order.items.map((i) => (
          <li key={i.sku} className="flex items-center gap-3">
            {i.image?.url && <img src={i.image.url} alt="" className="h-10 w-10 rounded object-cover" />}
            <span className="min-w-0 flex-1 text-sm">
              {i.name} <span className="text-ink-500">· {i.variantLabel}</span>
            </span>
            <label className="flex items-center gap-1.5 text-xs text-ink-700">
              Qty
              <input type="number" min={0} max={i.qty} value={qty[i.sku]} onChange={(e) => setQty((q) => ({ ...q, [i.sku]: Math.max(0, Math.min(i.qty, Number(e.target.value) || 0)) }))} className="h-9 w-16 rounded-md border border-sand-400 bg-white px-2 text-sm" aria-label={`Return quantity for ${i.name}`} />
            </label>
          </li>
        ))}
      </ul>
      <Field label="Reason" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Damaged bottle, wrong item" />
      <Button type="submit" size="sm" variant="brown" disabled={busy || items.length === 0 || reason.trim().length < 3} className="self-start">
        Book return pickup
      </Button>
    </form>
  );
}

// Everything Shiprocket for one order: push, couriers & rates, AWB, pickup, documents, tracking, NDR, returns and a log.
export function ShiprocketPanel({ order, shiprocket, isAdmin, onOrder, onRetryBooking, boxId, setBoxId }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState(null); // "couriers" | "pickup" | "ndr" | "return" | "log"
  const [pickupDay, setPickupDay] = useState(() => nextDays()[1][0]);
  // An India Post parcel only uses Shiprocket for a return pickup.
  const s = order.shipment?.partner === "india_post" ? { return: order.shipment.return } : (order.shipment ?? {});
  const r = s.return;
  const id = order.id;
  const pushed = Boolean(s.shipmentId) && !s.cancelledAt;
  const before = BEFORE_PICKUP.includes(order.status);
  const transit = IN_TRANSIT.includes(order.status);

  async function run(path, { body, message, method = "POST", open } = {}) {
    setBusy(true);
    setError("");
    try {
      const out = await api(`/api/admin/orders/${id}/shiprocket/${path}`, { method, body: body ?? {} });
      onOrder(out.order, message);
      setMode(null);
      if (open && safeHref(out.url)) window.open(safeHref(out.url), "_blank", "noopener,noreferrer");
      return out;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function manifest() {
    if (safeHref(s.manifestUrl)) return window.open(safeHref(s.manifestUrl), "_blank", "noopener,noreferrer");
    setBusy(true);
    setError("");
    try {
      const { order: updated } = await api(`/api/admin/orders/${id}/manifest`, { method: "POST" });
      onOrder(updated);
      if (safeHref(updated.shipment?.manifestUrl)) window.open(safeHref(updated.shipment.manifestUrl), "_blank", "noopener,noreferrer");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
    return undefined;
  }

  const toggle = (m) => setMode((cur) => (cur === m ? null : m));
  const hasAnything = s.awb || s.shipmentId || s.error || s.events?.length || s.log?.length || r?.shipmentId;
  const relevant = shiprocket ? before || transit || order.status === "delivered" || hasAnything : hasAnything;
  if (!relevant) return null;

  return (
    <section aria-label="Shiprocket" className="flex flex-col gap-3 rounded-md border border-sand-400 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-serif text-base text-cocoa-900">
          <Truck className="h-4 w-4 text-gold-700" aria-hidden="true" /> Shipping{shiprocket ? " · Shiprocket" : ""}
        </h3>
        <span className="flex flex-wrap gap-1.5">
          {s.cancelledAt && <StatusPill tone="red">Cancelled at Shiprocket</StatusPill>}
          {s.lastStatus && <StatusPill tone="blue">{s.lastStatus}</StatusPill>}
        </span>
      </div>

      {shiprocket && <Steps order={order} />}

      {!shiprocket && !s.awb && <p className="text-xs text-ink-700">Shiprocket isn’t connected, so couriers are booked by hand (enter the AWB when marking the order shipped). Add SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD to the API to push orders from here.</p>}

      {(s.shipmentId || s.awb) && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
          <Fact label="Shiprocket order" mono>{s.shiprocketOrderId}</Fact>
          <Fact label="Shipment" mono>{s.shipmentId}</Fact>
          <Fact label="AWB" mono>{s.awb}</Fact>
          <Fact label="Courier">{s.courier}</Fact>
          <Fact label="Box">{s.box?.name ? `${s.box.name} · ${boxDims(s.box)}` : null}</Fact>
          <Fact label="Weight">{s.weightGrams ? `${kg(s.weightGrams)}${s.volumetricWeightGrams ? ` · vol. ${kg(s.volumetricWeightGrams)}` : ""}` : null}</Fact>
          <Fact label="Pickup">{s.pickupDate ?? (s.pickupScheduledAt ? formatDateTime(s.pickupScheduledAt) : null)}</Fact>
          <Fact label="Pushed">{s.pushedAt ? formatDateTime(s.pushedAt) : s.bookedAt ? formatDateTime(s.bookedAt) : null}</Fact>
          <Fact label="Last synced">{s.lastSyncedAt ? formatDateTime(s.lastSyncedAt) : null}</Fact>
        </dl>
      )}

      {s.alert?.kind && (
        <p role="status" className="flex items-start gap-2 rounded-md bg-danger-50 px-3 py-2 text-sm text-danger-600">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {s.alert.title}
            {s.alert.at ? ` · ${formatDateTime(s.alert.at)}` : ""}
            {s.alert.kind === "ndr" ? " — tell the courier what to do below." : " — follow up in Shiprocket."}
          </span>
        </p>
      )}
      {s.ndr?.action && (
        <p className="text-xs text-ink-700">
          Last NDR answer: <strong>{s.ndr.action === "re-attempt" ? "re-attempt" : "return to origin"}</strong>
          {s.ndr.comments ? ` — ${s.ndr.comments}` : ""} · {formatDateTime(s.ndr.at)}
        </p>
      )}

      {error && (
        <p role="alert" className="rounded-md border border-danger-600/30 bg-danger-50 px-3 py-2 text-sm text-danger-600">
          {error}
        </p>
      )}
      {s.warning && !s.error && <p className="text-sm text-warn-800">{s.warning}</p>}
      {s.error && <p className="text-sm text-danger-600">Booking failed: {s.error}</p>}

      {shiprocket && (
        <div className="flex flex-wrap gap-2">
          {/* Not in Shiprocket yet (or cancelled there). */}
          {before && !pushed && (
            <Button size="sm" variant="brown" disabled={busy} onClick={() => run("push", { body: boxId ? { boxId } : {}, message: "Order pushed to Shiprocket." })}>
              <Send className="h-4 w-4" aria-hidden="true" /> {s.cancelledAt ? "Push again" : "Push to Shiprocket"}
            </Button>
          )}
          {/* In Shiprocket, no courier yet. */}
          {before && pushed && !s.awb && (
            <>
              <Button size="sm" variant="brown" disabled={busy} onClick={() => run("awb", { message: "Courier assigned." })}>
                <Truck className="h-4 w-4" aria-hidden="true" /> Auto-assign courier
              </Button>
              <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => toggle("couriers")} aria-expanded={mode === "couriers"}>
                Compare couriers & rates
              </Button>
              <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => run("update", { body: boxId ? { boxId } : {}, message: "Details re-sent to Shiprocket." })}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> Re-send details
              </Button>
            </>
          )}
          {/* Courier assigned, not collected yet. */}
          {before && pushed && s.awb && (
            <>
              <Button size="sm" variant={s.pickupScheduledAt ? "outline" : "brown"} className={s.pickupScheduledAt ? "bg-white" : undefined} disabled={busy} onClick={() => toggle("pickup")} aria-expanded={mode === "pickup"}>
                <CalendarClock className="h-4 w-4" aria-hidden="true" /> {s.pickupScheduledAt ? "Reschedule pickup" : "Schedule pickup"}
              </Button>
              <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => run("awb/cancel", { message: "Courier released — pick another." })}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" /> Change courier
              </Button>
            </>
          )}
          {/* Documents. */}
          {pushed && s.awb && (
            <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => (safeHref(s.labelUrl) ? window.open(safeHref(s.labelUrl), "_blank", "noopener,noreferrer") : run("label", { message: "Label ready.", open: true }))}>
              <Printer className="h-4 w-4" aria-hidden="true" /> Label
            </Button>
          )}
          {pushed && s.awb && (
            <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={manifest}>
              <FileText className="h-4 w-4" aria-hidden="true" /> Manifest
            </Button>
          )}
          {pushed && (
            <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => (safeHref(s.invoiceUrl) ? window.open(safeHref(s.invoiceUrl), "_blank", "noopener,noreferrer") : run("invoice", { message: "Shiprocket invoice ready.", open: true }))}>
              <Receipt className="h-4 w-4" aria-hidden="true" /> Shiprocket invoice
            </Button>
          )}
          {/* Tracking & delivery problems. */}
          {s.awb && !s.cancelledAt && (
            <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => run("track", { message: "Tracking refreshed." })}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh tracking
            </Button>
          )}
          {transit && s.awb && (
            <Button size="sm" variant={s.alert?.kind === "ndr" ? "brown" : "outline"} className={s.alert?.kind === "ndr" ? undefined : "bg-white"} disabled={busy} onClick={() => toggle("ndr")} aria-expanded={mode === "ndr"}>
              <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Delivery problem (NDR)
            </Button>
          )}
          {/* Retry the automatic "Pack & book" flow. */}
          {(s.error || s.warning) && onRetryBooking && (order.status === "packed" || (transit && s.shipmentId)) && !s.cancelledAt && (
            <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={onRetryBooking}>
              <RotateCw className="h-4 w-4" aria-hidden="true" /> Retry booking
            </Button>
          )}
          {before && pushed && (
            <Button size="sm" variant="danger" disabled={busy} onClick={() => run("cancel", { message: "Cancelled in Shiprocket. The order itself is unchanged." })}>
              <Ban className="h-4 w-4" aria-hidden="true" /> Cancel in Shiprocket
            </Button>
          )}
          {/* Returns (admin). */}
          {isAdmin && order.status === "delivered" && (!r?.shipmentId || r.cancelledAt) && (
            <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => toggle("return")} aria-expanded={mode === "return"}>
              <Undo2 className="h-4 w-4" aria-hidden="true" /> Book return pickup
            </Button>
          )}
        </div>
      )}

      {shiprocket && before && !pushed && setBoxId && <BoxPicker orderId={id} value={boxId} onChange={setBoxId} />}
      {mode === "couriers" && <CourierPicker orderId={id} busy={busy} onAssign={(courierId) => run("awb", { body: { courierId }, message: "Courier assigned." })} />}
      {mode === "pickup" && (
        <form
          aria-label="Pickup"
          className="flex flex-wrap items-end gap-3 rounded-md border border-sand-400 bg-cream-50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            run("pickup", { body: { date: pickupDay }, message: "Pickup scheduled." });
          }}
        >
          <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-700">
            Pickup day
            <select value={pickupDay} onChange={(e) => setPickupDay(e.target.value)} className="h-11 rounded-md border border-sand-400 bg-white px-3 text-sm text-cocoa-900">
              {nextDays().map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" size="sm" variant="brown" disabled={busy}>
            Request pickup
          </Button>
        </form>
      )}
      {mode === "ndr" && <NdrForm busy={busy} phone={order.address?.phone} onSubmit={(body) => run("ndr", { body, message: body.action === "return" ? "Return to origin requested." : "Re-attempt requested." })} />}
      {mode === "return" && <ReturnForm order={order} busy={busy} onSubmit={(body) => run("return", { body, message: "Return pickup booked." })} />}

      <div className="flex flex-wrap gap-2">
        <LinkButton href={s.trackingUrl} icon={ExternalLink}>
          Customer tracking page
        </LinkButton>
        <LinkButton href={s.labelUrl} icon={Printer}>
          Open label
        </LinkButton>
        <LinkButton href={s.manifestUrl} icon={FileText}>
          Open manifest
        </LinkButton>
        <LinkButton href={s.invoiceUrl} icon={Receipt}>
          Open Shiprocket invoice
        </LinkButton>
      </div>

      {r?.shipmentId && (
        <div className={cn("flex flex-col gap-2 rounded-md border p-3", r.cancelledAt ? "border-sand-400 bg-panel-muted" : "border-info-800/20 bg-info-50")}>
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-cocoa-900">
            <Undo2 className="h-4 w-4" aria-hidden="true" /> Return pickup {r.cancelledAt ? "(cancelled)" : ""}
            {r.lastStatus && <StatusPill tone="blue">{r.lastStatus}</StatusPill>}
          </p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-3">
            <Fact label="Return order" mono>{r.shiprocketOrderId}</Fact>
            <Fact label="AWB" mono>{r.awb}</Fact>
            <Fact label="Courier">{r.courier}</Fact>
            <Fact label="Reason">{r.reason}</Fact>
            <Fact label="Booked">{r.createdAt ? formatDateTime(r.createdAt) : null}</Fact>
          </dl>
          {r.error && <p className="text-xs text-danger-600">Courier not assigned: {r.error}</p>}
          {!r.cancelledAt && shiprocket && (
            <div className="flex flex-wrap gap-2">
              {!r.awb && isAdmin && (
                <Button size="sm" variant="brown" disabled={busy} onClick={() => run("return/awb", { message: "Return courier assigned." })}>
                  Assign return courier
                </Button>
              )}
              {r.awb && (
                <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={() => run("return/track", { message: "Return tracking refreshed." })}>
                  <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh return tracking
                </Button>
              )}
              <LinkButton href={r.trackingUrl} icon={ExternalLink}>
                Return tracking
              </LinkButton>
              {isAdmin && (
                <Button size="sm" variant="danger" disabled={busy} onClick={() => run("return/cancel", { message: "Return pickup cancelled." })}>
                  Cancel return
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {s.events?.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-xs font-semibold text-gold-700">Courier scans ({s.events.length})</summary>
          <ol className="mt-2 flex flex-col gap-1.5 border-l border-sand-400 pl-3 text-xs">
            {[...s.events].reverse().map((e, i) => (
              <li key={`${e.at}-${i}`}>
                <span className="font-medium text-cocoa-900">{e.status}</span>
                <span className="text-ink-500">
                  {" "}
                  · {formatDateTime(e.at)}
                  {e.location ? ` · ${e.location}` : ""}
                  {e.activity && e.activity !== e.status ? ` · ${e.activity}` : ""}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
      {s.log?.length > 0 && (
        <details className="group">
          <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-gold-700">
            <History className="h-3.5 w-3.5" aria-hidden="true" /> Shiprocket activity ({s.log.length})
          </summary>
          <ol className="mt-2 flex flex-col gap-1.5 text-xs">
            {[...s.log].reverse().map((l, i) => (
              <li key={`${l.at}-${i}`} className="flex gap-2">
                <span className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", l.ok ? "bg-leaf-800" : "bg-danger-600")} aria-hidden="true" />
                <span>
                  <span className="font-medium text-cocoa-900">{LOG_LABELS[l.action] ?? l.action}</span>
                  {!l.ok && <span className="text-danger-600"> · failed</span>}
                  <span className="text-ink-500"> · {formatDateTime(l.at)}</span>
                  {l.note && <span className="block break-all text-ink-700">{l.note}</span>}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
