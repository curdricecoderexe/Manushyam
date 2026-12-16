import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerUser, registerAs, bearer, ORIGIN, lastCode } from "./helpers.mjs";
import crypto from "crypto";

const require = createRequire(import.meta.url);
const { Cart } = require("../Models/Cart.js");
const { Product } = require("../Models/Product.js");
const { RefreshToken } = require("../Models/RefreshToken.js");
const { SecurityEvent, IpRule } = require("../Models/Security.js");
const { AuditLog } = require("../Models/AuditLog.js");
const { seedCatalog } = require("../Services/seed.js");
const { flushAudit } = require("../Services/audit.js");
const { drainMailQueue } = require("../Services/mailQueue.js");
const { Order } = require("../Models/Order.js");
const security = require("../Services/security.js");

// One proxy hop so requests can come "from" a given client IP.
const app = buildApp({ TRUST_PROXY_HOPS: "1" });
const MEN = "MM-MEN-THERAPY";

let admin;
beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  security.resetSecurityState();
  await seedCatalog();
  admin = await registerAs(app, "admin");
});

const as = (session) => bearer(session.accessToken);

describe("blocking users", () => {
  it("blocks an account: sessions end, sign-in is refused, and their IPs can be blocked too", async () => {
    const customer = await registerUser(app);
    const h = as(customer);
    await SecurityEvent.create({ type: "auth.login", severity: "info", user: customer.user.id, ip: "203.0.113.40", expiresAt: new Date(Date.now() + 86400000) });
    await RefreshToken.updateMany({ user: customer.user.id }, { $set: { ip: "::ffff:198.51.100.41" } });
    // A private address and the admin's own address are never blocked.
    await SecurityEvent.create({ type: "auth.login", severity: "info", user: customer.user.id, ip: "192.168.1.5", expiresAt: new Date(Date.now() + 86400000) });
    await SecurityEvent.create({ type: "auth.login", severity: "info", user: customer.user.id, ip: "203.0.113.99", expiresAt: new Date(Date.now() + 86400000) });

    const res = await request(app)
      .post(`/api/admin/users/${customer.user.id}/block`)
      .set({ ...as(admin), "X-Forwarded-For": "203.0.113.99" })
      .send({ reason: "Chargeback fraud", blockIps: true })
      .expect(200);
    expect(res.body.user).toMatchObject({ isActive: false, blockedReason: "Chargeback fraud" });
    expect(res.body.user.blockedAt).toBeTruthy();
    expect(res.body.blockedIps.map((b) => b.target).sort()).toEqual(["198.51.100.41", "203.0.113.40"]);
    expect(await IpRule.exists({ kind: "block", target: "203.0.113.99" })).toBeFalsy();

    await request(app).get("/api/me").set(h).expect(401);
    await request(app).post("/api/auth/refresh").set({ Origin: ORIGIN, Cookie: customer.cookie }).expect(401);
    const login = await request(app).post("/api/auth/login").set("X-Forwarded-For", "192.0.2.10").send({ email: customer.email, password: customer.password });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe("ACCOUNT_BLOCKED");
    // A wrong password still gets the generic answer (no account hint).
    expect((await request(app).post("/api/auth/login").send({ email: customer.email, password: "Wrong12345" })).body.error.code).toBe("INVALID_CREDENTIALS");

    // Activating through the normal toggle is refused; unblock is explicit and lists the IP rules.
    await request(app).patch(`/api/admin/users/${customer.user.id}`).set(as(admin)).send({ isActive: true }).expect(409);
    const list = await request(app).get("/api/admin/users?status=blocked").set(as(admin)).expect(200);
    expect(list.body.users.map((u) => u.email)).toEqual([customer.email]);

    const unblocked = await request(app).post(`/api/admin/users/${customer.user.id}/unblock`).set(as(admin)).expect(200);
    expect(unblocked.body.user).toMatchObject({ isActive: true, blockedAt: null });
    expect(unblocked.body.ipRules).toHaveLength(2);
    const again = await request(app).post("/api/auth/login").set("X-Forwarded-For", "192.0.2.11").send({ email: customer.email, password: customer.password });
    expect(again.status).toBe(200);

    await security.flushSecurity();
    await flushAudit();
    expect(await SecurityEvent.exists({ type: "auth.login_failed", "details.reason": "blocked" })).toBeTruthy();
    expect(await AuditLog.exists({ action: "user.block", resourceId: customer.user.id })).toBeTruthy();
    expect(await AuditLog.exists({ action: "user.unblock", resourceId: customer.user.id })).toBeTruthy();
  });

  it("refuses to block yourself or the last admin, and is admin-only", async () => {
    const staff = await registerAs(app, "staff");
    const customer = await registerUser(app);
    await request(app).post(`/api/admin/users/${customer.user.id}/block`).set(as(staff)).send({ reason: "Spam" }).expect(403);
    await request(app).post(`/api/admin/users/${admin.user.id}/block`).set(as(admin)).send({ reason: "Testing" }).expect(409);
    await request(app).post(`/api/admin/users/${customer.user.id}/block`).set(as(admin)).send({ reason: "" }).expect(400);

    // Another admin can be blocked while someone else (the requester) remains an admin.
    const other = await registerAs(app, "admin");
    await request(app).post(`/api/admin/users/${other.user.id}/block`).set(as(admin)).send({ reason: "Left the company" }).expect(200);
    await request(app).get("/api/admin/users").set(as(other)).expect(401);
  });
});

describe("user detail", () => {
  it("shows the priced cart without changing it, plus wishlist, addresses and orders", async () => {
    const customer = await registerUser(app);
    const h = as(customer);
    await request(app).post("/api/addresses").set(h).send({ fullName: "Ravi Kumar", phone: "9876543210", line1: "1 Park St", city: "Kolkata", state: "West Bengal", pincode: "700016" }).expect(201);
    await request(app).put("/api/cart/items").set(h).send({ sku: MEN, qty: 2 }).expect(200);
    const product = await Product.findOne({ "variants.sku": MEN });
    await request(app).post("/api/wishlist").set(h).send({ slug: product.slug });

    // A SKU that's no longer sold stays in the saved cart and is reported, not removed.
    await Cart.updateOne({ user: customer.user.id }, { $push: { items: { sku: "MM-GONE-1", qty: 1 } } });
    const before = await Cart.findOne({ user: customer.user.id }).lean();

    const res = await request(app).get(`/api/admin/users/${customer.user.id}`).set(as(admin)).expect(200);
    expect(res.body.cart.lines).toHaveLength(1);
    expect(res.body.cart.lines[0]).toMatchObject({ sku: MEN, qty: 2, name: product.name });
    expect(res.body.cart.lines[0].image?.url).toBeTruthy();
    expect(res.body.cart.unavailable).toEqual([expect.objectContaining({ sku: "MM-GONE-1", qty: 1 })]);
    expect(res.body.cart.subtotal).toBe(res.body.cart.lines[0].lineTotal);
    expect(res.body.wishlist.map((w) => w.slug)).toEqual([product.slug]);
    expect(res.body.addresses[0]).toMatchObject({ city: "Kolkata", pincode: "700016" });
    expect(res.body.stats).toMatchObject({ orders: 0, spent: 0, cancelled: 0 });
    expect(res.body.security.sessions.length).toBeGreaterThan(0);
    expect(res.body.security.link).toBe(`/admin/security?tab=users&user=${customer.user.id}`);
    expect(res.body.support).toMatchObject({ chats: 0, contactMessages: 0 });

    const after = await Cart.findOne({ user: customer.user.id }).lean();
    expect(after.items.map((i) => [i.sku, i.qty])).toEqual(before.items.map((i) => [i.sku, i.qty]));
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it("adds buying insights, admin history and the full order history", async () => {
    const customer = await registerUser(app);
    const h = as(customer);
    const addr = await request(app).post("/api/addresses").set(h).send({ fullName: "Ravi Kumar", phone: "9876543210", line1: "1 Park St", city: "Kolkata", state: "West Bengal", pincode: "700016" });
    for (let i = 0; i < 2; i += 1) {
      await request(app).put("/api/cart/items").set(h).send({ sku: MEN, qty: 1 });
      const placed = await request(app).post("/api/orders").set(h).set("Idempotency-Key", crypto.randomUUID()).send({ addressId: addr.body.address.id, deliveryMethod: "standard", paymentMethod: "cod", expectedTotal: 49900 });
      expect(placed.status).toBe(201);
      await drainMailQueue();
      await request(app).post(`/api/orders/${placed.body.order.orderNumber}/cod/confirm`).set(h).send({ code: lastCode(customer.email) }).expect(200);
    }
    await request(app).post(`/api/admin/users/${customer.user.id}/block`).set(as(admin)).send({ reason: "Fraud check" }).expect(200);
    await flushAudit();

    const res = await request(app).get(`/api/admin/users/${customer.user.id}`).set(as(admin)).expect(200);
    const confirmed = await Order.countDocuments({ user: customer.user.id, invoiceNumber: { $exists: true } });
    expect(res.body.insights.payments.cod.orders).toBe(2);
    expect(res.body.insights.firstOrderAt).toBeTruthy();
    if (confirmed) expect(res.body.insights.products[0]).toMatchObject({ sku: MEN, units: confirmed, orders: confirmed });
    expect(res.body.adminHistory[0]).toMatchObject({ action: "user.block" });
    expect(res.body.security.events.length).toBeGreaterThan(0);
    expect(res.body.notifications).toHaveProperty("unread");
    expect(res.body.contactMessages).toEqual([]);

    const page = await request(app).get(`/api/admin/users/${customer.user.id}/orders?page=1`).set(as(admin)).expect(200);
    expect(page.body).toMatchObject({ total: 2, page: 1, pages: 1 });
    expect(page.body.orders[0].items[0]).toMatchObject({ sku: MEN, qty: 1 });
    expect(page.body.orders[0].items[0].image?.url).toBeTruthy();
    const none = await request(app).get(`/api/admin/users/${customer.user.id}/orders?status=delivered`).set(as(admin)).expect(200);
    expect(none.body.total).toBe(0);
    await request(app).get(`/api/admin/users/${customer.user.id}/orders?status=bogus`).set(as(admin)).expect(400);
    const staff = await registerAs(app, "staff");
    await request(app).get(`/api/admin/users/${customer.user.id}/orders`).set(as(staff)).expect(403);
  });
});
