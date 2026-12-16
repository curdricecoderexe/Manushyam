import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import crypto from "crypto";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerUser, registerAs, bearer, lastCode } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { Order } = require("../Models/Order.js");
const { BoxSize } = require("../Models/Shipping.js");
const { AuditLog } = require("../Models/AuditLog.js");
const { seedCatalog } = require("../Services/seed.js");
const { drainMailQueue } = require("../Services/mailQueue.js");
const { flushAudit } = require("../Services/audit.js");
const { resetShiprocketCache } = require("../Services/shiprocket.js");

const SR = { SHIPROCKET_EMAIL: "ops@example.com", SHIPROCKET_PASSWORD: "pw", SHIPROCKET_WEBHOOK_TOKEN: "sr-webhook-token-0123", SHIPROCKET_PICKUP_LOCATION: "Warehouse" };
const app = buildApp(SR);
const MEN = "MM-MEN-THERAPY"; // ₹499
const realFetch = globalThis.fetch;
let calls = [];
let replies = {};

const OK = {
  "/auth/login": { body: { token: "sr-jwt" } },
  "/courier/serviceability": {
    body: {
      data: {
        recommended_courier_company_id: 14,
        available_courier_companies: [
          { courier_company_id: 14, courier_name: "Delhivery", rate: 92.5, estimated_delivery_days: "4", etd: "Dec 05, 2026", cod: 1, rating: 4.1 },
          { courier_company_id: 51, courier_name: "Xpressbees", rate: 71, estimated_delivery_days: "5", cod: 1, rating: 3.9 },
        ],
      },
    },
  },
  "/orders/create/adhoc": { body: { order_id: 9001, shipment_id: 7001 } },
  "/orders/create/return": { body: { order_id: 9100, shipment_id: 7100 } },
  "/orders/update/adhoc": { body: { success: true } },
  "/courier/assign/awb": (body) => ({ body: { awb_assign_status: 1, response: { data: { awb_code: body.is_return ? "RET555" : `AWB${body.courier_id ?? 14}`, courier_name: body.courier_id === 51 ? "Xpressbees" : "Delhivery", courier_company_id: body.courier_id ?? 14 } } } }),
  "/orders/cancel/shipment/awbs": { body: { message: "AWB cancelled" } },
  "/orders/cancel": { body: { message: "Cancelled" } },
  "/courier/generate/pickup": (body) => ({ body: { pickup_status: 1, response: { pickup_scheduled_date: body.pickup_date?.[0] ?? "2026-12-02" } } }),
  "/courier/generate/label": { body: { label_created: 1, label_url: "https://labels.example.com/7001.pdf" } },
  "/orders/print/invoice": { body: { is_invoice_created: true, invoice_url: "https://invoices.example.com/9001.pdf" } },
  "/manifests/generate": { body: { manifest_url: "https://manifests.example.com/7001.pdf" } },
  "/courier/track/awb/": { body: { tracking_data: { track_url: "https://shiprocket.co/tracking/AWB14", shipment_track: [{ current_status: "IN TRANSIT" }], shipment_track_activities: [{ date: "2026-12-02 10:00:00", status: "IT", "sr-status-label": "IN TRANSIT", location: "Kolkata Hub", activity: "In transit" }] } } },
  "/ndr/": { body: { message: "Action taken" } },
  "/settings/company/pickup": { body: { data: { shipping_address: [{ pickup_location: "Warehouse", name: "Asha Rao", email: "ops@manushyam.com", phone: "9876500000", address: "12 Mill Road", address_2: "", city: "Bengaluru", state: "Karnataka", pin_code: 560001, is_primary_location: 1 }] } } },
};

beforeAll(async () => {
  await startDb();
  await Promise.all([Order, BoxSize].map((m) => m.syncIndexes()));
});
afterAll(stopDb);
beforeEach(async () => {
  buildApp(SR);
  await clearDb();
  await seedCatalog();
  resetShiprocketCache();
  calls = [];
  replies = { ...OK };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init = {}) => {
    const u = String(url);
    if (!u.includes("shiprocket.in")) return realFetch(url, init);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, method: init.method, body });
    // Longest matching key wins ("/orders/cancel/shipment/awbs" over "/orders/cancel").
    const k = Object.keys(replies)
      .filter((x) => u.includes(x))
      .sort((a, b) => b.length - a.length)[0];
    let reply = k ? replies[k] : { status: 500, body: { message: "unexpected call" } };
    if (typeof reply === "function") reply = await reply(body, u);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(async () => {
  await drainMailQueue();
  vi.restoreAllMocks();
});

const called = (part) => calls.filter((c) => c.url.includes(part));

async function confirmedOrder() {
  const session = await registerUser(app);
  const h = bearer(session.accessToken);
  const addr = await request(app).post("/api/addresses").set(h).send({ fullName: "Ravi Kumar Das", phone: "9876543210", line1: "1 Park St", city: "Kolkata", state: "West Bengal", pincode: "700016" });
  await request(app).put("/api/cart/items").set(h).send({ sku: MEN, qty: 2 });
  const placed = await request(app).post("/api/orders").set(h).set("Idempotency-Key", crypto.randomUUID()).send({ addressId: addr.body.address.id, deliveryMethod: "standard", paymentMethod: "cod", expectedTotal: 99800 });
  expect(placed.status).toBe(201);
  await drainMailQueue();
  await request(app).post(`/api/orders/${placed.body.order.orderNumber}/cod/confirm`).set(h).send({ code: lastCode(session.email) });
  return Order.findOne({ orderNumber: placed.body.order.orderNumber });
}

describe("Shiprocket actions from the order panel", () => {
  it("pushes, compares couriers, assigns a chosen courier, swaps it, schedules pickup and prints documents", async () => {
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder();
    const base = `/api/admin/orders/${order._id}/shiprocket`;

    const pushed = await request(app).post(`${base}/push`).set(staff).send({});
    expect(pushed.status).toBe(200);
    expect(pushed.body.order.shipment).toMatchObject({ shiprocketOrderId: "9001", shipmentId: "7001" });
    expect(pushed.body.order.shipment.pushedAt).toBeTruthy();
    expect(pushed.body.order.status).toBe("cod_confirmed"); // pushing doesn't change our status
    expect(called("/orders/create/adhoc")[0].body).toMatchObject({ order_id: order.orderNumber, payment_method: "COD", order_items: [{ sku: MEN, units: 2 }] });
    expect((await request(app).post(`${base}/push`).set(staff).send({})).status).toBe(409);

    // Re-send details before a courier is assigned.
    expect((await request(app).post(`${base}/update`).set(staff).send({})).status).toBe(200);
    expect(called("/orders/update/adhoc")).toHaveLength(1);

    const rates = await request(app).get(`${base}/couriers`).set(staff);
    expect(rates.status).toBe(200);
    expect(rates.body.couriers.map((c) => [c.name, c.rate, c.recommended])).toEqual([["Xpressbees", 7100, false], ["Delhivery", 9250, true]]);
    expect(called("/courier/serviceability")[0].url).toMatch(/delivery_postcode=700016.*cod=1/);

    const awb = await request(app).post(`${base}/awb`).set(staff).send({ courierId: "51" });
    expect(awb.body.order.shipment).toMatchObject({ awb: "AWB51", courier: "Xpressbees", courierId: "51" });
    expect((await request(app).post(`${base}/update`).set(staff).send({})).status).toBe(409);

    // Swap courier: release the AWB, assign another.
    const released = await request(app).post(`${base}/awb/cancel`).set(staff);
    expect(released.body.order.shipment.awb).toBeUndefined();
    expect(called("/orders/cancel/shipment/awbs")[0].body).toEqual({ awbs: ["AWB51"] });
    const again = await request(app).post(`${base}/awb`).set(staff).send({});
    expect(again.body.order.shipment).toMatchObject({ awb: "AWB14", courier: "Delhivery" });

    const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const pickup = await request(app).post(`${base}/pickup`).set(staff).send({ date: tomorrow });
    expect(pickup.body.order.shipment.pickupDate).toBe(tomorrow);
    expect((await request(app).post(`${base}/pickup`).set(staff).send({ date: "2020-01-01" })).status).toBe(400);

    const lbl = await request(app).post(`${base}/label`).set(staff);
    expect(lbl.body.url).toBe("https://labels.example.com/7001.pdf");
    const inv = await request(app).post(`${base}/invoice`).set(staff);
    expect(inv.body.order.shipment.invoiceUrl).toBe("https://invoices.example.com/9001.pdf");

    const log = (await Order.findById(order._id)).shipment.log.map((l) => `${l.action}:${l.ok}`);
    expect(log).toEqual(["push:true", "update:true", "awb:true", "awb_cancel:true", "awb:true", "pickup:true", "label:true", "invoice:true"]);
    await flushAudit();
    expect(await AuditLog.exists({ action: "shipment.awb_cancel" })).toBeTruthy();
  });

  it("logs provider errors on the order and can cancel and re-push", async () => {
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const order = await confirmedOrder();
    const base = `/api/admin/orders/${order._id}/shiprocket`;
    replies["/orders/create/adhoc"] = { status: 422, body: { message: "Invalid pincode" } };
    const failed = await request(app).post(`${base}/push`).set(admin).send({});
    expect(failed.status).toBe(502);
    expect(failed.body.error.message).toBe("Invalid pincode");
    expect((await Order.findById(order._id)).shipment.log.at(-1)).toMatchObject({ action: "push", ok: false, note: "Invalid pincode" });

    replies["/orders/create/adhoc"] = OK["/orders/create/adhoc"];
    await request(app).post(`${base}/push`).set(admin).send({}).expect(200);
    await request(app).post(`${base}/awb`).set(admin).send({}).expect(200);
    const cancelled = await request(app).post(`${base}/cancel`).set(admin);
    expect(cancelled.body.order.shipment.cancelledAt).toBeTruthy();
    expect(cancelled.body.order.status).toBe("cod_confirmed");

    replies["/orders/create/adhoc"] = { body: { order_id: 9002, shipment_id: 7002 } };
    const repushed = await request(app).post(`${base}/push`).set(admin).send({});
    expect(repushed.status).toBe(200);
    expect(repushed.body.order.shipment).toMatchObject({ shiprocketOrderId: "9002", shipmentId: "7002" });
    expect(repushed.body.order.shipment.awb).toBeUndefined();
    expect(repushed.body.order.shipment.cancelledAt).toBeUndefined();
  });

  it("tracks now, answers a failed delivery and books a return pickup", async () => {
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const order = await confirmedOrder();
    const base = `/api/admin/orders/${order._id}/shiprocket`;
    await Order.updateOne({ _id: order._id }, { $set: { status: "packed", shipment: { shiprocketOrderId: "9001", shipmentId: "7001", awb: "AWB14", courier: "Delhivery", events: [], log: [] } } });

    const tracked = await request(app).post(`${base}/track`).set(admin);
    expect(tracked.body.order).toMatchObject({ status: "shipped", shipment: { lastStatus: "IN TRANSIT" } });

    await Order.updateOne({ _id: order._id }, { $set: { "shipment.alert": { kind: "ndr", title: "Delivery attempt failed", at: new Date() } } });
    expect((await request(app).post(`${base}/ndr`).set(admin).send({ action: "later" })).status).toBe(400);
    const ndr = await request(app).post(`${base}/ndr`).set(admin).send({ action: "re-attempt", comments: "Customer home after 6pm", phone: "9876500011" });
    expect(ndr.body.order.shipment.ndr).toMatchObject({ action: "re-attempt", comments: "Customer home after 6pm" });
    expect(ndr.body.order.shipment.alert).toBeNull();
    expect(called("/ndr/AWB14/action")[0].body).toEqual({ action: "re-attempt", comments: "Customer home after 6pm", phone: "9876500011" });

    // Returns need a delivered order.
    expect((await request(app).post(`${base}/return`).set(admin).send({ reason: "Damaged bottle" })).status).toBe(409);
    await Order.updateOne({ _id: order._id }, { $set: { status: "delivered" } });
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    expect((await request(app).post(`${base}/return`).set(staff).send({ reason: "Damaged bottle" })).status).toBe(403);

    const ret = await request(app).post(`${base}/return`).set(admin).send({ reason: "Damaged bottle", items: [{ sku: MEN, qty: 1 }] });
    expect(ret.status).toBe(200);
    expect(ret.body.order.shipment.return).toMatchObject({ shiprocketOrderId: "9100", shipmentId: "7100", awb: "RET555", reason: "Damaged bottle" });
    const body = called("/orders/create/return")[0].body;
    expect(body).toMatchObject({ order_id: `${order.orderNumber}-R`, pickup_pincode: "700016", shipping_pincode: "560001", shipping_city: "Bengaluru", order_items: [{ sku: MEN, units: 1 }] });
    expect(called("/courier/assign/awb").at(-1).body).toMatchObject({ shipment_id: "7100", is_return: 1 });
    expect((await request(app).post(`${base}/return`).set(admin).send({ reason: "Again" })).status).toBe(409);
    expect((await request(app).post(`${base}/return`).set(admin).send({ reason: "Too many", items: [{ sku: MEN, qty: 9 }] })).status).toBe(409);

    const cancelled = await request(app).post(`${base}/return/cancel`).set(admin);
    expect(cancelled.body.order.shipment.return.cancelledAt).toBeTruthy();
  });

  it("explains when Shiprocket isn't set up", async () => {
    const plain = buildApp();
    const admin = bearer((await registerAs(plain, "admin")).accessToken);
    const order = await confirmedOrder();
    const res = await request(plain).post(`/api/admin/orders/${order._id}/shiprocket/push`).set(admin).send({});
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("SHIPPING_UNAVAILABLE");
    buildApp(SR);
  });
});
