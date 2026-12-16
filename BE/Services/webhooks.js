const { Order, WebhookEvent } = require("../Models/Order");
const orders = require("./orders");
const { parseDate } = require("./shiprocket");
const { notifyStaff } = require("./notifications");
const { logger } = require("../Utils/logger");

// Webhook inbox. A verified delivery is recorded first (status "processing"), then applied:
//  - within SYNC_BUDGET_MS the provider gets the real outcome (a failure → 500, so it redelivers);
//  - after that it gets 200 "queued" (Razorpay times out at 5 s) and the work carries on in the
//    background — if it then fails, the event is "failed" and /api/cron/webhooks-retry picks it up.
// Failed events are retried with exponential backoff; a provider redelivery or an admin replay can
// reclaim them at any time. An event left "processing" by a crashed process is reclaimed after
// STALE_LOCK_MS. Each handler is idempotent, so applying an event twice is harmless.
const SYNC_BUDGET_MS = 4000;
const STALE_LOCK_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 12;
const backoffMs = (attempts) => Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 6 * 3600 * 1000);

// --- Minimal payload (enough to replay; no customer email / phone / card / bank details) ---------

const PAYMENT_KEYS = ["id", "order_id", "amount", "currency", "status", "method", "captured", "amount_refunded", "refund_status", "error_code", "error_description", "error_reason", "error_source", "error_step", "created_at"];
const REFUND_KEYS = ["id", "payment_id", "amount", "currency", "status", "speed_processed", "error_description", "created_at"];
const DISPUTE_KEYS = ["id", "payment_id", "amount", "currency", "amount_deducted", "reason_code", "reason_description", "respond_by", "status", "phase", "created_at"];
const ORDER_KEYS = ["id", "amount", "amount_paid", "status", "receipt"];

function pick(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  const out = {};
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "string" ? v.slice(0, 300) : v;
  }
  return out;
}

function minimiseRazorpay(event) {
  const p = event?.payload ?? {};
  const payload = {};
  const payment = pick(p.payment?.entity, PAYMENT_KEYS);
  const refund = pick(p.refund?.entity, REFUND_KEYS);
  const dispute = pick(p.dispute?.entity, DISPUTE_KEYS);
  const order = pick(p.order?.entity, ORDER_KEYS);
  if (refund && p.refund?.entity?.status_details?.description) refund.error_description ??= String(p.refund.entity.status_details.description).slice(0, 300);
  if (payment) payload.payment = { entity: payment };
  if (refund) payload.refund = { entity: refund };
  if (dispute) payload.dispute = { entity: dispute };
  if (order) payload.order = { entity: order };
  const refs = [payment?.id, payment?.order_id, refund?.id, refund?.payment_id, dispute?.id, dispute?.payment_id, order?.id].filter((v) => typeof v === "string" && v);
  return {
    event: { event: String(event?.event ?? ""), account_id: event?.account_id ?? null, created_at: event?.created_at ?? null, payload },
    refs: [...new Set(refs)],
    occurredAt: Number.isFinite(event?.created_at) ? new Date(event.created_at * 1000) : null,
  };
}

function minimiseShiprocket(body) {
  const scans = (Array.isArray(body?.scans) ? body.scans : []).slice(-100).map((s) => ({
    date: s?.date ?? null,
    status: s?.status ?? null,
    "sr-status-label": s?.["sr-status-label"] ?? null,
    location: String(s?.location ?? "").slice(0, 120),
    activity: String(s?.activity ?? "").slice(0, 200),
  }));
  const payload = pick(body, ["awb", "current_status", "current_status_id", "current_timestamp", "shipment_status", "shipment_status_id", "order_id", "courier_name", "etd"]) ?? {};
  payload.scans = scans;
  return { payload, refs: body?.awb ? [String(body.awb)] : [] };
}

// --- Handlers ------------------------------------------------------------------------------------

// These are only sent for a captured payment (the entity may already show a later state, e.g.
// "refunded", when a delivery is retried — markPaid ignores repeats for an already-paid order).
function applyCaptured(payment) {
  if (!payment?.id || !payment.order_id) return null;
  return orders.markPaid({ razorpayOrderId: payment.order_id, paymentId: payment.id, method: payment.method, amount: payment.amount, source: "razorpay" });
}

// Refunds started from our side carry the refund id; ones started in the Razorpay dashboard are
// matched by payment id (the duplicate-payment refund ids are skipped — they're not the order's refund).
async function orderForRefund(refund) {
  if (!refund?.id) return null;
  const byRefund = await Order.findOne({ "refund.razorpayRefundId": refund.id });
  if (byRefund) return byRefund;
  if (!refund.payment_id) return null;
  const dup = await Order.findOne({ "payment.duplicateRefunds.paymentId": refund.payment_id });
  if (dup) {
    const status = refund.status === "failed" ? "failed" : "processed";
    await Order.updateOne({ _id: dup._id, "payment.duplicateRefunds.paymentId": refund.payment_id }, { $set: { "payment.duplicateRefunds.$.status": status, "payment.duplicateRefunds.$.refundId": refund.id } });
    return null;
  }
  return Order.findOne({ "payment.razorpayPaymentId": refund.payment_id });
}

const occurred = (event) => (Number.isFinite(event?.created_at) ? new Date(event.created_at * 1000) : new Date());
const dispute = (status) => (event) => orders.recordDispute(event.payload?.dispute?.entity, { status, occurredAt: occurred(event) });

// Events to enable in Dashboard → Settings → Webhooks (see BE/.env.example). Everything else is
// recorded as "ignored". Each handler is idempotent and returns the order it touched (if any).
const RAZORPAY_EVENTS = {
  // Authorised but not yet captured (automatic capture off, or a late authorisation): capture it.
  "payment.authorized": (event) => orders.settleRazorpayPayment(event.payload?.payment?.entity, { source: "razorpay" }),
  "payment.captured": (event) => applyCaptured(event.payload?.payment?.entity),
  // Fired once the Razorpay order is fully paid; carries the captured payment too.
  "order.paid": (event) => applyCaptured(event.payload?.payment?.entity),
  "payment.failed": async (event) => {
    const payment = event.payload?.payment?.entity;
    if (!payment?.order_id) return null;
    await orders.recordPaymentFailure({ razorpayOrderId: payment.order_id, reason: payment.error_description });
    return null;
  },
  "refund.processed": async (event) => {
    const refund = event.payload?.refund?.entity;
    const order = await orderForRefund(refund);
    return order ? orders.finaliseRefund(order, { refundId: refund.id, amount: refund.amount }) : null;
  },
  "refund.failed": async (event) => {
    const refund = event.payload?.refund?.entity;
    const order = await orderForRefund(refund);
    return order ? orders.failRefund(order, { refundId: refund.id, reason: refund.error_description }) : null;
  },
  // Chargebacks: the order keeps the latest state and the team is told what to do next.
  "payment.dispute.created": dispute("open"),
  "payment.dispute.under_review": dispute("under_review"),
  "payment.dispute.action_required": dispute("action_required"),
  "payment.dispute.won": dispute("won"),
  "payment.dispute.lost": dispute("lost"),
  "payment.dispute.closed": dispute("closed"),
};

async function applyShiprocket(body) {
  if (!body?.awb) return null;
  const order = await Order.findOne({ "shipment.awb": String(body.awb) });
  if (!order) return null;
  const events = (Array.isArray(body.scans) ? body.scans : []).slice(-100).map((s) => ({
    at: parseDate(s.date),
    status: String(s["sr-status-label"] || s.status || "").slice(0, 60),
    location: String(s.location ?? "").slice(0, 120),
    activity: String(s.activity ?? "").slice(0, 200),
  }));
  await orders.applyTracking(order, { status: body.current_status, events });
  return order;
}

const HANDLERS = {
  razorpay: (type, payload) => RAZORPAY_EVENTS[type]?.(payload) ?? null,
  shiprocket: (type, payload) => applyShiprocket(payload),
};

const handles = (provider, type) => (provider === "razorpay" ? Boolean(RAZORPAY_EVENTS[type]) : provider === "shiprocket");

// --- Inbox ---------------------------------------------------------------------------------------

// Links the event to its order for the admin log: the handler's result, else the Razorpay order id.
async function linkedOrder(doc, result) {
  if (result?._id && result.orderNumber) return result;
  if (doc.provider !== "razorpay" || !doc.refs?.length) return null;
  const orderIds = doc.refs.filter((r) => r.startsWith("order_"));
  if (!orderIds.length) return null;
  return Order.findOne({ "payment.razorpayOrderId": { $in: orderIds } }, { orderNumber: 1 }).lean();
}

async function execute(doc) {
  try {
    const result = await HANDLERS[doc.provider](doc.type, doc.payload);
    const order = await linkedOrder(doc, result).catch(() => null);
    await WebhookEvent.updateOne(
      { _id: doc._id, lockedAt: doc.lockedAt },
      { $set: { status: "processed", processedAt: new Date(), ...(order ? { order: order._id, orderNumber: order.orderNumber } : {}) }, $unset: { lastError: "", nextAttemptAt: "", lockedAt: "" } }
    );
    return "processed";
  } catch (err) {
    const message = String(err?.message || err).slice(0, 500);
    const exhausted = doc.attempts >= MAX_ATTEMPTS;
    const order = doc.order ? null : await linkedOrder(doc, null).catch(() => null);
    logger.error({ provider: doc.provider, eventId: doc.eventId, type: doc.type, attempts: doc.attempts, err: message }, "Webhook event failed");
    await WebhookEvent.updateOne(
      { _id: doc._id, lockedAt: doc.lockedAt },
      { $set: { status: "failed", lastError: message, ...(order ? { order: order._id, orderNumber: order.orderNumber } : {}), ...(exhausted ? {} : { nextAttemptAt: new Date(Date.now() + backoffMs(doc.attempts)) }) }, $unset: { lockedAt: "", ...(exhausted ? { nextAttemptAt: "" } : {}) } }
    ).catch((e) => logger.error({ err: e.message }, "Couldn't record the webhook failure"));
    if (exhausted) {
      notifyStaff({ type: "payment", title: `Webhook ${doc.type ?? doc.provider} keeps failing`, body: `${doc.provider} event ${doc.eventId} failed ${doc.attempts} times: ${message}`.slice(0, 300), link: "/admin/payments" });
    }
    throw err;
  }
}

// Atomically takes an existing event that is failed (or stuck "processing") for another attempt.
async function reclaim(filter, now = new Date()) {
  return WebhookEvent.findOneAndUpdate(
    { ...filter, $or: [{ status: "failed" }, { status: "processing", lockedAt: { $lt: new Date(now - STALE_LOCK_MS) } }] },
    { $set: { status: "processing", lockedAt: now }, $inc: { attempts: 1 } },
    { new: true }
  );
}

async function withBudget(work, budgetMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve("queued"), budgetMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    // Past the budget the work goes on alone; its failure is already recorded on the event.
    work.catch(() => {});
  }
}

// Records and applies one verified delivery. Resolves with "processed" | "queued" | "duplicate" |
// "ignored"; rejects if the handler failed within the budget (the caller answers 500 → redelivery).
async function receive({ provider, eventId, type, payload, refs, occurredAt, ignore }, { budgetMs = SYNC_BUDGET_MS } = {}) {
  const base = { provider, eventId, type, payload, refs: refs?.length ? refs : undefined, occurredAt: occurredAt ?? undefined };
  const reason = ignore ?? (handles(provider, type) ? null : "No handler for this event type");
  if (reason) {
    try {
      await WebhookEvent.create({ ...base, status: "ignored", note: reason, processedAt: new Date() });
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
    return "ignored";
  }

  const now = new Date();
  let doc;
  try {
    doc = await WebhookEvent.create({ ...base, status: "processing", attempts: 1, lockedAt: now });
  } catch (err) {
    if (err?.code !== 11000) throw err;
    doc = await reclaim({ provider, eventId }, now);
    if (!doc) return "duplicate";
  }
  return withBudget(execute(doc), budgetMs);
}

// Admin "replay": runs a failed (or stuck) event again now, ignoring the backoff and attempt cap.
async function replayEvent(id) {
  const doc = await reclaim({ _id: id });
  if (!doc) return null;
  try {
    await execute(doc);
  } catch {
    // Recorded on the event; the caller shows it.
  }
  return WebhookEvent.findById(id);
}

// Cron: retries failed events whose backoff has passed, and events stuck "processing".
async function retryDueEvents({ limit = 25, now = new Date() } = {}) {
  const due = await WebhookEvent.find(
    {
      $or: [
        { status: "failed", attempts: { $lt: MAX_ATTEMPTS }, nextAttemptAt: { $lte: now } },
        { status: "processing", lockedAt: { $lt: new Date(now - STALE_LOCK_MS) } },
      ],
    },
    { _id: 1 }
  )
    .sort({ receivedAt: 1 })
    .limit(limit)
    .lean();
  const out = { retried: 0, processed: 0, failed: 0 };
  for (const { _id } of due) {
    const doc = await reclaim({ _id, $nor: [{ status: "failed", nextAttemptAt: { $gt: now } }] }, now);
    if (!doc) continue;
    out.retried += 1;
    try {
      await execute(doc);
      out.processed += 1;
    } catch {
      out.failed += 1;
    }
  }
  return out;
}

// Health numbers for the admin payments page.
async function webhookHealth(now = new Date()) {
  const since = new Date(now - 24 * 3600 * 1000);
  const [last, recent, failing, stuck] = await Promise.all([
    WebhookEvent.aggregate([{ $group: { _id: "$provider", at: { $max: "$receivedAt" } } }]),
    WebhookEvent.aggregate([{ $match: { receivedAt: { $gte: since } } }, { $group: { _id: { $ifNull: ["$status", "processed"] }, n: { $sum: 1 } } }]),
    WebhookEvent.countDocuments({ status: "failed" }),
    WebhookEvent.countDocuments({ status: "processing", lockedAt: { $lt: new Date(now - STALE_LOCK_MS) } }),
  ]);
  return {
    lastReceivedAt: Object.fromEntries(last.map((l) => [l._id, l.at])),
    last24h: Object.fromEntries(recent.map((r) => [r._id, r.n])),
    failing,
    stuck,
  };
}

module.exports = {
  receive,
  replayEvent,
  retryDueEvents,
  webhookHealth,
  minimiseRazorpay,
  minimiseShiprocket,
  RAZORPAY_EVENTS,
  MAX_ATTEMPTS,
  STALE_LOCK_MS,
  backoffMs,
};
