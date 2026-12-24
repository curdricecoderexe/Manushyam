import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerUser, registerAs, bearer } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { Order } = require("../Models/Order.js");
const { Product } = require("../Models/Product.js");
const { seedCatalog } = require("../Services/seed.js");
const { resetShiprocketCache } = require("../Services/shiprocket.js");

const ENV = {
  SHIPROCKET_EMAIL: "ops@example.com",
  SHIPROCKET_PASSWORD: "pw",
  SHIPROCKET_WEBHOOK_TOKEN: "sr-webhook-token-0123",
  SHIPROCKET_PICKUP_LOCATION: "Warehouse",
  RAZORPAY_KEY_ID: "rzp_test_abc123",
  RAZORPAY_KEY_SECRET: "rz-key-secret-for-tests",
  RAZORPAY_WEBHOOK_SECRET: "rz-webhook-secret-for-tests",
};
const app = buildApp(ENV);
const realFetch = globalThis.fetch;
let calls = [];
let replies = {};
let n = 0;

async function order(user, { status = "shipped", shipment = {}, extra = {} } = {}) {
  n += 1;
  const product = await Product.findOne({ "variants.sku": "MM-MEN-THERAPY" });
  return Order.create({
    orderNumber: `MM261201-S${String(n).padStart(4, "0")}`,
    user,
    email: "c@example.com",
    items: [{ product: product._id, sku: "MM-MEN-THERAPY", name: product.name, variantLabel: "Kit", price: 49900, qty: 1, lineTotal: 49900 }],
    address: { fullName: "Asha Rao", phone: "9876543210", line1: "x", city: "Chennai", state: "Tamil Nadu", pincode: "600001" },
    amounts: { subtotal: 49900, total: 49900 },
    paymentMethod: "razorpay",
    status,
    history: [{ status, at: new Date(), source: "system" }],
    holdsStock: false,
    invoiceNumber: `MM/26-27/S${n}`,
    shipment: { partner: "shiprocket", shiprocketOrderId: `90${n}`, awb: `AWB${n}`, courier: "Delhivery", ...shipment },
    ...extra,
  });
}

beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => {
  buildApp(ENV);
  await clearDb();
  await seedCatalog();
  resetShiprocketCache();
  calls = [];
  replies = {
    "shiprocket.in/v1/external/auth/login": { body: { token: "sr-jwt" } },
    "/account/details/wallet-balance": { body: { data: { balance_amount: "1234.50" } } },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init = {}) => {
    const u = String(url);
    if (!u.includes("shiprocket.in") && !u.includes("api.razorpay.com")) return realFetch(url, init);
    calls.push({ url: u, method: init.method ?? "GET" });
    const k = Object.keys(replies)
      .filter((x) => u.includes(x))
      .sort((a, b) => b.length - a.length)[0];
    const reply = k ? replies[k] : { status: 500, body: { message: "unexpected call" } };
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => vi.restoreAllMocks());

describe("Shiprocket account page", () => {
  it("reads the wallet balance in paise for admins only, with the recharge link", async () => {
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    expect((await request(app).get("/api/admin/shiprocket/wallet").set(staff)).status).toBe(403);
    const res = await request(app).get("/api/admin/shiprocket/wallet").set(admin);
    expect(res.body).toMatchObject({ configured: true, balance: 123450, rechargeUrl: expect.stringMatching(/^https:\/\/app\.shiprocket\.in\//) });

    replies["/account/details/wallet-balance"] = { status: 500, body: { message: "Down" } };
    resetShiprocketCache();
    const down = await request(app).get("/api/admin/shiprocket/wallet").set(admin);
    expect(down.status).toBe(200);
    expect(down.body).toMatchObject({ configured: true, error: expect.any(String) });
    expect(down.body.balance).toBeUndefined();
  });

  it("lists Shiprocket shipments with items and status, filtered by group and searchable by order or AWB", async () => {
    const c = (await registerUser(app)).user.id;
    await order(c, { status: "shipped", shipment: { lastStatus: "IN TRANSIT", trackingUrl: "https://shiprocket.co/tracking/AWB1" } });
    await order(c, { status: "delivered" });
    await order(c, { status: "packed", shipment: { alert: { kind: "ndr", title: "Delivery failed", at: new Date() } } });
    await order(c, { status: "shipped", shipment: { partner: "india_post", shiprocketOrderId: undefined } });

    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const all = await request(app).get("/api/admin/shiprocket/shipments").set(staff);
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(3);
    expect(all.body.counts).toMatchObject({ all: 3, in_transit: 1, delivered: 1, awaiting_pickup: 1, issue: 1, rto: 0 });
    const transit = all.body.shipments.find((s) => s.status === "shipped");
    expect(transit).toMatchObject({ customer: "Asha Rao", destination: { city: "Chennai", pincode: "600001" }, items: [{ sku: "MM-MEN-THERAPY", qty: 1, variant: "Kit" }], shipment: { courier: "Delhivery", lastStatus: "IN TRANSIT", trackingUrl: "https://shiprocket.co/tracking/AWB1" } });

    const issues = await request(app).get("/api/admin/shiprocket/shipments?status=issue").set(staff);
    expect(issues.body.shipments.map((s) => s.shipment.alert)).toEqual(["Delivery failed"]);
    const found = await request(app).get(`/api/admin/shiprocket/shipments?q=${transit.shipment.awb}`).set(staff);
    expect(found.body.shipments.map((s) => s.orderNumber)).toEqual([transit.orderNumber]);
    expect((await request(app).get("/api/admin/shiprocket/shipments?status=lost").set(staff)).status).toBe(400);
  });
});

describe("Razorpay transactions page", () => {
  it("pages through payments for an IST range and links them to store orders", async () => {
    const c = (await registerUser(app)).user.id;
    const o = await order(c, { extra: { payment: { razorpayOrderId: "order_X1" } } });
    replies["api.razorpay.com/v1/payments"] = {
      body: {
        items: [
          { id: "pay_1", amount: 49900, currency: "INR", status: "captured", method: "card", card: { network: "Visa", last4: "4242" }, email: "c@example.com", contact: "+919876543210", fee: 1178, tax: 180, amount_refunded: 0, order_id: "order_X1", notes: {}, created_at: 1765843200 },
          { id: "pay_2", amount: 99800, currency: "INR", status: "failed", method: "upi", vpa: "x@okicici", error_description: "Payment declined", order_id: "order_unknown", notes: { orderNumber: "MM-NOT-OURS" }, created_at: 1765843100 },
        ],
      },
    };
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    expect((await request(app).get("/api/admin/razorpay/transactions").set(staff)).status).toBe(403);

    const res = await request(app).get("/api/admin/razorpay/transactions?type=payments&from=2026-12-01&to=2026-12-16&page=2").set(admin);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ configured: true, mode: "test", type: "payments", page: 2, hasMore: false });
    expect(res.body.items[0]).toMatchObject({ id: "pay_1", status: "captured", detail: "Visa •••• 4242", fee: 1178, orderNumber: o.orderNumber, inStore: true });
    expect(res.body.items[1]).toMatchObject({ id: "pay_2", status: "failed", detail: "x@okicici", error: "Payment declined", inStore: false });
    const call = new URL(calls.find((x) => x.url.includes("/payments")).url);
    expect(Object.fromEntries(call.searchParams)).toEqual({ count: "25", skip: "25", from: String(Date.parse("2026-12-01T00:00:00+05:30") / 1000), to: String(Date.parse("2026-12-16T23:59:59+05:30") / 1000) });
  });

  it("lists refunds and settlements, and validates the query", async () => {
    replies["api.razorpay.com/v1/refunds"] = { body: { items: [{ id: "rfnd_1", payment_id: "pay_1", amount: 10000, currency: "INR", status: "processed", speed_processed: "normal", notes: { orderNumber: "MM1", reason: "Damaged" }, created_at: 1765843200 }] } };
    replies["api.razorpay.com/v1/settlements"] = { body: { items: [{ id: "setl_1", amount: 480000, fees: 11780, tax: 1800, status: "processed", utr: "UTR123", created_at: 1765843200 }] } };
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    expect((await request(app).get("/api/admin/razorpay/transactions?type=refunds").set(admin)).body.items[0]).toMatchObject({ id: "rfnd_1", paymentId: "pay_1", reason: "Damaged", inStore: false });
    expect((await request(app).get("/api/admin/razorpay/transactions?type=settlements").set(admin)).body.items[0]).toEqual({ id: "setl_1", amount: 480000, fees: 11780, tax: 1800, status: "processed", utr: "UTR123", createdAt: "2025-12-16T00:00:00.000Z" });
    expect((await request(app).get("/api/admin/razorpay/transactions?type=orders").set(admin)).status).toBe(400);
    expect((await request(app).get("/api/admin/razorpay/transactions?from=16-12-2026").set(admin)).status).toBe(400);
  });
});
