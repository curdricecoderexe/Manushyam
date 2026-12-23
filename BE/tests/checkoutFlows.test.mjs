import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import crypto from "crypto";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerUser, registerAs, bearer } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { Product } = require("../Models/Product.js");
const { Order, IdempotencyKey, WebhookEvent } = require("../Models/Order.js");
const { DeliverySettings, PincodeRule } = require("../Models/Delivery.js");
const { IntegrationSettings } = require("../Models/Shipping.js");
const { seedCatalog } = require("../Services/seed.js");
const { drainMailQueue } = require("../Services/mailQueue.js");
const { instantOption } = require("../Services/delivery.js");
const { getEnv } = require("../Config/runtime.js");
const { remindInstantOrders } = require("../Services/orders.js");

const RZ = { RAZORPAY_KEY_ID: "rzp_test_abc123", RAZORPAY_KEY_SECRET: "rz-key-secret-for-tests", RAZORPAY_WEBHOOK_SECRET: "rz-webhook-secret-for-tests" };
let app = buildApp(RZ);
const MEN = "MM-MEN-THERAPY"; // ₹499
const realFetch = globalThis.fetch;
let payments;

beforeAll(async () => {
  await startDb();
  await Promise.all([Product, Order, IdempotencyKey, WebhookEvent, PincodeRule].map((m) => m.syncIndexes()));
});
afterAll(stopDb);
beforeEach(async () => {
  app = buildApp(RZ);
  await clearDb();
  await seedCatalog();
  payments = {};
  let seq = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init = {}) => {
    const u = String(url);
    if (!u.includes("razorpay.com")) return realFetch(url, init);
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (u.endsWith("/v1/orders")) {
      seq += 1;
      return json(200, { id: `order_CLM${String(seq).padStart(6, "0")}`, amount: JSON.parse(init.body).amount, status: "created" });
    }
    if (/\/v1\/orders\/[^/]+\/payments$/.test(u)) return json(200, { items: Object.values(payments).filter((p) => u.includes(p.order_id)) });
    const cap = /\/v1\/payments\/([^/]+)\/capture$/.exec(u);
    if (cap) {
      payments[cap[1]] = { ...payments[cap[1]], status: "captured", captured: true };
      return json(200, payments[cap[1]]);
    }
    const refund = /\/v1\/payments\/([^/]+)\/refund$/.exec(u);
    if (refund) return json(200, { id: `rfnd_${refund[1].slice(4)}`, status: "pending" });
    const get = /\/v1\/payments\/([^/]+)$/.exec(u);
    if (get) return payments[get[1]] ? json(200, payments[get[1]]) : json(400, { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } });
    return json(500, { error: { description: "unexpected call" } });
  });
});
afterEach(async () => {
  await drainMailQueue();
  vi.restoreAllMocks();
});

const key = () => crypto.randomUUID();

async function customer() {
  const s = await registerUser(app);
  const h = bearer(s.accessToken);
  const addr = await request(app).post("/api/addresses").set(h).send({ fullName: "Ananya Sharma", phone: "9876543210", line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001" });
  return { h, addressId: addr.body.address.id };
}

async function pendingOrder() {
  const c = await customer();
  await request(app).put("/api/cart/items").set(c.h).send({ sku: MEN, qty: 2 });
  const res = await request(app).post("/api/orders").set(c.h).set("Idempotency-Key", key()).send({ addressId: c.addressId, deliveryMethod: "standard", paymentMethod: "razorpay", expectedTotal: 99800 });
  expect(res.status).toBe(201);
  return { ...c, res, order: await Order.findOne({ orderNumber: res.body.order.orderNumber }) };
}

const pay = (order, over = {}) => ({ id: "pay_CLAIM00001", entity: "payment", order_id: order.payment.razorpayOrderId, amount: order.amounts.total, currency: "INR", status: "captured", method: "upi", captured: true, notes: {}, ...over });

describe("pasting a Razorpay payment id", () => {
  it("checkout hands Razorpay the order number and a timeout matching the stock hold", async () => {
    const { res } = await pendingOrder();
    expect(res.body.next.notes).toEqual({ orderNumber: res.body.order.orderNumber });
    expect(res.body.next.timeout).toBeGreaterThan(500);
    expect(res.body.next.timeout).toBeLessThanOrEqual(600);
    expect(res.body.order.canClaimPayment).toBe(true);
    expect(res.body.order.canResumePayment).toBe(true);
  });

  it("confirms an order the customer paid for when the callback and webhook were missed", async () => {
    const { h, order } = await pendingOrder();
    payments.pay_CLAIM00001 = pay(order);
    const res = await request(app).post(`/api/orders/${order.orderNumber}/payment/claim`).set(h).send({ paymentId: "pay_CLAIM00001" });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe("paid");
    expect(res.body.order.status).toBe("paid");
    expect(res.body.order.canClaimPayment).toBe(false);
    const saved = await Order.findById(order._id);
    expect(saved.payment.razorpayPaymentId).toBe("pay_CLAIM00001");
    expect(saved.history.at(-1).note).toMatch(/entered by hand/);
    // Pasting it again is harmless.
    const again = await request(app).post(`/api/orders/${order.orderNumber}/payment/claim`).set(h).send({ paymentId: "pay_CLAIM00001" });
    expect(again.body.result).toBe("already_paid");
  });

  it("captures an authorised payment and revives an order that had already expired", async () => {
    const { h, order } = await pendingOrder();
    await request(app).post(`/api/orders/${order.orderNumber}/payment/abandon`).set(h);
    expect((await Order.findById(order._id)).status).toBe("cancelled");
    payments.pay_CLAIM00001 = pay(order, { status: "authorized", captured: false });
    const res = await request(app).post(`/api/orders/${order.orderNumber}/payment/claim`).set(h).send({ paymentId: "pay_CLAIM00001" });
    expect(res.body).toMatchObject({ result: "paid", order: { status: "paid" } });
  });

  it("refuses unknown, failed, short, foreign and already-used payments without touching the order", async () => {
    const { h, order } = await pendingOrder();
    const claim = (paymentId) => request(app).post(`/api/orders/${order.orderNumber}/payment/claim`).set(h).send({ paymentId });

    expect((await claim("pay_NOPE000001")).body.error.code).toBe("PAYMENT_NOT_FOUND");
    payments.pay_FAILED0001 = pay(order, { id: "pay_FAILED0001", status: "failed", captured: false });
    expect((await claim("pay_FAILED0001")).body.error.code).toBe("PAYMENT_FAILED");
    payments.pay_SHORT00001 = pay(order, { id: "pay_SHORT00001", amount: 100 });
    expect((await claim("pay_SHORT00001")).body.error.code).toBe("PAYMENT_MISMATCH");
    payments.pay_OTHER00001 = pay(order, { id: "pay_OTHER00001", order_id: "order_SOMEONEELSE", notes: { orderNumber: order.orderNumber } });
    expect((await claim("pay_OTHER00001")).body.error.code).toBe("PAYMENT_OTHER_ORDER");
    await Order.create({ ...order.toObject(), _id: undefined, orderNumber: "MM260101-ZZZZZ", invoiceNumber: undefined, payment: { razorpayOrderId: "order_OLDONE0001", razorpayPaymentId: "pay_USED000001", capturedAt: new Date() } });
    expect((await claim("pay_USED000001")).body.error.code).toBe("PAYMENT_ALREADY_USED");
    expect((await claim("not-a-payment")).status).toBe(400);
    expect((await Order.findById(order._id)).status).toBe("payment_pending");
  });

  it("without a payment id, just asks Razorpay again", async () => {
    const { h, order } = await pendingOrder();
    const none = await request(app).post(`/api/orders/${order.orderNumber}/payment/claim`).set(h).send({});
    expect(none.body.result).toBe("unpaid");
    payments.pay_CLAIM00001 = pay(order);
    const later = await request(app).post(`/api/orders/${order.orderNumber}/payment/claim`).set(h).send({});
    expect(later.body).toMatchObject({ result: "paid", order: { status: "paid" } });
  });

  it("another customer can't claim on someone else's order", async () => {
    const { order } = await pendingOrder();
    const other = await customer();
    payments.pay_CLAIM00001 = pay(order);
    const res = await request(app).post(`/api/orders/${order.orderNumber}/payment/claim`).set(other.h).send({ paymentId: "pay_CLAIM00001" });
    expect(res.status).toBe(404);
  });

  it("staff apply a payment-link payment noting the order; only admins may apply an unlinked one", async () => {
    const { order } = await pendingOrder();
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    payments.pay_LINK000001 = pay(order, { id: "pay_LINK000001", order_id: "order_PLINK00001", notes: { orderNumber: order.orderNumber } });
    payments.pay_LOOSE00001 = pay(order, { id: "pay_LOOSE00001", order_id: "order_PLINK00002" });

    const loose = await request(app).post(`/api/admin/orders/${order._id}/payment/claim`).set(staff).send({ paymentId: "pay_LOOSE00001", allowUnlinked: true });
    expect(loose.status).toBe(403);
    const link = await request(app).post(`/api/admin/orders/${order._id}/payment/claim`).set(staff).send({ paymentId: "pay_LINK000001" });
    expect(link.status).toBe(200);
    expect(link.body).toMatchObject({ result: "paid", order: { status: "paid", payment: { razorpayPaymentId: "pay_LINK000001" } } });

    const second = await pendingOrder();
    payments.pay_LOOSE00002 = pay(second.order, { id: "pay_LOOSE00002", order_id: "order_PLINK00003" });
    const refused = await request(app).post(`/api/admin/orders/${second.order._id}/payment/claim`).set(admin).send({ paymentId: "pay_LOOSE00002" });
    expect(refused.body.error.code).toBe("PAYMENT_OTHER_ORDER");
    const forced = await request(app).post(`/api/admin/orders/${second.order._id}/payment/claim`).set(admin).send({ paymentId: "pay_LOOSE00002", allowUnlinked: true });
    expect(forced.body).toMatchObject({ result: "paid", order: { status: "paid" } });
  });

  it("a second, different payment that loses the race is refunded", async () => {
    const { order } = await pendingOrder();
    payments.pay_FIRST00001 = pay(order, { id: "pay_FIRST00001" });
    payments.pay_SECOND0001 = pay(order, { id: "pay_SECOND0001" });
    const orders = require("../Services/orders.js");
    await Promise.all([orders.markPaid({ razorpayOrderId: order.payment.razorpayOrderId, paymentId: "pay_FIRST00001", amount: order.amounts.total, source: "razorpay" }), orders.markPaid({ razorpayOrderId: order.payment.razorpayOrderId, paymentId: "pay_SECOND0001", amount: order.amounts.total, source: "razorpay" })]);
    const saved = await Order.findById(order._id);
    expect(saved.status).toBe("paid");
    expect(saved.payment.duplicateRefunds).toHaveLength(1);
    expect(saved.payment.duplicateRefunds[0].paymentId).not.toBe(saved.payment.razorpayPaymentId);
  });

  it("reopens the payment window for an order still waiting for payment", async () => {
    const { h, order } = await pendingOrder();
    const res = await request(app).post(`/api/orders/${order.orderNumber}/payment/resume`).set(h);
    expect(res.status).toBe(200);
    expect(res.body.next).toMatchObject({ type: "razorpay", razorpayOrderId: order.payment.razorpayOrderId, amount: 99800 });
    await Order.updateOne({ _id: order._id }, { $set: { reservedUntil: new Date(Date.now() - 1000) } });
    expect((await request(app).post(`/api/orders/${order.orderNumber}/payment/resume`).set(h)).body.error.code).toBe("ORDER_EXPIRED");
  });
});

describe("instant delivery", () => {
  // 11:00 IST on a Wednesday, and 20:00 IST the same day.
  const OPEN = new Date("2026-12-16T05:30:00Z");
  const LATE = new Date("2026-12-16T14:30:00Z");
  const settings = { instant: { enabled: true, fee: 14900, etaHours: { min: 2, max: 4 }, opensAt: "09:00", cutoffAt: "18:00", days: [1, 2, 3, 4, 5, 6], codAvailable: false, maxOrder: 0, maxWeightGrams: 0 } };

  it("is offered only to opted-in PIN codes, within hours, under the limits", () => {
    const rule = { instantAvailable: true };
    const on = instantOption({ settings, rule, subtotal: 1000, weightGrams: 500, now: OPEN });
    expect(on.method).toMatchObject({ id: "instant", fee: 14900, etaLabel: "Today, within 2–4 hours", codAvailable: false });
    expect(on.method.promisedBy.getTime()).toBe(OPEN.getTime() + 4 * 3600 * 1000);
    expect(instantOption({ settings, rule, subtotal: 1000, weightGrams: 500, now: LATE }).unavailable.reason).toBe("Instant delivery runs 9 AM–6 PM, Mon–Sat.");
    expect(instantOption({ settings, rule: { instantAvailable: false }, subtotal: 1000, weightGrams: 500, now: OPEN })).toBeNull();
    expect(instantOption({ settings: { instant: { ...settings.instant, maxOrder: 500 } }, rule, subtotal: 1000, weightGrams: 500, now: OPEN }).unavailable.reason).toMatch(/up to ₹5/);
    // Sunday
    expect(instantOption({ settings, rule, subtotal: 1000, weightGrams: 500, now: new Date("2026-12-20T05:30:00Z") }).unavailable).toBeTruthy();
  });

  it("places an instant order, refuses COD for it, ships with a local rider and reminds staff", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: OPEN });
    try {
      await DeliverySettings.create({ _id: "delivery", instant: settings.instant });
      await PincodeRule.create({ pincode: "560", instantAvailable: true });
      const c = await customer();
      await request(app).put("/api/cart/items").set(c.h).send({ sku: MEN, qty: 1 });
      const quote = await request(app).post("/api/checkout/quote").set(c.h).send({ addressId: c.addressId, deliveryMethod: "instant", paymentMethod: "cod" });
      expect(quote.body.delivery.methods.map((m) => m.id)).toEqual(["standard", "instant"]);
      expect(quote.body.selection).toMatchObject({ deliveryMethod: "instant", shipping: 14900 });
      expect(quote.body.payment.cod).toMatchObject({ available: false, reason: expect.stringMatching(/instant delivery/) });

      const cod = await request(app).post("/api/orders").set(c.h).set("Idempotency-Key", key()).send({ addressId: c.addressId, deliveryMethod: "instant", paymentMethod: "cod", expectedTotal: 49900 + 14900 });
      expect(cod.body.error.code).toBe("COD_UNAVAILABLE");
      const placed = await request(app).post("/api/orders").set(c.h).set("Idempotency-Key", key()).send({ addressId: c.addressId, deliveryMethod: "instant", paymentMethod: "razorpay", expectedTotal: 49900 + 14900 });
      expect(placed.status).toBe(201);
      const order = await Order.findOne({ orderNumber: placed.body.order.orderNumber });
      expect(order.delivery.method).toBe("instant");
      expect(order.delivery.promisedBy.getTime()).toBe(OPEN.getTime() + 4 * 3600 * 1000);

      payments.pay_INSTANT001 = pay(order, { id: "pay_INSTANT001" });
      await request(app).post(`/api/orders/${order.orderNumber}/payment/claim`).set(c.h).send({ paymentId: "pay_INSTANT001" });
      const staff = bearer((await registerAs(app, "staff")).accessToken);
      const packed = await request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "packed" });
      expect(packed.status).toBe(200);
      expect(packed.body.order.shipment).toMatchObject({ partner: "local" });
      const shipped = await request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "out_for_delivery", shipment: { riderName: "Ravi", riderPhone: "9876501234" } });
      expect(shipped.status, JSON.stringify(shipped.body)).toBe(200);
      const mine = await request(app).get(`/api/orders/${order.orderNumber}`).set(c.h);
      expect(mine.body.order.shipment.rider).toEqual({ name: "Ravi", phone: "9876501234" });

      // Reminder for an instant order that hasn't left by its promised time (sent once).
      const late = await Order.create({ ...order.toObject(), _id: undefined, orderNumber: "MM261216-LATE1", invoiceNumber: undefined, status: "paid", payment: {}, shipment: { events: [], log: [] }, delivery: { ...order.delivery.toObject?.() ?? order.delivery, reminderSentAt: undefined } });
      expect(await remindInstantOrders(new Date(OPEN.getTime() + 3.5 * 3600 * 1000))).toBe(1);
      expect(await remindInstantOrders(new Date(OPEN.getTime() + 3.6 * 3600 * 1000))).toBe(0);
      expect((await Order.findById(late._id)).delivery.reminderSentAt).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("integration settings (Shiprocket / India Post) from the admin panel", () => {
  it("saves settings over the environment, encrypts secrets and never returns them", async () => {
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const view = await request(app).get("/api/admin/integrations").set(admin);
    expect(view.status).toBe(200);
    expect(view.body.status.shiprocket.configured).toBe(false);
    expect(view.body.fields.find((f) => f.key === "SHIPROCKET_PICKUP_PIN")).toMatchObject({ value: "560001", source: "default" });

    const bad = await request(app).put("/api/admin/integrations").set(admin).send({ values: { SHIPROCKET_EMAIL: "ops@example.com" } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details[0].path).toBe("SHIPROCKET_PASSWORD");
    const badPin = await request(app).put("/api/admin/integrations").set(admin).send({ values: { SHIPROCKET_PICKUP_PIN: "12" } });
    expect(badPin.body.error.details[0].path).toBe("SHIPROCKET_PICKUP_PIN");

    const ok = await request(app)
      .put("/api/admin/integrations")
      .set(admin)
      .send({ values: { SHIPROCKET_EMAIL: "ops@example.com", SHIPROCKET_PASSWORD: "sr-api-password", SHIPROCKET_WEBHOOK_TOKEN: "a-long-webhook-token-123", SHIPROCKET_PICKUP_PIN: "560034", INDIAPOST_ENABLED: true } });
    expect(ok.status).toBe(200);
    expect(ok.body.status.shiprocket.configured).toBe(true);
    expect(ok.body.status.indiaPost.enabled).toBe(true);
    const pw = ok.body.fields.find((f) => f.key === "SHIPROCKET_PASSWORD");
    expect(pw).toMatchObject({ secret: true, isSet: true, value: null, source: "saved" });
    expect(JSON.stringify(ok.body)).not.toContain("sr-api-password");
    const stored = await IntegrationSettings.findById("integrations").lean();
    expect(JSON.stringify(stored)).not.toContain("sr-api-password");
    expect(stored.secrets.SHIPROCKET_PASSWORD).toMatch(/^v1:/);

    // Applied straight away: the India Post sender PIN follows the new pickup PIN.
    expect(getEnv()).toMatchObject({ SHIPROCKET_EMAIL: "ops@example.com", SHIPROCKET_PASSWORD: "sr-api-password", SHIPROCKET_PICKUP_PIN: "560034", INDIAPOST_SENDER_PIN: "560034", INDIAPOST_ENABLED: true });

    // Leaving a secret out keeps it; clearing a value falls back to the environment.
    const keep = await request(app).put("/api/admin/integrations").set(admin).send({ values: { SHIPROCKET_PICKUP_LOCATION: "Warehouse" } });
    expect(keep.status).toBe(200);
    expect(getEnv().SHIPROCKET_PASSWORD).toBe("sr-api-password");
    const cleared = await request(app).put("/api/admin/integrations").set(admin).send({ values: { SHIPROCKET_EMAIL: "", SHIPROCKET_PASSWORD: "", SHIPROCKET_WEBHOOK_TOKEN: null } });
    expect(cleared.status).toBe(200);
    expect(getEnv().SHIPROCKET_EMAIL).toBeUndefined();

    const staff = bearer((await registerAs(app, "staff")).accessToken);
    expect((await request(app).get("/api/admin/integrations").set(staff)).status).toBe(403);
    expect((await request(app).put("/api/admin/integrations").set(admin).send({ values: { RAZORPAY_KEY_SECRET: "x" } })).status).toBe(400);
  });
});
