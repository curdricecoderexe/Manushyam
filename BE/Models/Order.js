const mongoose = require("mongoose");

const ORDER_STATUSES = [
  "payment_pending",
  "paid",
  "processing",
  "packed",
  "shipped",
  "out_for_delivery",
  "delivered",
  "cancelled",
  "rto",
  "refunded",
];
const PAYMENT_METHODS = ["razorpay"];
const DELIVERY_METHODS = ["standard", "express", "instant"];
// Razorpay dispute states (payment.dispute.* webhooks).
const DISPUTE_STATUSES = ["open", "under_review", "action_required", "won", "lost", "closed"];
const HISTORY_SOURCES = ["customer", "staff", "admin", "system", "razorpay", "shiprocket", "india_post"];
// Who carries the parcel. Empty = Shiprocket, or a courier entered by hand.
// "local" = our own rider or a hyperlocal partner (instant delivery), entered by staff.
const SHIPPING_PARTNERS = ["shiprocket", "india_post", "local"];

// Customers can cancel up to (not including) packing.
const CUSTOMER_CANCELLABLE = ["payment_pending", "paid", "processing"];

const paise = { type: Number, min: 0, validate: { validator: Number.isInteger, message: "must be whole paise" } };

const itemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
    slug: String,
    sku: { type: String, required: true },
    name: { type: String, required: true },
    variantLabel: String,
    image: { _id: false, url: String, alt: String },
    price: { ...paise, required: true },
    mrp: paise,
    qty: { type: Number, required: true, min: 1 },
    lineTotal: { ...paise, required: true },
    weightGrams: Number,
    // GST HSN code at the time of sale (printed on the invoice).
    hsn: String,
  },
  { _id: false }
);

const addressSnapshot = {
  _id: false,
  fullName: String,
  phone: String,
  line1: String,
  line2: String,
  landmark: String,
  city: String,
  state: String,
  pincode: String,
};

// Everything about the order is copied in at checkout (items, prices, address) so later catalogue
// or address edits never change what the customer bought.
const orderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    email: { type: String, required: true, lowercase: true },
    customerName: String,
    items: { type: [itemSchema], validate: (v) => v.length > 0 },
    address: addressSnapshot,
    delivery: {
      _id: false,
      method: { type: String, enum: DELIVERY_METHODS, default: "standard" },
      etaMinDays: Number,
      etaMaxDays: Number,
      courier: String,
      // Instant delivery: the latest time promised to the customer, and when staff were last reminded.
      promisedBy: Date,
      reminderSentAt: Date,
    },
    amounts: {
      _id: false,
      subtotal: { ...paise, required: true },
      discount: { ...paise, default: 0 },
      shipping: { ...paise, default: 0 },
      total: { ...paise, required: true },
    },
    coupon: { _id: false, code: String, discount: paise, redemption: { type: mongoose.Schema.Types.ObjectId, ref: "CouponRedemption" } },
    paymentMethod: { type: String, enum: PAYMENT_METHODS, required: true },
    status: { type: String, enum: ORDER_STATUSES, required: true, index: true },
    history: {
      type: [
        {
          _id: false,
          status: { type: String, enum: ORDER_STATUSES },
          at: { type: Date, default: Date.now },
          source: { type: String, enum: HISTORY_SOURCES },
          by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
          note: { type: String, maxlength: 300 },
        },
      ],
      default: [],
    },
    // True while this order's quantities are taken out of stock; cleared when they are put back.
    holdsStock: { type: Boolean, default: true },
    // An unpaid / unconfirmed order is cancelled (and its stock released) after this.
    reservedUntil: { type: Date, index: true },
    payment: {
      _id: false,
      razorpayOrderId: { type: String, index: { unique: true, sparse: true } },
      razorpayPaymentId: String,
      method: String,
      capturedAt: Date,
      failedAttempts: { type: Number, default: 0 },
      lastError: String,
      // Extra payments captured against an already-paid order, refunded automatically.
      duplicateRefunds: {
        type: [{ _id: false, paymentId: String, amount: Number, refundId: String, status: { type: String, enum: ["pending", "processed", "failed"] } }],
        default: undefined,
      },
      // Latest state of a chargeback / dispute raised against this order's payment (Razorpay webhooks).
      dispute: {
        type: {
          _id: false,
          id: String,
          status: { type: String, enum: DISPUTE_STATUSES },
          phase: String,
          amount: Number,
          reason: { type: String, maxlength: 200 },
          respondBy: Date,
          openedAt: Date,
          updatedAt: Date,
        },
        default: undefined,
      },
    },
    refund: {
      _id: false,
      status: { type: String, enum: ["none", "requested", "pending", "processed", "failed"], default: "none" },
      amount: paise,
      razorpayRefundId: String,
      note: { type: String, maxlength: 300 },
      processedAt: Date,
      // Why Razorpay couldn't start or finish the refund (status "failed").
      error: { type: String, maxlength: 200 },
    },
    shipment: {
      _id: false,
      partner: { type: String, enum: SHIPPING_PARTNERS },
      shiprocketOrderId: String,
      shipmentId: String,
      // India Post: the article number.
      awb: { type: String, index: { sparse: true } },
      courier: String,
      trackingUrl: String,
      labelUrl: String,
      manifestUrl: String,
      // Box and weights declared to the courier (from Admin → Box sizes).
      box: { _id: false, id: String, name: String, code: String, lengthCm: Number, breadthCm: Number, heightCm: Number },
      weightGrams: Number,
      volumetricWeightGrams: Number,
      courierId: String,
      bookedAt: Date,
      // India Post: service code (SP / BP) and when the booking file was accepted.
      service: String,
      manifestedAt: Date,
      pickupScheduledAt: Date,
      pickupDate: String,
      // Booking failed (retry from the order panel) / booked but pickup or label still pending.
      error: String,
      warning: String,
      // Latest raw courier status and anything someone has to act on (failed delivery, lost parcel…).
      lastStatus: String,
      alert: { _id: false, kind: String, title: String, at: Date },
      cancelledAt: Date,
      // Local / instant delivery: who is bringing it (shown to the customer so they can call).
      rider: { _id: false, name: String, phone: String },
      events: { type: [{ _id: false, at: Date, status: String, location: String, activity: String }], default: [] },
      lastSyncedAt: Date,
      // Sent to Shiprocket ahead of packing ("push"), before any courier is assigned.
      pushedAt: Date,
      invoiceUrl: String,
      // Every Shiprocket action taken from the order panel (push, AWB, pickup, NDR…), newest last.
      log: {
        type: [{ _id: false, at: Date, action: String, ok: Boolean, note: { type: String, maxlength: 300 }, by: { type: mongoose.Schema.Types.ObjectId, ref: "User" } }],
        default: [],
      },
      // Last answer given for a failed delivery attempt.
      ndr: { _id: false, action: { type: String, enum: ["re-attempt", "return"] }, comments: String, at: Date, by: { type: mongoose.Schema.Types.ObjectId, ref: "User" } },
      // Reverse pickup from the customer after delivery.
      return: {
        _id: false,
        shiprocketOrderId: String,
        shipmentId: String,
        awb: String,
        courier: String,
        trackingUrl: String,
        labelUrl: String,
        lastStatus: String,
        reason: { type: String, maxlength: 300 },
        error: { type: String, maxlength: 300 },
        createdAt: Date,
        cancelledAt: Date,
      },
    },
    cancelReason: { type: String, maxlength: 300 },
    invoiceNumber: { type: String, index: { unique: true, sparse: true } },
    invoiceDate: Date,
    deliveredAt: Date,
  },
  { timestamps: true }
);
orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ status: 1, reservedUntil: 1 });

function publicItem(i) {
  return { sku: i.sku, slug: i.slug, name: i.name, variantLabel: i.variantLabel, image: i.image?.url ? { url: i.image.url, alt: i.image.alt || "" } : null, price: i.price, mrp: i.mrp ?? null, qty: i.qty, lineTotal: i.lineTotal };
}

function publicShipment(s) {
  if (!s?.awb && !s?.trackingUrl && !s?.events?.length && !s?.rider?.name && !s?.rider?.phone) return null;
  return { awb: s.awb ?? null, courier: s.courier ?? null, trackingUrl: s.trackingUrl ?? null, rider: s.rider?.name || s.rider?.phone ? { name: s.rider.name ?? null, phone: s.rider.phone ?? null } : null, events: (s.events || []).map((e) => ({ at: e.at, status: e.status, location: e.location, activity: e.activity })) };
}

// What the customer sees on their order pages.
orderSchema.methods.toCustomer = function toCustomer() {
  return {
    id: String(this._id),
    orderNumber: this.orderNumber,
    status: this.status,
    paymentMethod: this.paymentMethod,
    items: this.items.map(publicItem),
    address: this.address,
    delivery: this.delivery,
    amounts: this.amounts,
    coupon: this.coupon?.code ? { code: this.coupon.code, discount: this.coupon.discount } : null,
    history: this.history.map((h) => ({ status: h.status, at: h.at, note: h.note ?? null })),
    shipment: publicShipment(this.shipment),
    refund: this.refund?.status && this.refund.status !== "none" ? { status: this.refund.status, amount: this.refund.amount ?? null, processedAt: this.refund.processedAt ?? null } : null,
    reservedUntil: this.status === "payment_pending" ? this.reservedUntil : null,
    razorpayOrderId: this.status === "payment_pending" ? this.payment?.razorpayOrderId ?? null : null,
    canCancel: CUSTOMER_CANCELLABLE.includes(this.status),
    // "Paid but not confirmed?" — the customer can paste their Razorpay payment id (30 days).
    canClaimPayment: this.paymentMethod === "razorpay" && !this.payment?.capturedAt && ["payment_pending", "cancelled"].includes(this.status) && Date.now() - new Date(this.createdAt ?? Date.now()).getTime() < 30 * 24 * 3600 * 1000,
    canResumePayment: this.status === "payment_pending" && Boolean(this.payment?.razorpayOrderId) && Boolean(this.reservedUntil) && this.reservedUntil > new Date(),
    hasInvoice: Boolean(this.invoiceNumber),
    cancelReason: this.cancelReason ?? null,
    createdAt: this.createdAt,
    deliveredAt: this.deliveredAt ?? null,
  };
};

// Public "track order" lookup: no street address, phone or payment details.
orderSchema.methods.toTracking = function toTracking() {
  return {
    orderNumber: this.orderNumber,
    status: this.status,
    paymentMethod: this.paymentMethod,
    items: this.items.map((i) => ({ name: i.name, qty: i.qty, image: i.image?.url ? { url: i.image.url, alt: i.image.alt || "" } : null })),
    destination: { city: this.address?.city, state: this.address?.state },
    delivery: this.delivery,
    total: this.amounts.total,
    history: this.history.map((h) => ({ status: h.status, at: h.at })),
    shipment: publicShipment(this.shipment),
    createdAt: this.createdAt,
  };
};

// Razorpay can still capture a late payment for an unpaid order this long after it was placed
// (the same window customers get to claim one), so such an order is kept until then.
const LATE_PAYMENT_WINDOW_MS = 30 * 24 * 3600 * 1000;

// Why this order can't be deleted, or null when it can. Only a cancelled order that never took
// money, never got a GST invoice and never reached a courier may go: everything else is a
// financial record that must be kept.
orderSchema.methods.deleteBlocker = function deleteBlocker(now = Date.now()) {
  if (this.status !== "cancelled") return "Only cancelled orders can be deleted. Cancel it first.";
  if (this.invoiceNumber) return "This order has a GST invoice, which must be kept.";
  if (this.payment?.capturedAt || this.payment?.razorpayPaymentId) return "A payment was taken for this order, so it must be kept.";
  if (this.refund?.status && this.refund.status !== "none") return "This order has a refund on record, so it must be kept.";
  if (this.shipment?.awb || this.shipment?.shipmentId) return "This order was booked with a courier, so it must be kept.";
  if (this.paymentMethod === "razorpay" && this.payment?.razorpayOrderId) {
    const until = new Date(new Date(this.createdAt ?? now).getTime() + LATE_PAYMENT_WINDOW_MS);
    if (until.getTime() > now) return `Razorpay can still take a late payment for this order. It can be deleted from ${until.toISOString().slice(0, 10)}.`;
  }
  return null;
};

orderSchema.methods.toAdmin = function toAdmin() {
  const obj = this.toObject({ versionKey: false });
  const { _id, ...rest } = obj;
  const deleteBlocker = this.deleteBlocker();
  return { id: String(_id), ...rest, user: String(rest.user), canDelete: !deleteBlocker, deleteBlocker };
};

// Order submissions are keyed per customer so a double click or retry returns the same order.
const idempotencyKeySchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    requestHash: { type: String, required: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);
idempotencyKeySchema.index({ user: 1, key: 1 }, { unique: true });
idempotencyKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Webhook inbox: every signature-verified delivery is recorded (with a minimal, PII-free copy of the
// payload) before it is applied. The unique (provider, eventId) index makes a repeat delivery a no-op;
// a failed or stuck event is retried by Razorpay's redelivery, the /api/cron/webhooks-retry job, or an
// admin replay. Old documents without a status were processed under the earlier scheme.
const WEBHOOK_STATUSES = ["processing", "processed", "failed", "ignored"];
const webhookEventSchema = new mongoose.Schema(
  {
    provider: { type: String, enum: ["razorpay", "shiprocket"], required: true },
    eventId: { type: String, required: true },
    type: String,
    status: { type: String, enum: WEBHOOK_STATUSES },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, maxlength: 500 },
    // Why an event was acknowledged without being applied (unknown type, other account…).
    note: { type: String, maxlength: 200 },
    payload: mongoose.Schema.Types.Mixed,
    // Ids pulled out of the payload for searching: rzp order / payment / refund / dispute ids, AWB.
    refs: { type: [String], default: undefined },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    orderNumber: String,
    // When the provider created the event (Razorpay created_at), if known.
    occurredAt: Date,
    lockedAt: Date,
    nextAttemptAt: Date,
    processedAt: Date,
    receivedAt: { type: Date, default: Date.now },
  },
  { timestamps: false }
);
webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
webhookEventSchema.index({ status: 1, nextAttemptAt: 1 });
webhookEventSchema.index({ refs: 1 });
webhookEventSchema.index({ provider: 1, receivedAt: -1 });
webhookEventSchema.methods.toAdmin = function toAdmin({ withPayload = false } = {}) {
  return {
    id: String(this._id),
    provider: this.provider,
    eventId: this.eventId,
    type: this.type ?? null,
    status: this.status ?? "processed",
    attempts: this.attempts ?? 0,
    lastError: this.lastError ?? null,
    note: this.note ?? null,
    refs: this.refs ?? [],
    order: this.order ? String(this.order) : null,
    orderNumber: this.orderNumber ?? null,
    occurredAt: this.occurredAt ?? null,
    receivedAt: this.receivedAt,
    processedAt: this.processedAt ?? null,
    nextAttemptAt: this.status === "failed" ? this.nextAttemptAt ?? null : null,
    ...(withPayload ? { payload: this.payload ?? null } : {}),
  };
};
webhookEventSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

// Gapless-enough sequences (GST invoice numbers per financial year).
const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });

const Order = mongoose.models.Order || mongoose.model("Order", orderSchema);
const IdempotencyKey = mongoose.models.IdempotencyKey || mongoose.model("IdempotencyKey", idempotencyKeySchema);
const WebhookEvent = mongoose.models.WebhookEvent || mongoose.model("WebhookEvent", webhookEventSchema);
const Counter = mongoose.models.Counter || mongoose.model("Counter", counterSchema);

module.exports = { Order, IdempotencyKey, WebhookEvent, Counter, WEBHOOK_STATUSES, DISPUTE_STATUSES, ORDER_STATUSES, SHIPPING_PARTNERS, PAYMENT_METHODS, DELIVERY_METHODS, CUSTOMER_CANCELLABLE };
