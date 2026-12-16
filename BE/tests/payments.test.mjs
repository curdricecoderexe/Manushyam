import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import crypto from "crypto";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerUser, registerAs, bearer } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { Product } = require("../Models/Product.js");
const { Order, IdempotencyKey, WebhookEvent } = require("../Models/Order.js");
const { Notification } = require("../Models/Notification.js");
const { seedCatalog } = require("../Services/seed.js");
const { drainMailQueue } = require("../Services/mailQueue.js");
const webhooks = require("../Services/webhooks.js");

const RZ = { RAZORPAY_KEY_ID: "rzp_test_abc123", RAZORPAY_KEY_SECRET: "rz-key-secret-for-tests", RAZORPAY_WEBHOOK_SECRET: "rz-webhook-secret-for-tests" };
const CRON_SECRET = "cron-secret-for-tests-0123456789";
const app = buildApp({ ...RZ, CRON_SECRET });
const MEN = "MM-MEN-THERAPY"; // ₹499

const realFetch = globalThis.fetch;
let providerCalls;
let providerReplies;

beforeAll(async () => {
  await startDb();
  await Promise.all([Product, Order, IdempotencyKey, WebhookEvent].map((m) => m.syncIndexes()));
});
afterAll(stopDb);
beforeEach(async () => {
  buildApp({ ...RZ, CRON_SECRET });
  await clearDb();
  await seedCatalog();
  providerCalls = [];
  providerReplies = {};
  let rzSeq = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init = {}) => {
    const u = String(url);
    if (!u.includes("razorpay.com")) return realFetch(url, init);
    const body = init.body ? JSON.parse(init.body) : null;
    providerCalls.push({ url: u, method: init.method, body });
    const k = Object.keys(providerReplies).find((p) => u.includes(p));
    let reply = k ? providerReplies[k] : null;
    if (typeof reply === "function") reply = await reply(body, u);
    if (!reply && u.endsWith("/v1/orders")) {
      rzSeq += 1;
      reply = { status: 200, body: { id: `order_PAY${String(rzSeq).padStart(6, "0")}`, amount: body.amount, status: "created" } };
    }
    if (!reply && /\/v1\/orders\/[^/]+\/payments$/.test(u)) reply = { status: 200, body: { entity: "collection", count: 0, items: [] } };
    if (!reply && /\/v1\/payments\/[^/]+$/.test(u) && init.method === "GET") reply = { status: 404, body: { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } } };
    reply ??= { status: 500, body: { error: { description: "unexpected call" } } };
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(async () => {
  await drainMailQueue();
  vi.restoreAllMocks();
});

const key = () => crypto.randomUUID();
const sign = (secret, payload) => crypto.createHmac("sha256", secret).update(payload).digest("hex");

function hook(event, { eventId = key() } = {}) {
  const raw = JSON.stringify(event);
  return request(app).post("/api/webhooks/razorpay").set("Content-Type", "application/json").set("X-Razorpay-Signature", sign(RZ.RAZORPAY_WEBHOOK_SECRET, raw)).set("X-Razorpay-Event-Id", eventId).send(raw);
}

async function pendingOrder() {
  const s = await registerUser(app);
  const h = bearer(s.accessToken);
  const addr = await request(app).post("/api/addresses").set(h).send({ fullName: "Ananya Sharma", phone: "9876543210", line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001" });
  await request(app).put("/api/cart/items").set(h).send({ sku: MEN, qty: 2 });
  const res = await request(app).post("/api/orders").set(h).set("Idempotency-Key", key()).send({ addressId: addr.body.address.id, deliveryMethod: "standard", paymentMethod: "razorpay", expectedTotal: 99800 });
  expect(res.status).toBe(201);
  return Order.findOne({ orderNumber: res.body.order.orderNumber });
}

const paymentEntity = (order, over = {}) => ({
  id: "pay_PAY000001",
  order_id: order.payment.razorpayOrderId,
  amount: order.amounts.total,
  currency: "INR",
  status: "captured",
  method: "upi",
  email: "ananya@example.com",
  contact: "+919876543210",
  vpa: "ananya@okbank",
  card: { last4: "4242", name: "Ananya" },
  ...over,
});
const captured = (order, over) => ({ event: "payment.captured", created_at: Math.floor(Date.now() / 1000), payload: { payment: { entity: paymentEntity(order, over) } } });

async function paidOrder() {
  const order = await pendingOrder();
  expect((await hook(captured(order))).body.result).toBe("processed");
  return Order.findById(order._id);
}

describe("webhook inbox", () => {
  it("logs each verified event with a minimal, PII-free payload and links it to the order", async () => {
    const order = await paidOrder();
    const ev = await WebhookEvent.findOne({ provider: "razorpay", type: "payment.captured" }).lean();
    expect(ev).toMatchObject({ status: "processed", attempts: 1, orderNumber: order.orderNumber });
    expect(ev.refs).toEqual(expect.arrayContaining(["pay_PAY000001", order.payment.razorpayOrderId]));
    const stored = JSON.stringify(ev.payload);
    expect(stored).toContain("pay_PAY000001");
    for (const secret of ["ananya@example.com", "9876543210", "okbank", "4242"]) expect(stored).not.toContain(secret);

    // Unknown types are acknowledged and recorded as ignored.
    expect((await hook({ event: "payment.downtime.started", payload: {} })).body.result).toBe("ignored");
    expect(await WebhookEvent.countDocuments({ status: "ignored" })).toBe(1);
  });

  it("answers 5xx when an event fails, keeps it as failed, and applies it on Razorpay's redelivery", async () => {
    const order = await pendingOrder();
    const event = { event: "payment.authorized", payload: { payment: { entity: paymentEntity(order, { status: "authorized" }) } } };
    // Capture fails and the payment can't be read back → the handler throws.
    const first = await hook(event, { eventId: "evt_RETRY1" });
    expect(first.status).toBeGreaterThanOrEqual(500);
    let ev = await WebhookEvent.findOne({ eventId: "evt_RETRY1" });
    expect(ev).toMatchObject({ status: "failed", attempts: 1 });
    expect(ev.lastError).toBeTruthy();
    expect(ev.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect((await Order.findById(order._id)).status).toBe("payment_pending");

    providerReplies["/capture"] = { status: 200, body: paymentEntity(order) };
    const second = await hook(event, { eventId: "evt_RETRY1" });
    expect(second.body.result).toBe("processed");
    ev = await WebhookEvent.findOne({ eventId: "evt_RETRY1" });
    expect(ev).toMatchObject({ status: "processed", attempts: 2 });
    expect(ev.lastError).toBeUndefined();
    expect((await Order.findById(order._id)).status).toBe("paid");
    // A third delivery of the same event changes nothing.
    expect((await hook(event, { eventId: "evt_RETRY1" })).body.result).toBe("duplicate");
  });

  it("answers within the time budget and finishes slow work in the background", async () => {
    const order = await pendingOrder();
    let release;
    const gate = new Promise((r) => (release = r));
    providerReplies["/capture"] = async () => {
      await gate;
      return { status: 200, body: paymentEntity(order) };
    };
    const minimal = webhooks.minimiseRazorpay({ event: "payment.authorized", payload: { payment: { entity: paymentEntity(order, { status: "authorized" }) } } });
    const result = await webhooks.receive({ provider: "razorpay", eventId: "evt_SLOW", type: "payment.authorized", payload: minimal.event, refs: minimal.refs }, { budgetMs: 50 });
    expect(result).toBe("queued");
    expect((await WebhookEvent.findOne({ eventId: "evt_SLOW" })).status).toBe("processing");
    release();
    await vi.waitFor(async () => expect((await WebhookEvent.findOne({ eventId: "evt_SLOW" })).status).toBe("processed"), { timeout: 5000 });
    expect((await Order.findById(order._id)).status).toBe("paid");
  });

  it("retries due failures from the cron (with backoff) and reclaims stuck events", async () => {
    const order = await pendingOrder();
    const event = { event: "payment.authorized", payload: { payment: { entity: paymentEntity(order, { status: "authorized" }) } } };
    expect((await hook(event, { eventId: "evt_CRON1" })).status).toBeGreaterThanOrEqual(500);
    const cron = () => request(app).post("/api/cron/webhooks-retry").set("x-cron-secret", CRON_SECRET);
    expect((await request(app).post("/api/cron/webhooks-retry")).status).toBe(401);

    // Not due yet.
    expect((await cron()).body).toEqual({ retried: 0, processed: 0, failed: 0 });
    await WebhookEvent.updateOne({ eventId: "evt_CRON1" }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
    // Still failing → attempts go up and the next try moves further out.
    expect((await cron()).body).toEqual({ retried: 1, processed: 0, failed: 1 });
    const ev = await WebhookEvent.findOne({ eventId: "evt_CRON1" });
    expect(ev.attempts).toBe(2);
    expect(ev.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(webhooks.backoffMs(1));

    providerReplies["/capture"] = { status: 200, body: paymentEntity(order) };
    await WebhookEvent.updateOne({ eventId: "evt_CRON1" }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
    expect((await cron()).body).toEqual({ retried: 1, processed: 1, failed: 0 });
    expect((await Order.findById(order._id)).status).toBe("paid");

    // An event a crashed process left "processing" is picked up once its lock is stale.
    await WebhookEvent.create({ provider: "razorpay", eventId: "evt_STUCK", type: "payment.failed", status: "processing", attempts: 1, lockedAt: new Date(Date.now() - webhooks.STALE_LOCK_MS - 1000), payload: { event: "payment.failed", payload: {} } });
    expect((await cron()).body).toMatchObject({ retried: 1, processed: 1 });
    expect((await WebhookEvent.findOne({ eventId: "evt_STUCK" })).status).toBe("processed");
  });

  it("tells the team once an event has used up its attempts", async () => {
    await WebhookEvent.create({ provider: "razorpay", eventId: "evt_LAST", type: "payment.authorized", status: "failed", attempts: webhooks.MAX_ATTEMPTS - 1, nextAttemptAt: new Date(Date.now() - 1000), payload: { event: "payment.authorized", payload: { payment: { entity: { id: "pay_X", order_id: "order_UNKNOWN", amount: 100, status: "captured" } } } } });
    const admin = await registerAs(app, "admin");
    // An unknown Razorpay order is a no-op, not a failure; force one by making the handler throw.
    const spy = vi.spyOn(Order, "findOne").mockRejectedValueOnce(new Error("db down"));
    await request(app).post("/api/cron/webhooks-retry").set("x-cron-secret", CRON_SECRET);
    spy.mockRestore();
    const ev = await WebhookEvent.findOne({ eventId: "evt_LAST" });
    expect(ev).toMatchObject({ status: "failed", attempts: webhooks.MAX_ATTEMPTS });
    expect(ev.nextAttemptAt).toBeUndefined();
    await vi.waitFor(async () => expect(await Notification.countDocuments({ user: admin.user.id, title: /keeps failing/ })).toBe(1));
  });
});

describe("disputes", () => {
  const disputeEvent = (order, status, at, over = {}) => ({
    event: `payment.dispute.${status}`,
    created_at: at,
    payload: { dispute: { entity: { id: "disp_PAY1", payment_id: order.payment.razorpayPaymentId, amount: 99800, reason_code: "fraudulent", reason_description: "Customer says they didn’t pay", respond_by: Math.floor(Date.now() / 1000) + 7 * 86400, phase: "chargeback", status, ...over } } },
  });

  it("tracks the dispute lifecycle on the order and ignores out-of-order deliveries", async () => {
    const admin = await registerAs(app, "admin");
    const order = await paidOrder();
    const t = Math.floor(Date.now() / 1000);
    await hook(disputeEvent(order, "created", t));
    let o = await Order.findById(order._id);
    expect(o.payment.dispute).toMatchObject({ id: "disp_PAY1", status: "open", amount: 99800, phase: "chargeback" });
    expect(o.payment.dispute.respondBy).toBeInstanceOf(Date);

    await hook(disputeEvent(order, "won", t + 100));
    // A late retry of an earlier state doesn't undo the outcome.
    await hook(disputeEvent(order, "under_review", t + 50));
    o = await Order.findById(order._id);
    expect(o.payment.dispute.status).toBe("won");
    expect(o.history.filter((h) => /dispute/i.test(h.note ?? "")).map((h) => h.note)).toEqual([expect.stringMatching(/opened/), expect.stringMatching(/won/)]);
    await vi.waitFor(async () => expect(await Notification.countDocuments({ user: admin.user.id, type: "payment", title: /Dispute won|dispute opened/i })).toBe(2));

    // The admin order view carries the dispute.
    const view = await request(app).get(`/api/admin/orders/${order._id}`).set(bearer(admin.accessToken));
    expect(view.body.order.payment.dispute.status).toBe("won");
  });
});

describe("admin payments console", () => {
  it("shows Razorpay set-up and webhook health without secrets (admins only)", async () => {
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    await paidOrder();
    expect((await request(app).get("/api/admin/payments/status").set(staff)).status).toBe(403);
    const res = await request(app).get("/api/admin/payments/status").set(admin);
    expect(res.status).toBe(200);
    expect(res.body.razorpay).toMatchObject({ configured: true, mode: "test", autoRefundOnCancel: true, webhookPath: "/api/webhooks/razorpay" });
    expect(res.body.razorpay.events).toContain("payment.dispute.lost");
    expect(res.body.webhooks.last24h.processed).toBe(1);
    expect(res.body.webhooks.lastReceivedAt.razorpay).toBeTruthy();
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(RZ.RAZORPAY_KEY_SECRET);
    expect(text).not.toContain(RZ.RAZORPAY_WEBHOOK_SECRET);
  });

  it("lists, filters, shows and replays webhook events", async () => {
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const paid = await paidOrder();
    const pending = await pendingOrder();
    const event = { event: "payment.authorized", payload: { payment: { entity: paymentEntity(pending, { id: "pay_PAY000002", status: "authorized" }) } } };
    expect((await hook(event)).status).toBeGreaterThanOrEqual(500);

    const all = await request(app).get("/api/admin/payments/webhooks").set(admin);
    expect(all.body.total).toBe(2);
    expect(all.body.types).toEqual(["payment.authorized", "payment.captured"]);
    expect(all.body.events[0].payload).toBeUndefined();

    const failed = await request(app).get("/api/admin/payments/webhooks?status=failed").set(admin);
    expect(failed.body.events).toHaveLength(1);
    expect(failed.body.events[0]).toMatchObject({ type: "payment.authorized", status: "failed", orderNumber: pending.orderNumber });
    const byOrder = await request(app).get(`/api/admin/payments/webhooks?q=${paid.orderNumber}`).set(admin);
    expect(byOrder.body.events.map((e) => e.type)).toEqual(["payment.captured"]);
    const byPayment = await request(app).get("/api/admin/payments/webhooks?q=pay_PAY000002").set(admin);
    expect(byPayment.body.total).toBe(1);
    expect((await request(app).get("/api/admin/payments/webhooks?status=nope").set(admin)).status).toBe(400);

    const id = failed.body.events[0].id;
    const detail = await request(app).get(`/api/admin/payments/webhooks/${id}`).set(admin);
    expect(detail.body.event.payload.payload.payment.entity.id).toBe("pay_PAY000002");

    // Replaying while Razorpay still fails keeps it failed (with the reason); then it goes through.
    const again = await request(app).post(`/api/admin/payments/webhooks/${id}/replay`).set(admin);
    expect(again.body.event).toMatchObject({ status: "failed", attempts: 2 });
    providerReplies["/capture"] = { status: 200, body: paymentEntity(pending, { id: "pay_PAY000002" }) };
    const ok = await request(app).post(`/api/admin/payments/webhooks/${id}/replay`).set(admin);
    expect(ok.body.event).toMatchObject({ status: "processed", attempts: 3 });
    expect((await Order.findById(pending._id)).status).toBe("paid");
    const done = await request(app).post(`/api/admin/payments/webhooks/${id}/replay`).set(admin);
    expect(done.status).toBe(409);
  });

  it("checks an unpaid order with Razorpay on demand and lists its payment attempts", async () => {
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await pendingOrder();

    const nothing = await request(app).post(`/api/admin/orders/${order._id}/reconcile`).set(staff);
    expect(nothing.body).toMatchObject({ result: "unpaid", order: { status: "payment_pending" } });

    // The webhook never arrived, but Razorpay has a failed attempt and a captured payment.
    providerReplies[`/orders/${order.payment.razorpayOrderId}/payments`] = {
      status: 200,
      body: { items: [paymentEntity(order, { id: "pay_FAIL1", status: "failed", error_description: "Bank declined" }), paymentEntity(order, { id: "pay_OK1" })] },
    };
    const res = await request(app).post(`/api/admin/orders/${order._id}/reconcile`).set(staff);
    expect(res.body).toMatchObject({ result: "paid", order: { status: "paid", payment: { razorpayPaymentId: "pay_OK1" } } });
    expect((await request(app).post(`/api/admin/orders/${order._id}/reconcile`).set(staff)).body.result).toBe("already_paid");

    expect((await request(app).get(`/api/admin/orders/${order._id}/payments`).set(staff)).status).toBe(403);
    const list = await request(app).get(`/api/admin/orders/${order._id}/payments`).set(admin);
    expect(list.body.payments.map((p) => [p.id, p.status, p.error])).toEqual([
      ["pay_FAIL1", "failed", "Bank declined"],
      ["pay_OK1", "captured", null],
    ]);
    expect(JSON.stringify(list.body)).not.toContain("ananya@example.com");
  });
});
