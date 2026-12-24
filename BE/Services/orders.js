const crypto = require("crypto");
const mongoose = require("mongoose");
const { Order, IdempotencyKey } = require("../Models/Order");
const { Cart } = require("../Models/Cart");
const { getPaymentSettings } = require("../Models/PaymentSettings");
const { Address } = require("../Models/Address");
const { User } = require("../Models/User");
const { priceCart } = require("./pricing");
const { quoteDelivery } = require("./delivery");
const { takeStock, returnStock } = require("./inventory");
const { reserveCoupon, confirmRedemption, releaseRedemption } = require("./coupons");
const { assertTransition, canTransition, SHIPPING_LINE } = require("./orderState");
const { razorpayConfigured, createRazorpayOrder, refundPayment, fetchPayment, fetchOrderPayments, capturePayment } = require("./razorpay");
const { notifyStaff } = require("./notifications");
const { shiprocketConfigured, createShipment, cancelShipment, mapShipmentStatus, shipmentAlert, courierRates } = require("./shiprocket");
const indiaPost = require("./indiaPost");
const { packagingFor } = require("./packaging");
const { nextInvoiceNumber } = require("./invoice");
const otp = require("./otp");
const { sendOtpEmail } = require("./mailer");
const { enqueue } = require("./mailQueue");
// Email + in-app notification for each order change.
const emails = require("./orderEvents");
const { getEnv } = require("../Config/runtime");
const { AppError } = require("../Utils/AppError");
const { logger } = require("../Utils/logger");
const { withTransaction } = require("../Utils/transaction");

// Stock is held this long for an unpaid online order, and for a COD order awaiting its OTP.
const PREPAID_HOLD_MS = 10 * 60 * 1000;
const COD_HOLD_MS = 20 * 60 * 1000;
const IDEMPOTENCY_TTL_MS = 24 * 3600 * 1000;
const AWAITING = ["payment_pending", "cod_pending_confirmation"];
// If Razorpay can't be reached when an unpaid order's hold runs out, it is kept this much longer
// (re-checked on every cron run) before being cancelled anyway; a late payment still revives it.
const RECONCILE_GRACE_MS = 30 * 60 * 1000;

const rupees = (paise) => `₹${(paise / 100).toLocaleString("en-IN")}`;


// Short, unambiguous and hard to guess: MM261004-7KQ2X.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newOrderNumber(now = new Date()) {
  const ymd = now.toISOString().slice(2, 10).replace(/-/g, "");
  const tail = Array.from(crypto.randomBytes(5), (b) => ALPHABET[b % ALPHABET.length]).join("");
  return `MM${ymd}-${tail}`;
}

function maskEmail(email) {
  const [name, domain] = String(email).split("@");
  return `${name.slice(0, 2)}${"•".repeat(Math.max(1, name.length - 2))}@${domain}`;
}

// --- Checkout quote (shared by the review step and order placement) ---------------------------

async function prepareCheckout({ userId, addressId, pincode, deliveryMethod = "standard", paymentMethod }) {
  const cart = await Cart.findOne({ user: userId });
  if (!cart?.items.length) throw new AppError(400, "CART_EMPTY", "Your cart is empty.");
  const priced = await priceCart({ items: cart.items, couponCode: cart.couponCode, userId });

  let address = null;
  if (addressId) {
    address = await Address.findOne({ _id: addressId, user: userId });
    if (!address) throw AppError.notFound("Address not found");
  }
  const pin = address?.pincode ?? pincode;
  const payable = priced.subtotal - priced.discount;
  const weightGrams = priced.lines.reduce((g, l) => g + (l.weightGrams || 300) * l.qty, 0);
  const delivery = pin ? await quoteDelivery({ pincode: pin, subtotal: payable, weightGrams }) : null;
  const method = delivery?.methods.find((m) => m.id === deliveryMethod) ?? delivery?.methods[0] ?? null;
  const shipping = method?.fee ?? 0;

  const codFee = delivery?.cod.fee ?? 0;
  let codReason = null;
  if (!delivery) codReason = "Add a delivery address to see payment options.";
  else if (!delivery.serviceable) codReason = delivery.message;
  else if (!delivery.codAvailable) codReason = "Cash on Delivery isn’t available for this PIN code.";
  else if (method?.codAvailable === false) codReason = "Cash on Delivery isn’t available with instant delivery. Choose another delivery option or pay online.";
  else if (payable + shipping + codFee > delivery.cod.maxOrder) codReason = `Cash on Delivery is available on orders up to ${rupees(delivery.cod.maxOrder)}.`;

  const appliedCodFee = paymentMethod === "cod" ? codFee : 0;
  return {
    cart,
    priced,
    address,
    delivery,
    method,
    selection: { deliveryMethod: method?.id ?? null, shipping, codFee: appliedCodFee, total: payable + shipping + appliedCodFee },
    payment: {
      razorpay: { available: razorpayConfigured() },
      cod: { available: !codReason, fee: codFee, reason: codReason },
    },
  };
}

function quoteView(ctx) {
  return { cart: ctx.priced, delivery: ctx.delivery, selection: ctx.selection, payment: ctx.payment };
}

// --- Placing an order ------------------------------------------------------------------------

function requestHashOf(body) {
  return crypto.createHash("sha256").update(JSON.stringify([body.addressId, body.deliveryMethod, body.paymentMethod, body.expectedTotal])).digest("hex");
}

async function checkoutResponse(order, { replayed = false } = {}) {
  const next = { type: "none" };
  if (order.status === "payment_pending") {
    if (!order.payment?.razorpayOrderId) throw new AppError(409, "ORDER_IN_PROGRESS", "Your order is still being set up. Please try again in a moment.");
    const env = getEnv();
    Object.assign(next, {
      type: "razorpay",
      keyId: env.RAZORPAY_KEY_ID,
      razorpayOrderId: order.payment.razorpayOrderId,
      amount: order.amounts.total,
      currency: "INR",
      prefill: { name: order.address.fullName, email: order.email, contact: order.address.phone },
      // Payments carry the order number, so a payment id pasted later (or seen in the Razorpay
      // dashboard) can always be matched to its order.
      notes: { orderNumber: order.orderNumber },
      // The payment window closes when the stock hold ends (Razorpay wants whole seconds, at least 60).
      timeout: order.reservedUntil ? Math.max(60, Math.floor((new Date(order.reservedUntil).getTime() - Date.now()) / 1000)) : undefined,
      expiresAt: order.reservedUntil ?? null,
    });
  } else if (order.status === "cod_pending_confirmation") {
    Object.assign(next, { type: "cod_otp", challengeId: order.cod?.challengeId ?? null, sentTo: maskEmail(order.email) });
  }
  return { order: order.toCustomer(), next, replayed };
}

async function replay(prior, requestHash) {
  if (prior.requestHash !== requestHash) {
    throw new AppError(422, "IDEMPOTENCY_KEY_REUSED", "This checkout was already submitted with different details. Please refresh and try again.");
  }
  const order = await Order.findById(prior.order);
  if (!order) throw new AppError(409, "ORDER_IN_PROGRESS", "Your order is still being set up. Please try again in a moment.");
  return checkoutResponse(order, { replayed: true });
}

// Builds every price from the database, takes stock, claims the coupon and writes the order in one
// transaction keyed by the client's idempotency key — a retried or double-clicked submit returns
// the same order instead of creating a second one.
async function placeOrder({ userId, body, idempotencyKey }) {
  const requestHash = requestHashOf(body);
  const prior = await IdempotencyKey.findOne({ user: userId, key: idempotencyKey });
  if (prior) return replay(prior, requestHash);

  const { addressId, deliveryMethod, paymentMethod, expectedTotal } = body;
  const ctx = await prepareCheckout({ userId, addressId, deliveryMethod, paymentMethod });
  const { priced, delivery, method, cart } = ctx;

  if (!priced.canCheckout || priced.issues.length) {
    throw new AppError(409, "CART_CHANGED", priced.issues[0]?.message ?? "Some items in your cart changed. Please review it.", priced.issues);
  }
  if (cart.couponCode && !priced.coupon?.applied) throw new AppError(409, `COUPON_${priced.coupon?.reason ?? "INVALID"}`, priced.coupon?.message ?? "This code can’t be used.");
  if (!delivery.serviceable) throw new AppError(409, "NOT_SERVICEABLE", delivery.message);
  if (delivery.belowMinOrder) throw new AppError(409, "BELOW_MIN_ORDER", delivery.message);
  if (method?.id !== deliveryMethod) throw new AppError(409, "DELIVERY_UNAVAILABLE", "That delivery option isn’t available for this address.");
  if (paymentMethod === "cod" && !ctx.payment.cod.available) throw new AppError(409, "COD_UNAVAILABLE", ctx.payment.cod.reason);
  if (paymentMethod === "razorpay" && !ctx.payment.razorpay.available) throw new AppError(503, "PAYMENTS_UNAVAILABLE", "Online payments aren’t available right now. Please choose Cash on Delivery.");
  if (expectedTotal !== ctx.selection.total) {
    throw new AppError(409, "PRICE_CHANGED", `Your total changed to ${rupees(ctx.selection.total)}. Please review your order.`, [{ path: "total", message: String(ctx.selection.total) }]);
  }

  const account = await User.findById(userId).select("name email");
  const now = new Date();
  const orderId = new mongoose.Types.ObjectId();
  const a = ctx.address;
  const doc = {
    _id: orderId,
    orderNumber: newOrderNumber(now),
    user: userId,
    email: account.email,
    customerName: account.name,
    items: priced.lines.map((l) => ({ product: l.productId, slug: l.slug, sku: l.sku, name: l.name, variantLabel: l.variantLabel, image: l.image ?? undefined, price: l.price, mrp: l.mrp ?? undefined, qty: l.qty, lineTotal: l.lineTotal, weightGrams: l.weightGrams ?? undefined, hsn: l.hsn ?? undefined })),
    address: { fullName: a.fullName, phone: a.phone, line1: a.line1, line2: a.line2, landmark: a.landmark, city: a.city, state: a.state, pincode: a.pincode },
    delivery: { method: method.id, etaMinDays: method.etaMinDays, etaMaxDays: method.etaMaxDays, courier: delivery.courier ?? undefined, promisedBy: method.promisedBy ?? undefined },
    amounts: { subtotal: priced.subtotal, discount: priced.discount, shipping: ctx.selection.shipping, codFee: ctx.selection.codFee, total: ctx.selection.total },
    paymentMethod,
    status: paymentMethod === "cod" ? "cod_pending_confirmation" : "payment_pending",
    history: [{ status: paymentMethod === "cod" ? "cod_pending_confirmation" : "payment_pending", at: now, source: "customer", by: userId }],
    holdsStock: true,
    reservedUntil: new Date(now.getTime() + (paymentMethod === "cod" ? COD_HOLD_MS : PREPAID_HOLD_MS)),
  };

  try {
    await withTransaction(async (session) => {
      await IdempotencyKey.create([{ key: idempotencyKey, user: userId, requestHash, order: orderId, expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS) }], { session });
      if (cart.couponCode) {
        const redemption = await reserveCoupon({ code: cart.couponCode, userId, subtotal: priced.subtotal, orderId, session });
        if (redemption.discount !== priced.discount) throw new AppError(409, "PRICE_CHANGED", "Your discount changed. Please review your order.");
        doc.coupon = { code: priced.coupon.code, discount: redemption.discount, redemption: redemption._id };
      }
      await Order.create([doc], { session });
      // Stock last: product documents are the hot spot every checkout competes for, so hold them for
      // as short a time as possible before the commit.
      await takeStock(priced.lines, session, { order: orderId, orderNumber: doc.orderNumber });
    });
  } catch (err) {
    // A concurrent submit with the same key won the race: return its order.
    if (err?.code === 11000 && err.keyPattern?.key) {
      const winner = await IdempotencyKey.findOne({ user: userId, key: idempotencyKey });
      if (winner) return replay(winner, requestHash);
    }
    throw err;
  }

  const order = await Order.findById(orderId);
  if (paymentMethod === "razorpay") {
    try {
      const rz = await createRazorpayOrder({ amount: order.amounts.total, receipt: order.orderNumber, notes: { orderId: String(order._id), orderNumber: order.orderNumber } });
      order.payment.razorpayOrderId = rz.id;
      await order.save();
    } catch (err) {
      await cancelOrder(order, { source: "system", reason: "Payment could not be started" });
      throw err;
    }
  } else {
    await startCodChallenge(order);
  }
  return checkoutResponse(order);
}

// --- COD confirmation ------------------------------------------------------------------------

async function startCodChallenge(order) {
  const { challenge, code } = await otp.createChallenge({ purpose: "cod", email: order.email, user: order.user });
  order.cod.challengeId = challenge.challengeId;
  await order.save();
  enqueue("cod-otp", () => sendOtpEmail({ to: order.email, code, purpose: "cod" }));
  return challenge.challengeId;
}

async function resendCodCode(order) {
  if (order.status !== "cod_pending_confirmation") throw new AppError(409, "ORDER_NOT_AWAITING_CONFIRMATION", "This order doesn’t need confirming.");
  try {
    const { challenge, code } = await otp.resendChallenge(order.cod.challengeId);
    enqueue("cod-otp", () => sendOtpEmail({ to: order.email, code, purpose: "cod" }));
    return challenge.challengeId;
  } catch (err) {
    // The old code expired or was replaced by a newer order's code: issue a fresh one.
    if (err.code === "BAD_REQUEST") return startCodChallenge(order);
    throw err;
  }
}

async function confirmCod(order, code) {
  if (order.status === "cod_confirmed") return order;
  if (order.status !== "cod_pending_confirmation") throw new AppError(409, "ORDER_NOT_AWAITING_CONFIRMATION", "This order can no longer be confirmed.");
  if (order.reservedUntil && order.reservedUntil <= new Date()) throw new AppError(409, "ORDER_EXPIRED", "This order expired before it was confirmed. Please place it again.");
  await otp.verifyChallenge({ challengeId: order.cod.challengeId, purpose: "cod", code });

  const confirmed = await withTransaction(async (session) => {
    const o = await Order.findOneAndUpdate(
      { _id: order._id, status: "cod_pending_confirmation" },
      { $set: { status: "cod_confirmed", "cod.confirmedAt": new Date() }, $unset: { reservedUntil: "" }, $push: { history: { status: "cod_confirmed", at: new Date(), source: "customer", by: order.user } } },
      { new: true, session }
    );
    if (!o) return null;
    await finaliseConfirmation(o, session);
    return o;
  });
  if (!confirmed) throw new AppError(409, "ORDER_NOT_AWAITING_CONFIRMATION", "This order can no longer be confirmed.");
  emails.orderConfirmed(confirmed);
  return confirmed;
}

// Paid / COD-confirmed: the coupon use becomes permanent, a GST invoice number is assigned and the cart is emptied.
async function finaliseConfirmation(order, session) {
  if (order.coupon?.redemption) await confirmRedemption(order.coupon.redemption, { session });
  order.invoiceNumber = await nextInvoiceNumber(session);
  order.invoiceDate = new Date();
  await Order.updateOne({ _id: order._id }, { $set: { invoiceNumber: order.invoiceNumber, invoiceDate: order.invoiceDate } }, { session });
  await Cart.updateOne({ user: order.user }, { $set: { items: [] }, $unset: { couponCode: "" } }, { session });
}

// --- Online payment --------------------------------------------------------------------------

// Called by the checkout callback (signature verified) and by the payment.captured webhook,
// in either order and any number of times; only the first call changes anything.
async function markPaid({ razorpayOrderId, paymentId, method, amount, source, order: given = null, note }) {
  const order = given ?? (await Order.findOne({ "payment.razorpayOrderId": razorpayOrderId }));
  if (!order) {
    logger.warn({ razorpayOrderId }, "Payment for an unknown Razorpay order");
    return null;
  }
  if (order.payment.capturedAt) {
    if (order.payment.razorpayPaymentId !== paymentId) {
      await refundDuplicatePayment(order, { paymentId, amount });
    }
    return order;
  }
  if (amount !== undefined && amount !== null && amount !== order.amounts.total) {
    logger.error({ orderNumber: order.orderNumber, amount, expected: order.amounts.total }, "Captured amount doesn't match the order total");
    await Order.updateOne({ _id: order._id }, { $set: { "payment.lastError": `Amount mismatch: received ${amount}` } });
    return order;
  }

  const now = new Date();
  const paymentFields = { "payment.razorpayPaymentId": paymentId, "payment.method": method ?? null, "payment.capturedAt": now };

  if (order.status === "payment_pending") {
    const paid = await withTransaction(async (session) => {
      const o = await Order.findOneAndUpdate(
        { _id: order._id, status: "payment_pending" },
        { $set: { status: "paid", ...paymentFields }, $unset: { reservedUntil: "" }, $push: { history: { status: "paid", at: now, source, ...(note ? { note } : {}) } } },
        { new: true, session }
      );
      if (!o) return null;
      await finaliseConfirmation(o, session);
      return o;
    });
    if (paid) {
      emails.orderConfirmed(paid);
      return paid;
    }
    // Lost the race to another payment for the same order (two tabs, webhook + callback with
    // different payments): if a different payment won, this one goes back.
    const fresh = await Order.findById(order._id);
    if (fresh?.payment?.capturedAt && fresh.payment.razorpayPaymentId !== paymentId) await refundDuplicatePayment(fresh, { paymentId, amount });
    else if (fresh?.status === "cancelled" && !fresh.payment?.capturedAt) return reviveLatePayment(fresh, { paymentFields, source, note });
    return fresh;
  }

  if (order.status === "cancelled") return reviveLatePayment(order, { paymentFields, source, note });
  logger.error({ orderNumber: order.orderNumber, status: order.status }, "Payment captured for an order in an unexpected state");
  return order;
}

// The payment arrived after the hold expired (or after the customer closed the window). If the stock
// is still there the order goes ahead; otherwise the money goes straight back.
async function reviveLatePayment(order, { paymentFields, source, note }) {
  const now = new Date();
  try {
    const revived = await withTransaction(async (session) => {
      const o = await Order.findOneAndUpdate(
        { _id: order._id, status: "cancelled", "payment.capturedAt": { $exists: false } },
        { $set: { status: "paid", holdsStock: true, ...paymentFields }, $unset: { cancelReason: "", reservedUntil: "" }, $push: { history: { status: "paid", at: now, source, note: note ?? "Payment arrived after the order had expired" } } },
        { new: true, session }
      );
      if (!o) return null;
      if (!order.holdsStock) await takeStock(o.items, session, { order: o._id, orderNumber: o.orderNumber });
      await finaliseConfirmation(o, session);
      return o;
    });
    if (revived) {
      emails.orderConfirmed(revived);
      return revived;
    }
    const fresh = await Order.findById(order._id);
    if (fresh?.payment?.capturedAt && fresh.payment.razorpayPaymentId !== paymentFields["payment.razorpayPaymentId"]) {
      await refundDuplicatePayment(fresh, { paymentId: paymentFields["payment.razorpayPaymentId"], amount: fresh.amounts.total });
    }
    return fresh;
  } catch (err) {
    if (err.code !== "OUT_OF_STOCK") throw err;
  }
  await Order.updateOne(
    { _id: order._id },
    { $set: { ...paymentFields, refund: { status: "pending", amount: order.amounts.total, note: "Automatic refund: the items sold out before the payment arrived" } }, $push: { history: { status: "cancelled", at: now, source: "system", note: "Paid after expiry but sold out — refunding" } } }
  );
  try {
    const rz = await refundPayment({ paymentId: paymentFields["payment.razorpayPaymentId"], amount: order.amounts.total, notes: { orderNumber: order.orderNumber } });
    await Order.updateOne({ _id: order._id }, { $set: { "refund.razorpayRefundId": rz.id } });
  } catch (err) {
    logger.error({ err: err.message, orderNumber: order.orderNumber }, "Automatic refund failed — refund manually");
    await Order.updateOne({ _id: order._id }, { $set: { "refund.status": "failed" } });
  }
  return Order.findById(order._id);
}

// The customer paid twice for one order (e.g. two tabs, or a retry after a slow UPI app). The
// second payment goes straight back; each payment id is claimed (and refunded) at most once.
async function refundDuplicatePayment(order, { paymentId, amount }) {
  const claimed = await Order.updateOne({ _id: order._id, "payment.duplicateRefunds.paymentId": { $ne: paymentId } }, { $push: { "payment.duplicateRefunds": { paymentId, amount: amount ?? null, status: "pending" } } });
  if (!claimed.modifiedCount) return;
  logger.warn({ orderNumber: order.orderNumber, paymentId }, "Second payment captured for an already-paid order — refunding it");
  try {
    const rz = await refundPayment({ paymentId, amount: amount ?? undefined, receipt: `dup-${paymentId}`, notes: { orderNumber: order.orderNumber, reason: "Duplicate payment" } });
    await Order.updateOne({ _id: order._id, "payment.duplicateRefunds.paymentId": paymentId }, { $set: { "payment.duplicateRefunds.$.refundId": rz.id, "payment.duplicateRefunds.$.status": rz.status === "processed" ? "processed" : "pending" } });
  } catch (err) {
    logger.error({ err: err.message, orderNumber: order.orderNumber, paymentId }, "Duplicate payment refund failed — refund it from the Razorpay dashboard");
    await Order.updateOne({ _id: order._id, "payment.duplicateRefunds.paymentId": paymentId }, { $set: { "payment.duplicateRefunds.$.status": "failed", "payment.lastError": `Duplicate payment ${paymentId} — refund manually` } });
    notifyStaff({ type: "payment", title: `Refund a duplicate payment on ${order.orderNumber}`, body: `Automatic refund of ${paymentId} failed — refund it from the Razorpay dashboard.`, link: `/admin/orders?q=${order.orderNumber}` });
  }
}

// Brings a Razorpay payment entity (from a webhook, the checkout callback or reconciliation) to
// "captured" and applies it. Authorised-only payments are captured here when they match the order.
async function settleRazorpayPayment(payment, { source, order: given = null, note } = {}) {
  if (!payment?.id || !payment.order_id) return null;
  let p = payment;
  if (p.status === "authorized") {
    const order = given ?? (await Order.findOne({ "payment.razorpayOrderId": p.order_id }));
    if (!order) {
      logger.warn({ razorpayOrderId: p.order_id, paymentId: p.id }, "Authorised payment for an unknown Razorpay order — not capturing");
      return null;
    }
    if (p.amount !== order.amounts.total) {
      logger.error({ orderNumber: order.orderNumber, amount: p.amount, expected: order.amounts.total }, "Authorised amount doesn't match the order total — not capturing");
      await Order.updateOne({ _id: order._id }, { $set: { "payment.lastError": `Amount mismatch: authorised ${p.amount}` } });
      return order;
    }
    // A payment already captured or refunded is fine; anything else is retried by Razorpay / the cron.
    if (order.payment?.capturedAt && order.payment.razorpayPaymentId === p.id) return order;
    try {
      p = await capturePayment({ paymentId: p.id, amount: p.amount });
    } catch (err) {
      const fresh = await fetchPayment(p.id);
      if (fresh.status !== "captured") throw err;
      p = fresh;
    }
  }
  if (p.status !== "captured") return null;
  return markPaid({ razorpayOrderId: p.order_id, paymentId: p.id, method: p.method, amount: p.amount, source, order: given, note });
}

const PAYMENT_ID_RE = /^pay_[A-Za-z0-9]{6,40}$/;
const CLAIMABLE = ["payment_pending", "cancelled"];

// "I paid but my order isn't confirmed": the customer (or staff) pastes the Razorpay payment id. It is
// only applied after Razorpay itself confirms that the payment exists, is for this order (its Razorpay
// order, or — staff only — a payment link / manual payment noting this order number), is for the full
// amount and isn't already used by another order. Without an id, Razorpay is simply asked again.
async function claimPayment(order, { paymentId, source = "customer", by, allowUnlinked = false } = {}) {
  if (order.paymentMethod !== "razorpay") throw new AppError(409, "NOT_PREPAID", "This order is paid by Cash on Delivery.");
  if (order.payment?.capturedAt && (!paymentId || order.payment.razorpayPaymentId === paymentId)) return { order, result: "already_paid" };
  if (!razorpayConfigured()) throw new AppError(503, "PAYMENTS_UNAVAILABLE", "Online payments aren’t available right now. Please contact us with your payment id.");

  if (!paymentId) {
    if (!CLAIMABLE.includes(order.status)) return { order, result: "unpaid" };
    const paid = await reconcilePayment(order, { source });
    return paid ? { order: paid, result: "paid" } : { order: (await Order.findById(order._id)) ?? order, result: "unpaid" };
  }
  if (!PAYMENT_ID_RE.test(paymentId)) throw AppError.badRequest("Enter the payment id from Razorpay, e.g. pay_29QQoUBi66xm2f.", [{ path: "paymentId", message: "Check the payment id" }]);
  if (!order.payment?.capturedAt && !CLAIMABLE.includes(order.status)) throw new AppError(409, "CANNOT_CLAIM", "This order can’t take a payment now. Please contact us.");

  const elsewhere = await Order.findOne({ _id: { $ne: order._id }, $or: [{ "payment.razorpayPaymentId": paymentId }, { "payment.duplicateRefunds.paymentId": paymentId }] }, { orderNumber: 1 }).lean();
  if (elsewhere) throw new AppError(409, "PAYMENT_ALREADY_USED", source === "customer" ? "That payment is already linked to another order." : `That payment is already linked to order ${elsewhere.orderNumber}.`, [{ path: "paymentId", message: "Already used" }]);

  let payment;
  try {
    payment = await fetchPayment(paymentId);
  } catch (err) {
    if (err.providerStatus === 400 || err.providerStatus === 404) throw new AppError(404, "PAYMENT_NOT_FOUND", "Razorpay has no payment with that id. Check it in your payment app or bank SMS (it starts with pay_).", [{ path: "paymentId", message: "Not found" }]);
    throw err;
  }
  const ownOrder = payment.order_id && payment.order_id === order.payment?.razorpayOrderId;
  const notedOrder = String(payment.notes?.orderNumber ?? "").toUpperCase() === order.orderNumber;
  // Staff may apply a payment-link payment that notes this order number; admins may apply any payment
  // after checking it themselves (allowUnlinked). Customers only ever a payment for this order.
  if (!ownOrder && !(source !== "customer" && (notedOrder || allowUnlinked))) {
    throw new AppError(409, "PAYMENT_OTHER_ORDER", "That payment was made for a different order.", [{ path: "paymentId", message: "Different order" }]);
  }
  if (payment.currency && payment.currency !== "INR") throw new AppError(409, "PAYMENT_MISMATCH", "That payment isn’t in rupees.");
  if (payment.amount !== order.amounts.total) {
    throw new AppError(409, "PAYMENT_MISMATCH", `That payment is for ${rupees(payment.amount)}, but the order total is ${rupees(order.amounts.total)}. Please contact us.`, [{ path: "paymentId", message: "Amount differs" }]);
  }
  if (payment.status === "failed") throw new AppError(409, "PAYMENT_FAILED", "Razorpay shows that payment as failed, so no money was taken. If your bank debited you, it reverses automatically in 5–7 working days.", [{ path: "paymentId", message: "Payment failed" }]);
  if (payment.status === "refunded") throw new AppError(409, "PAYMENT_REFUNDED", "That payment has already been refunded.", [{ path: "paymentId", message: "Refunded" }]);
  if (!["authorized", "captured"].includes(payment.status)) throw new AppError(409, "PAYMENT_NOT_COMPLETE", "That payment isn’t complete yet. Wait a few minutes and try again.", [{ path: "paymentId", message: "Not complete" }]);

  const who = source === "customer" ? "the customer" : source;
  const note = `Payment ${paymentId} applied by ${who} (payment id entered by hand)`;
  // A payment-link payment has its own Razorpay order: it is settled against this order directly.
  const entity = payment.order_id ? payment : { ...payment, order_id: order.payment?.razorpayOrderId ?? `manual_${order.orderNumber}` };
  const settled = await settleRazorpayPayment(entity, { source: source === "customer" ? "customer" : source, order, note });
  const after = (settled?._id ? await Order.findById(settled._id) : null) ?? (await Order.findById(order._id));
  if (after?.payment?.razorpayPaymentId === paymentId && after.payment.capturedAt) {
    logger.info({ orderNumber: order.orderNumber, paymentId, source, by: by ? String(by) : undefined }, "Payment applied from a pasted payment id");
    return { order: after, result: "paid" };
  }
  if (after?.payment?.duplicateRefunds?.some((d) => d.paymentId === paymentId)) return { order: after, result: "duplicate_refunded" };
  if (after?.refund?.status && after.refund.status !== "none" && after.status === "cancelled") return { order: after, result: "refunding" };
  return { order: after ?? order, result: "unpaid" };
}

// "Pay now" for an order still waiting for payment (window closed, tab lost): the same Razorpay order
// is reopened while the stock hold lasts.
async function resumePayment(order) {
  if (order.status !== "payment_pending") throw new AppError(409, "NOT_AWAITING_PAYMENT", "This order isn’t waiting for a payment.");
  if (!order.reservedUntil || order.reservedUntil <= new Date()) throw new AppError(409, "ORDER_EXPIRED", "This order expired. Please place it again from your cart.");
  return checkoutResponse(order);
}

// Asks Razorpay whether an unpaid order was actually paid (missed / delayed webhook). Returns the
// updated order if a payment was applied, otherwise null.
async function reconcilePayment(order, { source = "system" } = {}) {
  if (order.paymentMethod !== "razorpay" || !order.payment?.razorpayOrderId || order.payment.capturedAt) return null;
  const payments = await fetchOrderPayments(order.payment.razorpayOrderId);
  const best = payments.find((p) => p.status === "captured") || payments.find((p) => p.status === "authorized");
  if (!best) return null;
  const settled = await settleRazorpayPayment(best, { source });
  return settled?.payment?.capturedAt ? settled : null;
}

// Checkout success callback, after the signature was verified: confirm with Razorpay's own record
// (captures if needed, records the method and checks the amount). If Razorpay can't be reached the
// valid signature is proof enough and the webhook / cron will fill in the details.
async function confirmCheckoutPayment(order, { paymentId }) {
  let payment = null;
  try {
    payment = await fetchPayment(paymentId);
  } catch (err) {
    logger.warn({ err: err.message, orderNumber: order.orderNumber }, "Couldn't fetch the payment from Razorpay — trusting the checkout signature");
  }
  if (payment && payment.order_id !== order.payment.razorpayOrderId) {
    throw new AppError(400, "PAYMENT_VERIFICATION_FAILED", "We couldn’t verify this payment. If money was deducted, it will be confirmed or refunded automatically.");
  }
  if (payment && ["authorized", "captured"].includes(payment.status)) {
    const settled = await settleRazorpayPayment(payment, { source: "customer" });
    if (settled) return settled;
  }
  return (await markPaid({ razorpayOrderId: order.payment.razorpayOrderId, paymentId, source: "customer" })) ?? Order.findById(order._id);
}

async function recordPaymentFailure({ razorpayOrderId, reason }) {
  if (!razorpayOrderId) return;
  await Order.updateOne({ "payment.razorpayOrderId": razorpayOrderId, status: "payment_pending" }, { $inc: { "payment.failedAttempts": 1 }, $set: { "payment.lastError": String(reason ?? "Payment failed").slice(0, 200) } });
}

// --- Disputes (chargebacks) -------------------------------------------------------------------

const DISPUTE_TERMINAL = ["won", "lost", "closed"];
const DISPUTE_TITLES = {
  open: "Payment dispute opened",
  under_review: "Dispute under review",
  action_required: "Dispute needs a response",
  won: "Dispute won",
  lost: "Dispute lost",
  closed: "Dispute closed",
};

// payment.dispute.* webhooks. Records the latest state on the order (ignoring deliveries older than
// what is already stored, which Razorpay can send out of order on retries) and tells the team.
async function recordDispute(dispute, { status, occurredAt = new Date() }) {
  if (!dispute?.payment_id) return null;
  const order = await Order.findOne({ "payment.razorpayPaymentId": dispute.payment_id });
  const respondBy = dispute.respond_by ? new Date(dispute.respond_by * 1000) : null;
  const amount = Number.isInteger(dispute.amount) ? dispute.amount : null;
  const reason = String(dispute.reason_description || dispute.reason_code || "").slice(0, 200) || null;
  if (order) {
    const prev = order.payment?.dispute;
    const sameDispute = prev?.id && prev.id === dispute.id;
    const stale = sameDispute && prev.updatedAt && prev.updatedAt > occurredAt;
    const regress = sameDispute && DISPUTE_TERMINAL.includes(prev.status) && !DISPUTE_TERMINAL.includes(status);
    if (stale || regress) return order;
    const next = {
      id: dispute.id ?? null,
      status,
      phase: dispute.phase ?? null,
      amount,
      reason,
      respondBy,
      openedAt: sameDispute ? prev.openedAt : occurredAt,
      updatedAt: occurredAt,
    };
    await Order.updateOne(
      { _id: order._id },
      { $set: { "payment.dispute": next }, $push: { history: { status: order.status, at: new Date(), source: "razorpay", note: `${DISPUTE_TITLES[status]}${amount ? ` · ${rupees(amount)}` : ""}${reason ? ` · ${reason}` : ""}`.slice(0, 300) } } }
    );
  } else {
    logger.warn({ paymentId: dispute.payment_id, status }, "Dispute for a payment that isn't on any order");
  }
  // "under_review" is just Razorpay acknowledging the evidence; everything else needs eyes on it.
  if (status !== "under_review") {
    const due = respondBy && ["open", "action_required"].includes(status) ? ` Respond by ${respondBy.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })}.` : "";
    const outcome = status === "lost" ? " The amount has been debited from your settlements." : "";
    notifyStaff({
      type: "payment",
      title: `${DISPUTE_TITLES[status]}${order ? ` · ${order.orderNumber}` : ""}`,
      body: `${reason ?? "Chargeback"}${amount ? ` · ${rupees(amount)}` : ""}.${due}${outcome} Manage it in the Razorpay dashboard → Disputes.`.slice(0, 300),
      link: order ? `/admin/orders?q=${order.orderNumber}` : "/admin/payments",
    });
  }
  return order ? Order.findById(order._id) : null;
}

// --- Cancelling / expiring -------------------------------------------------------------------

async function cancelOrder(order, { source, by, reason }) {
  if (order.status === "cancelled") return order;
  assertTransition(order.status, "cancelled");
  const wasAwaiting = AWAITING.includes(order.status);
  const paid = Boolean(order.payment?.capturedAt);
  const cancelled = await withTransaction(async (session) => {
    const o = await Order.findOneAndUpdate(
      { _id: order._id, status: order.status },
      {
        $set: { status: "cancelled", cancelReason: reason, holdsStock: false, ...(paid ? { refund: { status: "requested", amount: order.amounts.total } } : {}) },
        $unset: { reservedUntil: "" },
        $push: { history: { status: "cancelled", at: new Date(), source, by, note: reason } },
      },
      { new: true, session }
    );
    if (!o) throw new AppError(409, "ORDER_CHANGED", "This order was just updated. Please refresh and try again.");
    if (order.holdsStock) await returnStock(o.items, session, { order: o._id, orderNumber: o.orderNumber });
    if (o.coupon?.redemption) await releaseRedemption(o.coupon.redemption, { session });
    return o;
  });
  if (!wasAwaiting) emails.orderCancelled(cancelled);
  if (order.shipment?.shiprocketOrderId) await cancelBookedShipment(cancelled);
  if (indiaPost.isActive(order.shipment)) await stopIndiaPostParcel(cancelled);
  if (paid && cancelled.paymentMethod === "razorpay") {
    const settings = await getPaymentSettings();
    const autoOn = settings.autoRefundOnCancel ?? getEnv().RAZORPAY_AUTO_REFUND_ON_CANCEL !== false;
    if (autoOn) return autoRefund(cancelled, { by });
  }
  return cancelled;
}

// A paid online order that is cancelled gets its money back without waiting for an admin.
// If Razorpay refuses, the refund is marked failed and the team is told; an admin can retry it.
async function autoRefund(order, { by }) {
  try {
    return await refundOrder(order, { note: "Automatic refund on cancellation", by, source: "system" });
  } catch (err) {
    logger.error({ err: err.message, orderNumber: order.orderNumber }, "Automatic refund failed");
    notifyStaff({ type: "refund", title: `Refund failed for ${order.orderNumber}`, body: "The automatic refund didn’t go through — retry it from the order page.", link: `/admin/orders?q=${order.orderNumber}` });
    return (await Order.findById(order._id)) ?? order;
  }
}

// Cron: unpaid / unconfirmed orders past their hold give their stock and coupon back.
async function expireReservations(now = new Date()) {
  const stale = await Order.find({ status: { $in: AWAITING }, reservedUntil: { $lte: now } }).limit(200);
  let count = 0;
  for (const order of stale) {
    if (order.status === "payment_pending" && order.payment?.razorpayOrderId) {
      try {
        if (await reconcilePayment(order)) continue;
      } catch (err) {
        logger.warn({ err: err.message, orderNumber: order.orderNumber }, "Couldn't check the payment with Razorpay before expiring");
        if (order.reservedUntil > new Date(now.getTime() - RECONCILE_GRACE_MS)) continue;
      }
    }
    try {
      await cancelOrder(order, { source: "system", reason: order.status === "payment_pending" ? "Payment wasn’t completed in time" : "Order wasn’t confirmed in time" });
      count += 1;
    } catch (err) {
      if (err.code !== "ORDER_CHANGED") logger.error({ err: err.message, orderNumber: order.orderNumber }, "Couldn't expire order");
    }
  }
  return count;
}

// Cron: an instant order that hasn't left yet when its promised time is near gets one reminder to staff.
const INSTANT_OPEN = ["paid", "cod_confirmed", "processing", "packed"];
async function remindInstantOrders(now = new Date(), { leadMs = 45 * 60 * 1000 } = {}) {
  const due = await Order.find({ "delivery.method": "instant", status: { $in: INSTANT_OPEN }, "delivery.promisedBy": { $lte: new Date(now.getTime() + leadMs) }, "delivery.reminderSentAt": { $exists: false } }).limit(100);
  let sent = 0;
  for (const order of due) {
    const claimed = await Order.updateOne({ _id: order._id, "delivery.reminderSentAt": { $exists: false } }, { $set: { "delivery.reminderSentAt": now } });
    if (!claimed.modifiedCount) continue;
    const late = order.delivery.promisedBy <= now;
    const by = order.delivery.promisedBy.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
    notifyStaff({ type: "order", title: `${late ? "Late" : "Due soon"}: instant order ${order.orderNumber}`, body: `Promised by ${by} · ${order.address?.city ?? ""} ${order.address?.pincode ?? ""} · still ${order.status.replace(/_/g, " ")}.`, link: `/admin/orders?q=${order.orderNumber}` });
    sent += 1;
  }
  return sent;
}

// --- Fulfilment (staff/admin and courier updates) --------------------------------------------

async function advanceOrder(order, to, { source, by, note, shipment, boxId, partner, articleNumber }) {
  if (to === "cancelled") return cancelOrder(order, { source, by, reason: note || "Cancelled by Manushyam" });
  if (to === "refunded") throw AppError.badRequest("Use the refund action to refund an order.");
  assertTransition(order.status, to);
  // Reject an unknown box before the order moves to "packed".
  if (to === "packed" && boxId) await packagingFor(order.items, { boxId });
  const viaIndiaPost = to === "packed" && shipsWithIndiaPost(order, partner);
  if (viaIndiaPost) await indiaPost.assertBookable(order, articleNumber);
  else if (to === "packed" && partner && indiaPost.isActive(order.shipment)) throw new AppError(409, "OTHER_COURIER", "This order is booked with India Post. Cancel that booking first.");

  const set = { status: to };
  if (to === "delivered") set.deliveredAt = new Date();
  // Instant orders go with a local rider unless staff pick a courier; so do orders packed as "local".
  const local = isLocalDelivery(order, partner);
  if (to === "packed" && local) set["shipment.partner"] = "local";
  if (["shipped", "out_for_delivery"].includes(to) && shipment) {
    const { riderName, riderPhone, ...rest } = shipment;
    for (const [k, v] of Object.entries(rest)) if (v) set[`shipment.${k}`] = v;
    if (riderName) set["shipment.rider.name"] = riderName;
    if (riderPhone) set["shipment.rider.phone"] = riderPhone;
    if ((riderName || riderPhone) && !order.shipment?.partner) set["shipment.partner"] = "local";
    if ((riderName || riderPhone) && !rest.courier && !order.shipment?.courier) set["shipment.courier"] = "Manushyam rider";
  }
  const updated = await Order.findOneAndUpdate({ _id: order._id, status: order.status }, { $set: set, $push: { history: { status: to, at: new Date(), source, by, note } } }, { new: true });
  if (!updated) throw new AppError(409, "ORDER_CHANGED", "This order was just updated. Please refresh and try again.");

  if (viaIndiaPost) return bookIndiaPost(updated, { boxId, articleNumber, by });
  if (to === "packed" && partner !== "manual" && !local && shiprocketConfigured()) return bookShipment(updated, { boxId });
  if (to === "shipped") emails.orderShipped(updated);
  if (to === "out_for_delivery") emails.orderOutForDelivery(updated);
  if (to === "delivered") emails.orderDelivered(updated);
  return updated;
}

// Instant (same-day) orders are handed to a local rider, not a courier, unless staff choose one.
function isLocalDelivery(order, partner) {
  if (partner) return partner === "local";
  if (order.shipment?.partner === "local") return true;
  return order.delivery?.method === "instant" && !order.shipment?.awb && !order.shipment?.shipmentId;
}

// Already booked there, chosen by staff, or quoted at checkout because no other courier serves the PIN code.
function shipsWithIndiaPost(order, partner) {
  if (partner) return partner === "india_post";
  if (indiaPost.isActive(order.shipment)) return true;
  if (order.delivery?.method === "instant") return false;
  return indiaPost.indiaPostEnabled() && order.delivery?.courier === indiaPost.COURIER && !order.shipment?.awb && !order.shipment?.shipmentId;
}

// Left over from a booking that was cancelled; cleared when the order is booked again.
const STALE_BOOKING = ["shiprocketOrderId", "shipmentId", "courierId", "labelUrl", "manifestUrl", "invoiceUrl", "pushedAt", "pickupScheduledAt", "pickupDate", "warning", "cancelledAt", "alert", "lastStatus", "ndr", "manifestedAt"];

// Gives the parcel an article number, then (contract customers) sends the booking to India Post. The
// number is saved first, so a failed upload is retried with the same number and never books twice.
async function bookIndiaPost(order, { boxId, articleNumber, by } = {}) {
  const log = (ok, note) => ({ "shipment.log": { at: new Date(), action: "indiapost_book", ok, note: String(note).slice(0, 300), by } });
  let current = order;
  try {
    if (!indiaPost.isActive(order.shipment)) {
      const packaging = await packagingFor(order.items, { boxId });
      const awb = articleNumber ?? (await indiaPost.nextArticleNumber());
      const fields = { partner: "india_post", service: getEnv().INDIAPOST_SERVICE, awb, courier: indiaPost.COURIER, trackingUrl: indiaPost.TRACKING_URL, box: packaging.box, weightGrams: packaging.weightGrams, volumetricWeightGrams: packaging.volumetricWeightGrams, bookedAt: new Date(), error: null };
      // Only if nobody booked the order in the meantime.
      const free = { $or: [{ "shipment.awb": null, "shipment.shipmentId": null }, { "shipment.cancelledAt": { $ne: null } }] };
      current = await Order.findOneAndUpdate(
        { _id: order._id, status: order.status, ...free },
        { $set: Object.fromEntries(Object.entries(fields).map(([k, v]) => [`shipment.${k}`, v])), $unset: Object.fromEntries(STALE_BOOKING.map((k) => [`shipment.${k}`, 1])), $push: log(true, `Article ${awb} · ${packaging.box.name}`) },
        { new: true }
      );
      if (!current) throw new AppError(409, "ORDER_CHANGED", "This order was just updated. Please refresh and try again.");
    }
    if (indiaPost.indiaPostApiConfigured() && !current.shipment.manifestedAt) {
      await indiaPost.uploadBooking(current);
      await Order.updateOne({ _id: order._id }, { $set: { "shipment.manifestedAt": new Date(), "shipment.error": null }, $push: log(true, "Booking sent to India Post") });
    }
  } catch (err) {
    logger.error({ err: err.message, orderNumber: order.orderNumber }, "India Post booking failed");
    const message = err.expose ? String(err.message).slice(0, 300) : "India Post booking failed";
    await Order.updateOne({ _id: order._id }, { $set: { "shipment.error": message }, $push: log(false, message) });
  }
  return Order.findById(order._id);
}

// Cancelling a packed order: India Post has no cancel call, so the team is told to hold the parcel back.
async function stopIndiaPostParcel(order) {
  await Order.updateOne({ _id: order._id }, { $set: { "shipment.cancelledAt": new Date() } });
  notifyStaff({ type: "order", title: `Don’t hand over ${order.orderNumber} to India Post`, body: `The order was cancelled. Keep back article ${order.shipment.awb}${order.shipment.manifestedAt ? " and tell the booking office" : ""}.`, link: `/admin/orders?q=${order.orderNumber}` });
}

// One entry of India Post's "latest event" file.
function applyIndiaPostEvent(order, event) {
  const { target, alert } = indiaPost.mapEvent(event.code);
  return applyTracking(order, { status: event.status, events: [{ at: event.at, status: event.status, location: event.location, activity: event.activity }], target, alert, source: "india_post" });
}

// Creates the Shiprocket shipment in the chosen (or suggested) box. Every finished step is saved as
// it happens; a failure is saved on the order (and shown to staff) so it can be retried.
async function bookShipment(order, { boxId } = {}) {
  const save = async (fields) => {
    const set = {};
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) set[`shipment.${k}`] = v;
    if (Object.keys(set).length) await Order.updateOne({ _id: order._id }, { $set: set });
  };
  try {
    // Once Shiprocket has the order, its box is fixed; a retry keeps it.
    const packaging = order.shipment?.shipmentId ? null : await packagingFor(order.items, { boxId });
    const courierId = order.shipment?.awb ? undefined : await expressCourierFor(order, packaging);
    await createShipment(order, { packaging, save, courierId });
    await Order.updateOne({ _id: order._id }, { $set: { "shipment.error": null } });
  } catch (err) {
    logger.error({ err: err.message, orderNumber: order.orderNumber }, "Shiprocket booking failed");
    await Order.updateOne({ _id: order._id }, { $set: { "shipment.error": err.expose ? String(err.message).slice(0, 300) : "Shipment booking failed" } });
  }
  return Order.findById(order._id);
}

// The customer paid for Express: book the configured express courier, else the fastest air courier
// Shiprocket offers for this parcel (cheapest among equally fast). Standard orders keep the default.
async function expressCourierFor(order, packaging) {
  if (order.delivery?.method !== "express") return undefined;
  const env = getEnv();
  if (env.SHIPROCKET_EXPRESS_COURIER_ID) return env.SHIPROCKET_EXPRESS_COURIER_ID;
  try {
    const p = packaging ?? (await packagingFor(order.items, {}));
    const rates = await courierRates({ pincode: order.address.pincode, weightGrams: p.weightGrams, cod: order.paymentMethod === "cod", declaredValuePaise: order.amounts.total, box: p.box });
    const usable = rates.filter((c) => c.etaDays && (order.paymentMethod !== "cod" || c.cod));
    const air = usable.filter((c) => !c.surface);
    const pool = air.length ? air : usable;
    pool.sort((a, b) => a.etaDays - b.etaDays || a.rate - b.rate);
    return pool[0]?.id;
  } catch (err) {
    logger.warn({ err: err.message, orderNumber: order.orderNumber }, "Couldn't pick an express courier — using the default");
    return undefined;
  }
}

// Cancelling a packed order: the Shiprocket order (and AWB) is cancelled too, so the courier
// doesn't turn up. If Shiprocket refuses, the team is told to cancel it by hand.
async function cancelBookedShipment(order) {
  const s = order.shipment;
  if (!s?.shiprocketOrderId || s.cancelledAt || !shiprocketConfigured()) return;
  try {
    await cancelShipment(s.shiprocketOrderId);
    await Order.updateOne({ _id: order._id }, { $set: { "shipment.cancelledAt": new Date() } });
  } catch (err) {
    logger.error({ err: err.message, orderNumber: order.orderNumber }, "Couldn't cancel the Shiprocket order");
    await Order.updateOne({ _id: order._id }, { $set: { "shipment.error": `Cancel it in Shiprocket: ${String(err.message).slice(0, 200)}` } });
    notifyStaff({ type: "order", title: `Cancel shipment for ${order.orderNumber} in Shiprocket`, body: `AWB ${s.awb ?? "—"} couldn’t be cancelled automatically: ${err.message}`.slice(0, 300), link: `/admin/orders?q=${order.orderNumber}` });
  }
}

// A courier status update (webhook or hourly sync). Events are merged; status only moves forward.
// `target` / `alert` are worked out from Shiprocket's wording unless the caller (India Post) passes its own.
async function applyTracking(order, { status, events = [], trackingUrl, target = mapShipmentStatus(status), alert = shipmentAlert(status), source = "shiprocket" }) {
  const known = new Set((order.shipment?.events ?? []).map((e) => `${new Date(e.at).getTime()}|${e.activity}`));
  const fresh = events.filter((e) => !known.has(`${new Date(e.at).getTime()}|${e.activity}`));
  const set = { "shipment.lastSyncedAt": new Date() };
  if (trackingUrl) set["shipment.trackingUrl"] = trackingUrl;
  if (status) set["shipment.lastStatus"] = String(status).slice(0, 60);
  const newAlert = alert && (order.shipment?.alert?.kind !== alert.kind || order.shipment?.lastStatus !== String(status).slice(0, 60));
  if (newAlert) set["shipment.alert"] = { ...alert, at: new Date() };
  const update = { $set: set };
  if (fresh.length) update.$push = { "shipment.events": { $each: fresh.sort((a, b) => a.at - b.at) } };

  const from = order.status;
  const forward = target && SHIPPING_LINE.indexOf(from) >= 0 && SHIPPING_LINE.indexOf(target) > SHIPPING_LINE.indexOf(from);
  const rto = target === "rto" && ["packed", "shipped", "out_for_delivery"].includes(from);
  if (forward || rto) {
    set.status = target;
    if (!alert) set["shipment.alert"] = null;
    if (target === "delivered") set.deliveredAt = new Date();
    update.$push = { ...update.$push, history: { status: target, at: new Date(), source, note: status } };
  }
  const updated = await Order.findOneAndUpdate({ _id: order._id, status: from }, update, { new: true });
  if (!updated) return Order.findById(order._id);
  if (newAlert) notifyStaff({ type: "order", title: `${alert.title} · ${order.orderNumber}`, body: `${order.shipment?.courier ?? "Courier"} AWB ${order.shipment?.awb ?? "—"}: ${status}`.slice(0, 300), link: `/admin/orders?q=${order.orderNumber}` });
  if (rto) notifyStaff({ type: "order", title: `Return to origin · ${order.orderNumber}`, body: `${status} — check the parcel when it’s back${order.payment?.capturedAt ? " and refund the customer" : ""}.`, link: `/admin/orders?q=${order.orderNumber}` });
  if (forward && target === "shipped") emails.orderShipped(updated);
  if (forward && target === "out_for_delivery") emails.orderOutForDelivery(updated);
  if (forward && target === "delivered") emails.orderDelivered(updated);
  return updated;
}

// --- Refunds (admin only) --------------------------------------------------------------------

async function refundOrder(order, { amount, note, reference, by, source = "admin" }) {
  if (!canTransition(order.status, "refunded")) throw new AppError(409, "INVALID_TRANSITION", "Only cancelled, delivered or returned orders can be refunded.");
  if (["pending", "processed"].includes(order.refund?.status)) throw new AppError(409, "REFUND_EXISTS", "A refund has already been started for this order.");
  const value = amount ?? order.amounts.total;
  if (value < 1 || value > order.amounts.total) throw AppError.badRequest("The refund can’t be more than the order total.", [{ path: "amount", message: "Too large" }]);

  if (order.paymentMethod === "razorpay") {
    if (!order.payment?.capturedAt) throw new AppError(409, "NOTHING_TO_REFUND", "Nothing was paid for this order.");
    // Claim the refund first so two clicks (or a click racing the automatic refund) can't refund twice.
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, "refund.status": { $nin: ["pending", "processed"] } },
      { $set: { refund: { status: "pending", amount: value, note } } },
      { new: true }
    );
    if (!claimed) throw new AppError(409, "REFUND_EXISTS", "A refund has already been started for this order.");
    let rz;
    try {
      // receipt ties the refund to the order in the Razorpay dashboard and reports.
      rz = await refundPayment({ paymentId: order.payment.razorpayPaymentId, amount: value, receipt: `rf-${order.orderNumber}`, notes: { orderNumber: order.orderNumber, ...(note ? { reason: note } : {}) } });
    } catch (err) {
      await Order.updateOne({ _id: order._id }, { $set: { "refund.status": "failed", "refund.error": String(err.message).slice(0, 200) } });
      throw err;
    }
    const updated = await Order.findByIdAndUpdate(
      order._id,
      { $set: { "refund.razorpayRefundId": rz.id }, $push: { history: { status: order.status, at: new Date(), source, by, note: `Refund of ${rupees(value)} started` } } },
      { new: true }
    );
    // Razorpay sometimes processes instantly; otherwise the refund.processed webhook finishes the job.
    return rz.status === "processed" ? finaliseRefund(updated, { refundId: rz.id, amount: value }) : updated;
  }

  // COD: paid in cash on delivery, refunded manually by bank transfer / UPI.
  if (order.status !== "delivered") throw new AppError(409, "NOTHING_TO_REFUND", "Nothing was collected for this Cash on Delivery order.");
  if (!reference) throw AppError.badRequest("Enter the bank transfer or UPI reference.", [{ path: "reference", message: "Required for COD refunds" }]);
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: order.status },
    { $set: { status: "refunded", refund: { status: "processed", amount: value, reference, note, processedAt: new Date() } }, $push: { history: { status: "refunded", at: new Date(), source: "admin", by, note } } },
    { new: true }
  );
  if (!updated) throw new AppError(409, "ORDER_CHANGED", "This order was just updated. Please refresh and try again.");
  emails.orderRefunded(updated);
  return updated;
}

// refund.processed webhook (or an instant refund). Partial refunds keep the order's status.
async function finaliseRefund(order, { refundId, amount }) {
  if (order.refund?.status === "processed") return order;
  const full = amount >= order.amounts.total;
  const set = { "refund.status": "processed", "refund.processedAt": new Date(), "refund.amount": amount, "refund.razorpayRefundId": refundId };
  const update = { $set: set };
  if (full && canTransition(order.status, "refunded")) {
    set.status = "refunded";
    update.$push = { history: { status: "refunded", at: new Date(), source: "razorpay" } };
  }
  const updated = await Order.findByIdAndUpdate(order._id, update, { new: true });
  emails.orderRefunded(updated);
  return updated;
}

// refund.failed webhook: the bank/Razorpay couldn't complete it. An admin can start it again.
async function failRefund(order, { refundId, reason }) {
  if (order.refund?.status === "processed") return order;
  const updated = await Order.findByIdAndUpdate(
    order._id,
    { $set: { "refund.status": "failed", "refund.error": String(reason || "Refund failed").slice(0, 200), ...(refundId ? { "refund.razorpayRefundId": refundId } : {}) }, $push: { history: { status: order.status, at: new Date(), source: "razorpay", note: "Refund failed" } } },
    { new: true }
  );
  notifyStaff({ type: "refund", title: `Refund failed for ${order.orderNumber}`, body: String(reason || "Razorpay couldn’t complete the refund — retry it from the order page.").slice(0, 300), link: `/admin/orders?q=${order.orderNumber}` });
  return updated;
}

module.exports = {
  prepareCheckout,
  quoteView,
  placeOrder,
  confirmCod,
  resendCodCode,
  markPaid,
  settleRazorpayPayment,
  reconcilePayment,
  claimPayment,
  resumePayment,
  confirmCheckoutPayment,
  recordPaymentFailure,
  recordDispute,
  cancelOrder,
  expireReservations,
  remindInstantOrders,
  advanceOrder,
  bookShipment,
  bookIndiaPost,
  applyIndiaPostEvent,
  applyTracking,
  refundOrder,
  finaliseRefund,
  failRefund,
  newOrderNumber,
  PREPAID_HOLD_MS,
  COD_HOLD_MS,
};
