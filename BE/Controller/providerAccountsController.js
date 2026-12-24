const { Order } = require("../Models/Order");
const shiprocket = require("../Services/shiprocket");
const razorpay = require("../Services/razorpay");
const { logger } = require("../Utils/logger");

const PAGE = 20;
const RZ_PAGE = 25;
// Shiprocket's billing page, where the wallet is recharged (needs a payment, so it can't be done through the API).
const SHIPROCKET_RECHARGE_URL = "https://app.shiprocket.in/billing";

// --- Shiprocket -------------------------------------------------------------------------------

async function shiprocketWallet(req, res) {
  res.set("Cache-Control", "no-store");
  if (!shiprocket.shiprocketConfigured()) return res.json({ configured: false, rechargeUrl: SHIPROCKET_RECHARGE_URL });
  try {
    const balance = await shiprocket.walletBalance();
    res.json({ configured: true, balance, fetchedAt: new Date().toISOString(), rechargeUrl: SHIPROCKET_RECHARGE_URL });
  } catch (err) {
    logger.warn({ err: err.message }, "Shiprocket wallet balance unavailable");
    res.json({ configured: true, error: err.message || "Couldn’t read the wallet balance.", rechargeUrl: SHIPROCKET_RECHARGE_URL });
  }
}

const GROUPS = {
  awaiting_pickup: { status: { $in: ["paid", "cod_confirmed", "processing", "packed"] } },
  in_transit: { status: { $in: ["shipped", "out_for_delivery"] } },
  delivered: { status: "delivered" },
  rto: { status: "rto" },
  issue: { $or: [{ "shipment.alert.kind": { $exists: true } }, { "shipment.error": { $exists: true, $ne: "" } }] },
};
const booked = { $or: [{ "shipment.partner": "shiprocket" }, { "shipment.shiprocketOrderId": { $exists: true } }] };
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function shipmentRow(o) {
  const s = o.shipment ?? {};
  return {
    id: String(o._id),
    orderNumber: o.orderNumber,
    status: o.status,
    createdAt: o.createdAt,
    paymentMethod: o.paymentMethod,
    total: o.amounts?.total ?? 0,
    customer: o.address?.fullName ?? "",
    destination: { city: o.address?.city ?? "", state: o.address?.state ?? "", pincode: o.address?.pincode ?? "" },
    items: (o.items ?? []).map((i) => ({ name: i.name, variant: i.variantLabel ?? "", sku: i.sku, qty: i.qty })),
    shipment: {
      awb: s.awb ?? null,
      courier: s.courier ?? null,
      shiprocketOrderId: s.shiprocketOrderId ?? null,
      trackingUrl: s.trackingUrl ?? null,
      labelUrl: s.labelUrl ?? null,
      lastStatus: s.lastStatus ?? null,
      alert: s.alert?.title ?? null,
      error: s.error || null,
      weightGrams: s.weightGrams ?? null,
      box: s.box?.name ?? null,
      bookedAt: s.bookedAt ?? null,
      pickupDate: s.pickupDate ?? null,
    },
  };
}

async function shiprocketShipments(req, res) {
  const { status, q, page } = req.validatedQuery;
  const and = [booked];
  if (status !== "all") and.push(GROUPS[status]);
  if (q) {
    const re = new RegExp(`^${escapeRe(q)}`, "i");
    and.push({ $or: [{ orderNumber: re }, { "shipment.awb": re }] });
  }
  const filter = { $and: and };
  const [list, total, counts] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * PAGE).limit(PAGE).select("orderNumber status createdAt paymentMethod amounts address items shipment").lean(),
    Order.countDocuments(filter),
    Promise.all(Object.entries(GROUPS).map(async ([k, f]) => [k, await Order.countDocuments({ $and: [booked, f] })])),
  ]);
  res.set("Cache-Control", "no-store");
  res.json({ shipments: list.map(shipmentRow), counts: Object.fromEntries([["all", await Order.countDocuments(booked)], ...counts]), page, pages: Math.max(1, Math.ceil(total / PAGE)), total });
}

// --- Razorpay ---------------------------------------------------------------------------------

const unix = (day, endOfDay = false) => Math.floor(Date.parse(`${day}T${endOfDay ? "23:59:59" : "00:00:00"}+05:30`) / 1000);
const at = (sec) => (sec ? new Date(sec * 1000).toISOString() : null);

function paymentRow(p) {
  return {
    id: p.id,
    amount: p.amount,
    currency: p.currency,
    status: p.status,
    method: p.method,
    detail: p.card ? `${p.card.network ?? "Card"} •••• ${p.card.last4 ?? ""}`.trim() : p.vpa || p.bank || p.wallet || null,
    email: p.email || null,
    contact: p.contact || null,
    fee: p.fee ?? null,
    tax: p.tax ?? null,
    amountRefunded: p.amount_refunded ?? 0,
    refundStatus: p.refund_status ?? null,
    error: p.error_description || null,
    razorpayOrderId: p.order_id ?? null,
    orderNumber: p.notes?.orderNumber ?? null,
    createdAt: at(p.created_at),
  };
}
const refundRow = (r) => ({ id: r.id, paymentId: r.payment_id, amount: r.amount, currency: r.currency, status: r.status, speed: r.speed_processed ?? r.speed_requested ?? null, orderNumber: r.notes?.orderNumber ?? null, reason: r.notes?.reason ?? null, createdAt: at(r.created_at) });
const settlementRow = (s) => ({ id: s.id, amount: s.amount, fees: s.fees ?? 0, tax: s.tax ?? 0, status: s.status, utr: s.utr ?? null, createdAt: at(s.created_at) });

async function razorpayTransactions(req, res) {
  res.set("Cache-Control", "no-store");
  if (!razorpay.razorpayConfigured()) return res.json({ configured: false, items: [], hasMore: false });
  const { type, from, to, page } = req.validatedQuery;
  const data = await razorpay.listEntities(type, { from: from ? unix(from) : undefined, to: to ? unix(to, true) : undefined, count: RZ_PAGE, skip: (page - 1) * RZ_PAGE });
  const raw = data?.items ?? [];
  let items = raw.map(type === "payments" ? paymentRow : type === "refunds" ? refundRow : settlementRow);

  // Link payments and refunds to store orders (by order number in the notes, or by the Razorpay order id).
  if (type !== "settlements") {
    const numbers = items.map((i) => i.orderNumber).filter(Boolean);
    const rzOrders = items.map((i) => i.razorpayOrderId).filter(Boolean);
    const orders = await Order.find({ $or: [{ orderNumber: { $in: numbers } }, { "payment.razorpayOrderId": { $in: rzOrders } }] })
      .select("orderNumber payment.razorpayOrderId")
      .lean();
    const byNumber = new Map(orders.map((o) => [o.orderNumber, o]));
    const byRz = new Map(orders.filter((o) => o.payment?.razorpayOrderId).map((o) => [o.payment.razorpayOrderId, o]));
    items = items.map((i) => {
      const o = byNumber.get(i.orderNumber) ?? (i.razorpayOrderId ? byRz.get(i.razorpayOrderId) : null);
      return { ...i, orderNumber: o?.orderNumber ?? i.orderNumber, inStore: Boolean(o) };
    });
  }
  res.json({ configured: true, mode: razorpay.razorpayMode(), type, items, page, hasMore: raw.length === RZ_PAGE });
}

module.exports = { shiprocketWallet, shiprocketShipments, razorpayTransactions, SHIPROCKET_RECHARGE_URL };
