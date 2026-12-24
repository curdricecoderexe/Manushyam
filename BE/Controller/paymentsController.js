const { Order, WebhookEvent } = require("../Models/Order");
const { DeliverySettings, getDeliverySettings } = require("../Models/Delivery");
const { PaymentSettings, getPaymentSettings } = require("../Models/PaymentSettings");
const orders = require("../Services/orders");
const webhooks = require("../Services/webhooks");
const { razorpayConfigured, razorpayMode, fetchOrderPayments } = require("../Services/razorpay");
const { audit } = require("../Services/audit");
const { getEnv } = require("../Config/runtime");
const { AppError } = require("../Utils/AppError");

const PAGE_SIZE = 30;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Masks an API key for the admin UI. "rzp_live_AbCdEfGh123456" -> "rzp_live_••••••••••456".
// The prefix (rzp_live_ / rzp_test_) and last 3 chars stay so an admin can confirm which key is live.
function maskKey(key) {
  if (!key) return null;
  const m = key.match(/^(rzp_(?:live|test)_)(.+)$/);
  if (!m) return "••••••" + key.slice(-3);
  const [, prefix, body] = m;
  const tail = body.length > 6 ? body.slice(-3) : "";
  return `${prefix}${"•".repeat(10)}${tail}`;
}

// Merges the admin-stored auto-refund toggle with the env default (env wins when the admin has
// never flipped it). Exported so the cancellation pipeline can consult the same source of truth.
async function autoRefundEnabled(env = getEnv()) {
  const settings = await getPaymentSettings();
  return settings.autoRefundOnCancel ?? env.RAZORPAY_AUTO_REFUND_ON_CANCEL !== false;
}

// Razorpay set-up and webhook health, for the admin payments page. Never returns secrets.
async function status(req, res) {
  const env = getEnv();
  const [health, autoRefund, delivery] = await Promise.all([
    webhooks.webhookHealth(),
    autoRefundEnabled(env),
    getDeliverySettings(),
  ]);
  res.json({
    razorpay: {
      configured: razorpayConfigured(env),
      mode: razorpayMode(env),
      keyId: maskKey(env.RAZORPAY_KEY_ID),
      accountLocked: Boolean(env.RAZORPAY_ACCOUNT_ID),
      autoRefundOnCancel: autoRefund,
      refundSpeed: env.RAZORPAY_REFUND_SPEED || "normal",
      webhookPath: "/api/webhooks/razorpay",
      events: Object.keys(webhooks.RAZORPAY_EVENTS),
    },
    cod: { enabled: Boolean(delivery.cod?.enabled) },
    webhooks: { ...health, maxAttempts: webhooks.MAX_ATTEMPTS },
  });
}

// Admin toggles for auto-refund and COD. Either key is optional; only the keys sent are applied.
async function updateSettings(req, res) {
  const { autoRefundOnCancel, codEnabled } = req.body;
  const changes = {};
  if (typeof autoRefundOnCancel === "boolean") {
    await PaymentSettings.findByIdAndUpdate(
      "payments",
      { $set: { autoRefundOnCancel } },
      { upsert: true, setDefaultsOnInsert: true }
    );
    changes.autoRefundOnCancel = autoRefundOnCancel;
  }
  if (typeof codEnabled === "boolean") {
    await DeliverySettings.findByIdAndUpdate(
      "delivery",
      { $set: { "cod.enabled": codEnabled } },
      { upsert: true, setDefaultsOnInsert: true }
    );
    changes.codEnabled = codEnabled;
  }
  if (Object.keys(changes).length) audit(req, { action: "payments.settings_update", after: changes });
  return status(req, res);
}

async function listWebhooks(req, res) {
  const { provider, status: st, type, q, page } = req.validatedQuery;
  const filter = {};
  if (provider) filter.provider = provider;
  // Events recorded before the inbox existed have no status; they were processed.
  if (st) filter.status = st === "processed" ? { $in: ["processed", null] } : st;
  if (type) filter.type = type;
  if (q) {
    const term = q.toUpperCase().startsWith("MM") ? q.toUpperCase() : q;
    filter.$or = [{ refs: q }, { eventId: q }, { orderNumber: term }, { orderNumber: new RegExp(`^${escapeRegex(term)}`) }];
  }
  const [list, total, types] = await Promise.all([
    WebhookEvent.find(filter, { payload: 0 })
      .sort({ receivedAt: -1 })
      .skip((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE),
    WebhookEvent.countDocuments(filter),
    WebhookEvent.distinct("type", provider ? { provider } : {}),
  ]);
  res.json({ events: list.map((e) => e.toAdmin()), page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), total, types: types.filter(Boolean).sort() });
}

async function loadEvent(id) {
  const event = await WebhookEvent.findById(id);
  if (!event) throw AppError.notFound("Webhook event not found");
  return event;
}

async function getWebhook(req, res) {
  res.json({ event: (await loadEvent(req.params.id)).toAdmin({ withPayload: true }) });
}

async function replayWebhook(req, res) {
  const event = await loadEvent(req.params.id);
  const replayed = await webhooks.replayEvent(event._id);
  if (!replayed) {
    const why = event.status === "ignored" ? "Ignored events have nothing to apply." : event.status === "processing" ? "This event is being processed right now." : "This event was already applied.";
    throw new AppError(409, "NOT_REPLAYABLE", why);
  }
  audit(req, { action: "webhook.replay", resourceId: event._id, before: { status: event.status ?? "processed", attempts: event.attempts }, after: { status: replayed.status, attempts: replayed.attempts, ...(replayed.lastError ? { error: replayed.lastError } : {}) }, summary: `${event.provider} ${event.type ?? ""} ${event.eventId}`.trim() });
  res.json({ event: replayed.toAdmin({ withPayload: true }) });
}

async function loadOrder(id) {
  const order = await Order.findById(id);
  if (!order) throw AppError.notFound("Order not found");
  return order;
}

// Every payment attempt Razorpay has for this order, plus the webhooks we received about it.
async function orderPayments(req, res) {
  const order = await loadOrder(req.params.id);
  if (order.paymentMethod !== "razorpay" || !order.payment?.razorpayOrderId) {
    return res.json({ payments: [], events: [], available: false });
  }
  const refs = [order.payment.razorpayOrderId, order.payment.razorpayPaymentId, order.refund?.razorpayRefundId].filter(Boolean);
  const [payments, events] = await Promise.all([
    razorpayConfigured()
      ? fetchOrderPayments(order.payment.razorpayOrderId).catch((err) => {
          throw new AppError(502, "PAYMENT_PROVIDER_ERROR", `Couldn’t load payments from Razorpay: ${err.message}`);
        })
      : [],
    WebhookEvent.find({ $or: [{ order: order._id }, { refs: { $in: refs } }] }, { payload: 0 }).sort({ receivedAt: -1 }).limit(50),
  ]);
  res.json({
    available: razorpayConfigured(),
    payments: payments.map((p) => ({
      id: p.id,
      status: p.status,
      method: p.method ?? null,
      amount: p.amount,
      amountRefunded: p.amount_refunded ?? 0,
      captured: Boolean(p.captured),
      error: p.error_description ?? null,
      createdAt: p.created_at ? new Date(p.created_at * 1000) : null,
    })),
    events: events.map((e) => e.toAdmin()),
  });
}

// Asks Razorpay whether an unpaid online order was actually paid (a missed webhook) and applies it.
async function reconcile(req, res) {
  const order = await loadOrder(req.params.id);
  if (order.paymentMethod !== "razorpay") throw new AppError(409, "NOT_PREPAID", "Only prepaid orders are paid through Razorpay.");
  if (order.payment?.capturedAt) return res.json({ order: order.toAdmin(), result: "already_paid" });
  if (!razorpayConfigured()) throw new AppError(503, "PAYMENTS_UNAVAILABLE", "Razorpay isn’t configured.");
  const paid = await orders.reconcilePayment(order, { source: req.user.role === "admin" ? "admin" : "staff" });
  if (paid) audit(req, { action: "order.reconcile", resourceId: order._id, before: { status: order.status }, after: { status: paid.status, paymentId: paid.payment?.razorpayPaymentId }, summary: order.orderNumber });
  res.json({ order: (paid ?? (await Order.findById(order._id))).toAdmin(), result: paid ? "paid" : "unpaid" });
}

// Staff paste a Razorpay payment id the system missed (customer's screenshot, bank SMS, dashboard).
async function claim(req, res) {
  const order = await loadOrder(req.params.id);
  const isAdmin = req.user.role === "admin";
  if (req.body.allowUnlinked && !isAdmin) throw new AppError(403, "FORBIDDEN", "Only admins can apply a payment that isn’t linked to this order.");
  const before = { status: order.status, paymentId: order.payment?.razorpayPaymentId ?? null };
  const { order: updated, result } = await orders.claimPayment(order, { paymentId: req.body.paymentId, source: isAdmin ? "admin" : "staff", by: req.user.id, allowUnlinked: Boolean(req.body.allowUnlinked) });
  audit(req, { action: "order.payment_claim", resourceId: order._id, before, after: { status: updated.status, paymentId: req.body.paymentId, result, ...(req.body.allowUnlinked ? { allowUnlinked: true } : {}) }, summary: `${order.orderNumber}: ${req.body.paymentId} → ${result}` });
  res.json({ order: updated.toAdmin(), result });
}

module.exports = { claim, status, updateSettings, autoRefundEnabled, listWebhooks, getWebhook, replayWebhook, orderPayments, reconcile };
