import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import crypto from "crypto";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerUser, registerAs, bearer, lastCode, testEnvVars } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { loadEnv } = require("../Config/env.js");
const { Order } = require("../Models/Order.js");
const { Notification } = require("../Models/Notification.js");
const { seedCatalog } = require("../Services/seed.js");
const { drainMailQueue } = require("../Services/mailQueue.js");
const { resetShiprocketCache } = require("../Services/shiprocket.js");
const { syncShipments } = require("../Jobs/syncShipments.js");
const { checkDigit, buildArticleNumber, validArticleNumber, parseSeries } = require("../Utils/articleNumber.js");
const { parseLatestEvents, mapEvent } = require("../Services/indiaPost.js");
const { code128, WIDTHS } = require("../Utils/code128.js");

const IP = { INDIAPOST_ENABLED: "true", INDIAPOST_COD: "true", INDIAPOST_SERIES: "EK10000000-EK10000002" };
const CONTRACT = { ...IP, INDIAPOST_CUSTOMER_ID: "1000000001", INDIAPOST_CONTRACT_NO: "40012345", INDIAPOST_BOOKING_OFFICE_ID: "BG560001" };
const SR = { SHIPROCKET_EMAIL: "ops@example.com", SHIPROCKET_PASSWORD: "pw", SHIPROCKET_WEBHOOK_TOKEN: "sr-webhook-token-0123" };
const FIRST = buildArticleNumber("EK", "10000000");
const realFetch = globalThis.fetch;
let uploads = [];
let reply;

beforeAll(async () => {
  await startDb();
  await Order.syncIndexes();
});
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  await seedCatalog();
  resetShiprocketCache();
  uploads = [];
  reply = { upload: () => new Response("OK"), download: () => new Response("<LatestEventDetails></LatestEventDetails>"), tariff: () => Response.json([{ "Validation Status": "Valid Input", "Chargeable Weight": "1000", "Base Tariff": "70", "Service Tax": "12.6" }]), couriers: [] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/BulkCustomer/upload")) {
      const file = init.body.get("file");
      uploads.push({ name: file.name, xml: await file.text() });
      return reply.upload();
    }
    if (u.includes("/BulkCustomer/download")) return reply.download(new URL(u).searchParams);
    if (u.includes("gettariff")) return reply.tariff(JSON.parse(init.body));
    if (u.includes("/auth/login")) return Response.json({ token: "sr" });
    if (u.includes("/courier/serviceability")) return Response.json({ data: { available_courier_companies: reply.couriers } });
    if (u.includes("shiprocket.in")) throw new Error(`Unexpected Shiprocket call ${u}`);
    return realFetch(url, init);
  });
});
afterEach(async () => {
  await drainMailQueue();
  vi.restoreAllMocks();
});

async function confirmedOrder(app) {
  const session = await registerUser(app);
  const h = bearer(session.accessToken);
  const addr = await request(app).post("/api/addresses").set(h).send({ fullName: "Ravi & Sons", phone: "9876543210", line1: "1 Park St", city: "Kolkata", state: "West Bengal", pincode: "700016" });
  await request(app).put("/api/cart/items").set(h).send({ sku: "MM-MEN-THERAPY", qty: 2 });
  const placed = await request(app).post("/api/orders").set(h).set("Idempotency-Key", crypto.randomUUID()).send({ addressId: addr.body.address.id, deliveryMethod: "standard", paymentMethod: "cod", expectedTotal: 99800 });
  expect(placed.status).toBe(201);
  await drainMailQueue();
  await request(app).post(`/api/orders/${placed.body.order.orderNumber}/cod/confirm`).set(h).send({ code: lastCode(session.email) });
  return Order.findOne({ orderNumber: placed.body.order.orderNumber });
}

const pdf = (req) => req.buffer(true).parse((res, cb) => {
  const chunks = [];
  res.on("data", (c) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
});

const event = (awb, code, { date = "16122026", time = "101500", description = code, extra = "" } = {}) =>
  `<ArticleDetails><ArticleNumber>${awb}</ArticleNumber><EventCode>${code}</EventCode><EventDescription>${description}</EventDescription><EventOfficeName>Kolkata &amp; GPO</EventOfficeName><EventDate>${date}</EventDate><EventTime>${time}</EventTime>${extra}</ArticleDetails>`;
const file = (...events) => new Response(`<?xml version="1.0"?><LatestEventDetails>${events.join("")}</LatestEventDetails>`);

describe("article numbers and barcodes", () => {
  it("computes the S10 check digit and rejects mistyped numbers", () => {
    // Worked example from the UPU S10 standard: RA 47312482 9 GB.
    expect(checkDigit("47312482")).toBe(9);
    expect(validArticleNumber("EK473124829IN")).toBe(true);
    expect(validArticleNumber("EK473124828IN")).toBe(false);
    expect(validArticleNumber("EK473124829GB")).toBe(false);
  });

  it("reads a series with or without check digits", () => {
    expect(parseSeries("EK10000000-EK10000999")).toMatchObject({ prefix: "EK", start: 10000000, end: 10000999 });
    expect(parseSeries(`${FIRST} - EK100009999IN`)).toMatchObject({ start: 10000000, end: 10000999 });
    expect(parseSeries("EK10000999-EK10000000")).toBeNull();
    expect(parseSeries("EK10000000-EM10000999")).toBeNull();
  });

  it("encodes Code 128 symbols correctly", () => {
    expect(WIDTHS).toHaveLength(107);
    expect(new Set(WIDTHS).size).toBe(107);
    for (const w of WIDTHS.slice(0, 106)) {
      expect([...w].reduce((a, b) => a + Number(b), 0)).toBe(11);
      expect((Number(w[0]) + Number(w[2]) + Number(w[4])) % 2).toBe(0);
    }
    // Start + 13 characters + check symbol at 11 modules each, plus the 13-module stop.
    expect(code128(FIRST).reduce((a, b) => a + b, 0)).toBe(15 * 11 + 13);
    expect(() => code128("₹")).toThrow();
  });
});

describe("configuration", () => {
  it("needs the contract details with a customer ID, a valid series and https in production", () => {
    expect(() => loadEnv({ ...testEnvVars, INDIAPOST_CUSTOMER_ID: "1000000001" })).toThrow(/INDIAPOST_CONTRACT_NO/);
    expect(() => loadEnv({ ...testEnvVars, INDIAPOST_SERIES: "nonsense" })).toThrow(/INDIAPOST_SERIES/);
    expect(() => loadEnv({ ...testEnvVars, ...CONTRACT, NODE_ENV: "production", INDIAPOST_API_URL: "http://data.cept.gov.in/x" })).toThrow(/INDIAPOST_API_URL/);
    expect(loadEnv({ ...testEnvVars, INDIAPOST_SENDER_PIN: "", SHIPROCKET_PICKUP_PIN: "600001" }).INDIAPOST_SENDER_PIN).toBe("600001");
  });
});

describe("booking without a contract", () => {
  it("packs with the next number of the series, prints a label and never calls India Post", async () => {
    const app = buildApp(IP);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    const shown = await request(app).get(`/api/admin/orders/${order._id}`).set(staff);
    expect(shown.body.indiaPost).toEqual({ enabled: true, api: false, series: true, cod: true, service: "Speed Post" });

    const packed = await request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "packed", partner: "india_post" });
    expect(packed.status).toBe(200);
    expect(packed.body.order.status).toBe("packed");
    expect(packed.body.order.shipment).toMatchObject({ partner: "india_post", courier: "India Post", awb: FIRST, service: "SP", error: null });
    expect(uploads).toHaveLength(0);

    const label = await pdf(request(app).get(`/api/admin/orders/${order._id}/indiapost/label`).set(staff));
    expect(label.status).toBe(200);
    expect(label.headers["content-type"]).toBe("application/pdf");
    expect(label.body.subarray(0, 5).toString()).toBe("%PDF-");
    expect(label.body.toString("latin1").match(/\/Type \/Page\b/g)).toHaveLength(1);

    // Shiprocket actions and automatic tracking refuse this parcel.
    expect((await request(app).post(`/api/admin/orders/${order._id}/indiapost/track`).set(staff)).status).toBe(503);
    const shipped = await request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "shipped" });
    expect(shipped.body.order.status).toBe("shipped");
    expect((await request(app).post(`/api/admin/orders/${order._id}/indiapost/cancel`).set(staff)).status).toBe(409);
  });

  it("checks typed numbers before touching the order", async () => {
    const app = buildApp({ ...IP, INDIAPOST_SERIES: "" });
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    const pack = (body) => request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "packed", partner: "india_post", ...body });
    expect((await pack({})).status).toBe(400);
    expect((await pack({ articleNumber: "EK473124828IN" })).status).toBe(400);
    expect((await Order.findById(order._id)).status).toBe("cod_confirmed");
    const ok = await pack({ articleNumber: "ek 473 124 829 in" });
    expect(ok.body.order.shipment.awb).toBe("EK473124829IN");

    const other = await confirmedOrder(app);
    const dup = await request(app).post(`/api/admin/orders/${other._id}/indiapost/book`).set(staff).send({ articleNumber: "EK473124829IN" });
    expect([dup.status, dup.body.error.code]).toEqual([409, "ARTICLE_NUMBER_USED"]);
  });

  it("gives concurrent bookings different numbers and stops when the series runs out", async () => {
    const app = buildApp(IP);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const list = [await confirmedOrder(app), await confirmedOrder(app), await confirmedOrder(app), await confirmedOrder(app)];
    const book = (o) => request(app).post(`/api/admin/orders/${o._id}/indiapost/book`).set(staff).send({});
    const numbers = (await Promise.all(list.slice(0, 3).map(book))).map((r) => r.body.order.shipment.awb);
    expect(new Set(numbers).size).toBe(3);
    expect(numbers.every(validArticleNumber)).toBe(true);
    const fourth = await book(list[3]);
    expect([fourth.status, fourth.body.error.code]).toEqual([409, "INDIAPOST_SERIES_FINISHED"]);
  });

  it("refuses COD without an agreement, and everything when disabled", async () => {
    const app = buildApp({ ...IP, INDIAPOST_COD: "false" });
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    const res = await request(app).post(`/api/admin/orders/${order._id}/indiapost/book`).set(staff).send({});
    expect(res.body.error.code).toBe("INDIAPOST_NO_COD");
    const off = buildApp();
    expect((await request(off).post(`/api/admin/orders/${order._id}/indiapost/book`).set(staff).send({})).status).toBe(503);
  });

  it("clears a cancelled booking so another courier can take over, and warns staff when the order is cancelled", async () => {
    const app = buildApp(IP);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const admin = bearer((await registerAs(app, "admin")).accessToken);
    const order = await confirmedOrder(app);
    await request(app).post(`/api/admin/orders/${order._id}/indiapost/book`).set(staff).send({});
    const cancelled = await request(app).post(`/api/admin/orders/${order._id}/indiapost/cancel`).set(staff);
    expect(cancelled.body.order.shipment.awb).toBeUndefined();
    expect(cancelled.body.order.shipment.partner).toBeUndefined();
    expect(cancelled.body.order.shipment.log.at(-1).note).toContain(FIRST);

    await request(app).post(`/api/admin/orders/${order._id}/indiapost/book`).set(staff).send({});
    await request(app).post(`/api/admin/orders/${order._id}/status`).set(admin).send({ status: "cancelled" });
    await vi.waitFor(async () => expect(await Notification.countDocuments({ title: /Don’t hand over/ })).toBeGreaterThan(0));
    expect((await Order.findById(order._id)).shipment.cancelledAt).toBeTruthy();
  });
});

describe("with an India Post contract", () => {
  it("uploads the booking manifest, and retries a failed upload with the same number", async () => {
    const app = buildApp(CONTRACT);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    reply.upload = () => new Response("no", { status: 403 });
    const failed = await request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "packed", partner: "india_post" });
    expect(failed.body.order.shipment).toMatchObject({ awb: FIRST, error: expect.stringContaining("whitelisted") });
    reply.upload = () => new Response("<Status>Invalid pincode</Status>");
    const rejected = await request(app).post(`/api/admin/orders/${order._id}/indiapost/book`).set(staff).send({});
    expect(rejected.body.order.shipment.error).toContain("Invalid pincode");

    reply.upload = () => new Response("OK");
    const ok = await request(app).post(`/api/admin/orders/${order._id}/indiapost/book`).set(staff).send({});
    expect(ok.body.order.shipment).toMatchObject({ awb: FIRST, error: null, manifestedAt: expect.any(String) });
    const { name, xml } = uploads.at(-1);
    expect(name).toMatch(new RegExp(`^BG560001_1000000001_40012345_SP_${order.orderNumber}_\\d{14}\\.xml$`));
    expect(xml).toContain("<name>Ravi &amp; Sons</name>");
    expect(xml).toContain(`<articleNumber>${FIRST}</articleNumber>`);
    expect(xml).toContain("<ShipmentMethodOfPayment>COD</ShipmentMethodOfPayment>");
    expect(xml).toContain('<monetaryAmount currencyISOCode="INR">998.00</monetaryAmount>');
    expect(xml).toMatch(/<weightValue unitOfMeasure="KG">\d\.\d{3}<\/weightValue>/);

    // Already sent: nothing is uploaded twice.
    await request(app).post(`/api/admin/orders/${order._id}/indiapost/book`).set(staff).send({});
    expect(uploads).toHaveLength(3);
  });

  it("moves orders along from the latest-event file", async () => {
    const app = buildApp(CONTRACT);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    await request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "packed", partner: "india_post" });
    const at = async (code, opts) => {
      reply.download = (qs) => {
        expect([qs.get("Cust_Id"), qs.get("Event_Code")]).toEqual(["1000000001", "LE"]);
        expect(qs.get("Event_Date")).toMatch(/^\d{8}$/);
        return file(event("EK999999999IN", "ITEM_DELIVERY"), event(FIRST, code, opts));
      };
      const out = await syncShipments();
      return [(await Order.findById(order._id)).status, out.updated];
    };
    expect(await at("ITEM_BOOK", { time: "090000" })).toEqual(["shipped", 1]);
    expect(await at("ITEM_BOOK", { time: "090000" })).toEqual(["shipped", 0]);
    expect(await at("BEAT_DISPATCH", { time: "100000" })).toEqual(["out_for_delivery", 1]);
    expect(await at("ITEM_NONDELIVER", { time: "130000", description: "Item Delivery Failure", extra: "<NonDelReason>Door locked</NonDelReason>" })).toEqual(["out_for_delivery", 0]);
    const alerted = await Order.findById(order._id);
    expect(alerted.shipment.alert.kind).toBe("ndr");
    expect(alerted.shipment.events.at(-1)).toMatchObject({ location: "Kolkata & GPO", activity: "Item Delivery Failure: Door locked" });
    expect(await at("BEAT_DELIVERY", { time: "140000" })).toEqual(["out_for_delivery", 0]);
    expect(await at("ITEM_DELIVERY", { time: "150000" })).toEqual(["delivered", 1]);
    const done = await Order.findById(order._id);
    expect(done.history.at(-1).source).toBe("india_post");
    expect(done.shipment.events).toHaveLength(5);
  });

  it("maps returns, skips malformed entries and survives an outage", async () => {
    expect(mapEvent("ITEM_RETURN").target).toBe("rto");
    expect(mapEvent("SOMETHING_NEW")).toEqual({ target: null, alert: null });
    expect(parseLatestEvents(event(FIRST, "ITEM_BOOK", { date: "99999999" }) + "<ArticleDetails></ArticleDetails>")).toEqual([]);
    expect(parseLatestEvents(event(FIRST, "ITEM_BOOK"))[0].at.toISOString()).toBe("2026-12-16T04:45:00.000Z");
    const app = buildApp(CONTRACT);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    await request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "packed", partner: "india_post" });
    reply.download = () => new Response("down", { status: 503 });
    expect(await syncShipments()).toEqual({ checked: 1, updated: 0 });
  });

  it("quotes postage", async () => {
    const app = buildApp(CONTRACT);
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    const res = await request(app).get(`/api/admin/orders/${order._id}/indiapost/rate`).set(staff);
    expect(res.body).toEqual({ amount: 8260, chargeableWeightGrams: 1000 });
    reply.tariff = () => Response.json([{ "Validation Status": "Destination Pincode invalid", "Base Tariff": null }]);
    const bad = await request(app).get(`/api/admin/orders/${order._id}/indiapost/rate`).set(staff);
    expect([bad.status, bad.body.error.message]).toEqual([502, expect.stringContaining("Destination Pincode invalid")]);
  });
});

describe("alongside Shiprocket", () => {
  it("serves PIN codes no courier reaches, and packs those orders with India Post by default", async () => {
    const app = buildApp({ ...SR, ...IP });
    const check = await request(app).get("/api/delivery/check?pincode=744301");
    expect(check.body.delivery).toMatchObject({ serviceable: true, courier: "India Post", codAvailable: true });
    expect((await request(buildApp(SR)).get("/api/delivery/check?pincode=744301")).body.delivery.serviceable).toBe(false);

    buildApp({ ...SR, ...IP });
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    expect(order.delivery.courier).toBe("India Post");
    const packed = await request(app).post(`/api/admin/orders/${order._id}/status`).set(staff).send({ status: "packed" });
    expect(packed.body.order.shipment.partner).toBe("india_post");
    // No Shiprocket action can touch it.
    for (const path of ["shiprocket/push", "shiprocket/track", "shiprocket/label", "shipment"]) expect([path, (await request(app).post(`/api/admin/orders/${order._id}/${path}`).set(staff).send({})).status]).toEqual([path, 409]);
  });

  it("won’t book India Post over a live Shiprocket booking", async () => {
    const app = buildApp({ ...SR, ...IP });
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    const order = await confirmedOrder(app);
    await Order.updateOne({ _id: order._id }, { $set: { "shipment.shipmentId": "7001", "shipment.shiprocketOrderId": "9001" } });
    const res = await request(app).post(`/api/admin/orders/${order._id}/indiapost/book`).set(staff).send({});
    expect(res.body.error.code).toBe("OTHER_COURIER");
  });
});
