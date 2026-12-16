import { useState } from "react";
import { AlertTriangle, Ban, IndianRupee, Mail, Printer, RefreshCw, RotateCw, Send } from "lucide-react";
import { Field, StatusPill } from "../ui/primitives";
import { Button } from "../ui/button";
import { BoxPicker } from "./ShiprocketPanel";
import { api, downloadFile } from "../../lib/api";
import { formatDateTime } from "../../lib/orders";
import { formatPaise } from "../../lib/cn";

const BEFORE_HANDOVER = ["paid", "cod_confirmed", "processing", "packed"];

// India Post for one order: article number, label, postage, booking upload and tracking.
export function IndiaPostPanel({ order, indiaPost, boxId, setBoxId, articleNumber, setArticleNumber, onOrder }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const s = order.shipment ?? {};
  const booked = s.partner === "india_post" && Boolean(s.awb);
  const active = booked && !s.cancelledAt;
  const before = BEFORE_HANDOVER.includes(order.status);
  const base = `/api/admin/orders/${order.id}/indiapost`;
  const noCod = order.paymentMethod === "cod" && !indiaPost.cod;

  async function run(action) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await action();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  const post = (path, body = {}) => api(`${base}/${path}`, { method: "POST", body });
  const book = () =>
    run(async () => {
      const { order: updated } = await post("book", booked ? {} : { ...(boxId ? { boxId } : {}), ...(articleNumber.trim() ? { articleNumber } : {}) });
      onOrder(updated, updated.shipment?.error ? null : "Booked with India Post.");
    });
  const track = () =>
    run(async () => {
      const { order: updated, found } = await post("track");
      onOrder(updated, found ? "Tracking refreshed." : null);
      if (!found) setNote("India Post has no new event for this article in the last two days.");
    });
  const rate = () =>
    run(async () => {
      const q = await api(`${base}/rate${boxId && !booked ? `?boxId=${boxId}` : ""}`);
      setNote(`Postage ${formatPaise(q.amount)} including tax${q.chargeableWeightGrams ? `, billed as ${(q.chargeableWeightGrams / 1000).toLocaleString("en-IN")} kg` : ""}.`);
    });

  return (
    <section aria-label="India Post" className="flex flex-col gap-3 rounded-md border border-sand-400 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-serif text-base text-cocoa-900">
          <Mail className="h-4 w-4 text-gold-700" aria-hidden="true" /> Shipping · India Post {indiaPost.service}
        </h3>
        {s.cancelledAt ? <StatusPill tone="red">Cancelled</StatusPill> : s.lastStatus && <StatusPill tone="blue">{s.lastStatus}</StatusPill>}
      </div>

      {booked && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
          {[
            ["Article number", <span key="awb" className="font-mono text-xs">{s.awb}</span>],
            ["Box", s.box?.name],
            ["Weight", s.weightGrams ? `${(s.weightGrams / 1000).toLocaleString("en-IN")} kg` : null],
            ["Booked", s.bookedAt ? formatDateTime(s.bookedAt) : null],
            ["Sent to India Post", s.manifestedAt ? formatDateTime(s.manifestedAt) : indiaPost.api ? "Not yet" : "At the counter"],
            ["Last synced", s.lastSyncedAt ? formatDateTime(s.lastSyncedAt) : null],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[11px] text-ink-500">{label}</dt>
              <dd className="break-all text-cocoa-900">{value ?? "—"}</dd>
            </div>
          ))}
        </dl>
      )}

      {s.alert?.kind && booked && (
        <p role="status" className="flex items-start gap-2 rounded-md bg-danger-50 px-3 py-2 text-sm text-danger-600">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {s.alert.title} — follow up with the delivery post office.
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-md border border-danger-600/30 bg-danger-50 px-3 py-2 text-sm text-danger-600">
          {error}
        </p>
      )}
      {s.error && <p className="text-sm text-danger-600">Booking failed: {s.error}</p>}
      {note && (
        <p role="status" className="text-sm text-cocoa-900">
          {note}
        </p>
      )}

      {before && !booked && (
        <>
          {noCod && <p className="text-sm text-warn-800">India Post isn’t set up to collect cash, so this COD order needs another courier.</p>}
          <BoxPicker orderId={order.id} value={boxId} onChange={setBoxId} />
          <Field
            label={indiaPost.series ? "Article number (optional)" : "Article number"}
            value={articleNumber}
            onChange={(e) => setArticleNumber(e.target.value)}
            maxLength={20}
            autoComplete="off"
            placeholder="EK123456785IN"
            hint={indiaPost.series ? "Leave empty to use the next number of your series" : "Type or scan the barcode sticker"}
            className="max-w-md"
          />
        </>
      )}

      <div className="flex flex-wrap gap-2">
        {before && !booked && (
          <Button size="sm" variant="outline" className="bg-white" disabled={busy || noCod} onClick={book}>
            <Send className="h-4 w-4" aria-hidden="true" /> Book without packing
          </Button>
        )}
        {active && (
          <Button size="sm" variant="brown" disabled={busy} onClick={() => run(() => downloadFile(`${base}/label`, `india-post-${s.awb}.pdf`))}>
            <Printer className="h-4 w-4" aria-hidden="true" /> Download label
          </Button>
        )}
        {active && before && indiaPost.api && !s.manifestedAt && (
          <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={book}>
            <RotateCw className="h-4 w-4" aria-hidden="true" /> Send booking again
          </Button>
        )}
        {active && indiaPost.api && (
          <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={track}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh tracking
          </Button>
        )}
        {before && indiaPost.api && (
          <Button size="sm" variant="outline" className="bg-white" disabled={busy} onClick={rate}>
            <IndianRupee className="h-4 w-4" aria-hidden="true" /> Check postage
          </Button>
        )}
        {active && before && (
          <Button size="sm" variant="danger" disabled={busy} onClick={() => run(async () => onOrder((await post("cancel")).order, "India Post booking cancelled. The order itself is unchanged."))}>
            <Ban className="h-4 w-4" aria-hidden="true" /> Cancel booking
          </Button>
        )}
      </div>
      {active && !indiaPost.api && <p className="text-xs text-ink-700">Tracking isn’t automatic without an India Post contract: move the order along with the buttons above as the parcel travels.</p>}

      {booked && s.events?.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-gold-700">India Post scans ({s.events.length})</summary>
          <ol className="mt-2 flex flex-col gap-1.5 border-l border-sand-400 pl-3 text-xs">
            {[...s.events].reverse().map((e, i) => (
              <li key={`${e.at}-${i}`}>
                <span className="font-medium text-cocoa-900">{e.activity || e.status}</span>
                <span className="text-ink-500">
                  {" "}
                  · {formatDateTime(e.at)}
                  {e.location ? ` · ${e.location}` : ""}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
