import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerAs, bearer } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { Product, stockLevel } = require("../Models/Product.js");
const { StockMovement } = require("../Models/StockMovement.js");
const { takeStock } = require("../Services/inventory.js");
const { validGtin } = require("../Validators/catalog.js");

const app = buildApp();

beforeAll(async () => {
  await startDb();
  await Promise.all([Product.syncIndexes(), StockMovement.syncIndexes()]);
});
afterAll(stopDb);
beforeEach(clearDb);

const newProduct = (overrides = {}) => ({
  slug: "neem-comb-oil",
  name: "Neem Comb Oil",
  audience: "unisex",
  type: "oil",
  hsn: "33059011",
  variants: [
    { sku: "MM-NEEM-100", label: "100 ml", price: 29900, stock: 25, barcode: "8901030865237", lowStockThreshold: 10, weightGrams: 130 },
    { sku: "MM-NEEM-200", label: "200 ml", price: 49900, stock: 0 },
  ],
  ...overrides,
});

async function admin() {
  return bearer((await registerAs(app, "admin")).accessToken);
}

describe("inventory fields", () => {
  it("validates GTIN check digits", () => {
    expect(validGtin("4006381333931")).toBe(true);
    expect(validGtin("036000291452")).toBe(true);
    expect(validGtin("96385074")).toBe(true);
    expect(validGtin("8901030865230")).toBe(false);
    expect(validGtin("12345")).toBe(false);
  });

  it("stores barcode, alert level and HSN, and records opening stock in the ledger", async () => {
    const auth = await admin();
    const res = await request(app).post("/api/admin/products").set(auth).send(newProduct());
    expect(res.status).toBe(201);
    expect(res.body.product).toMatchObject({ hsn: "33059011", variants: [{ barcode: "8901030865237", lowStockThreshold: 10 }, { sku: "MM-NEEM-200" }] });
    const moves = await StockMovement.find().lean();
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ sku: "MM-NEEM-100", delta: 25, stockAfter: 25, reason: "initial", source: "admin" });
  });

  it("rejects bad barcodes, bad HSN codes and barcodes used elsewhere", async () => {
    const auth = await admin();
    const bad = await request(app)
      .post("/api/admin/products")
      .set(auth)
      .send(newProduct({ hsn: "33A", variants: [{ sku: "MM-X-1", label: "x", price: 100, stock: 1, barcode: "8901030865230" }] }));
    expect(bad.status).toBe(400);
    const paths = bad.body.error.details.map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["hsn", "variants.0.barcode"]));

    expect((await request(app).post("/api/admin/products").set(auth).send(newProduct())).status).toBe(201);
    const clash = await request(app)
      .post("/api/admin/products")
      .set(auth)
      .send(newProduct({ slug: "other", variants: [{ sku: "MM-OTHER-1", label: "x", price: 100, stock: 1, barcode: "8901030865237" }] }));
    expect(clash.status).toBe(409);
    expect(clash.body.error.details[0].path).toBe("variants.0.barcode");

    const check = await request(app).get("/api/admin/products/check?barcodes=8901030865237,4006381333931").set(auth);
    expect(check.body.barcodes).toEqual({ "8901030865237": { available: false, product: "Neem Comb Oil" }, "4006381333931": { available: true } });
  });

  it("uses a variant's own alert level for stock levels", () => {
    expect(stockLevel({ stock: 0 })).toBe("out");
    expect(stockLevel({ stock: 4 })).toBe("critical");
    expect(stockLevel({ stock: 15 })).toBe("low");
    expect(stockLevel({ stock: 15, lowStockThreshold: 10 })).toBe("healthy");
    expect(stockLevel({ stock: 2, lowStockThreshold: 3 })).toBe("critical");
    expect(stockLevel({ stock: 30, lowStockThreshold: 50 })).toBe("low");
  });
});

describe("stock changes", () => {
  it("adjusts by a delta or a count, never below zero, and logs each change with its reason", async () => {
    const auth = await admin();
    const id = (await request(app).post("/api/admin/products").set(auth).send(newProduct())).body.product.id;
    const url = `/api/admin/products/${id}/stock`;

    const restock = await request(app).patch(url).set(auth).send({ sku: "MM-NEEM-200", delta: 12, reason: "restock", note: "PO-118" });
    expect(restock.status).toBe(200);
    expect(restock.body.change).toBe(12);
    expect(restock.body.product.inStock).toBe(true);

    const tooMany = await request(app).patch(url).set(auth).send({ sku: "MM-NEEM-200", delta: -13, reason: "damage" });
    expect(tooMany.status).toBe(409);
    expect((await request(app).patch(url).set(auth).send({ sku: "MM-NEEM-200", delta: -2, reason: "damage" })).status).toBe(200);
    expect((await request(app).patch(url).set(auth).send({ sku: "MM-NEEM-100", stock: 20, reason: "correction" })).body.change).toBe(-5);
    expect((await request(app).patch(url).set(auth).send({ sku: "MM-NEEM-100", stock: 3, delta: 1 })).status).toBe(400);
    expect((await request(app).patch(url).set(auth).send({ sku: "MM-NEEM-100", delta: 1, reason: "sale" })).status).toBe(400);

    const ledger = await request(app).get(`/api/admin/products/${id}/movements`).set(auth);
    expect(ledger.status).toBe(200);
    expect(ledger.body.movements.map((m) => [m.sku, m.delta, m.reason])).toEqual([
      ["MM-NEEM-100", -5, "correction"],
      ["MM-NEEM-200", -2, "damage"],
      ["MM-NEEM-200", 12, "restock"],
      ["MM-NEEM-100", 25, "initial"],
    ]);
    expect(ledger.body.movements[2]).toMatchObject({ note: "PO-118", stockAfter: 12 });
    expect(ledger.body.byReason.restock).toEqual({ units: 12, count: 1 });
    expect(ledger.body.levels).toEqual({ "MM-NEEM-100": "healthy", "MM-NEEM-200": "low" });

    const one = await request(app).get(`/api/admin/products/${id}/movements?sku=MM-NEEM-200`).set(auth);
    expect(one.body.total).toBe(2);
  });

  it("keeps live stock when the editor saves without it, so a sale in between isn't undone", async () => {
    const auth = await admin();
    const id = (await request(app).post("/api/admin/products").set(auth).send(newProduct({ status: "published" }))).body.product.id;
    // A customer buys 3 while the form is open.
    await takeStock([{ sku: "MM-NEEM-100", qty: 3 }]);
    const res = await request(app)
      .patch(`/api/admin/products/${id}`)
      .set(auth)
      .send({
        variants: [
          { sku: "MM-NEEM-100", label: "100 ml bottle", price: 31900, barcode: "8901030865237", lowStockThreshold: 8 },
          { sku: "MM-NEEM-200", label: "200 ml", price: 49900 },
          { sku: "MM-NEEM-500", label: "500 ml", price: 99900, stock: 6 },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.product.variants.map((v) => [v.sku, v.stock, v.label])).toEqual([
      ["MM-NEEM-100", 22, "100 ml bottle"],
      ["MM-NEEM-200", 0, "200 ml"],
      ["MM-NEEM-500", 6, "500 ml"],
    ]);
    const reasons = (await StockMovement.find().sort({ createdAt: 1, _id: 1 }).lean()).map((m) => [m.sku, m.delta, m.reason]);
    expect(reasons).toEqual([
      ["MM-NEEM-100", 25, "initial"],
      ["MM-NEEM-100", -3, "sale"],
      ["MM-NEEM-500", 6, "initial"],
    ]);

    // An explicit stock in the form is a correction against the live value.
    const fixed = await request(app)
      .patch(`/api/admin/products/${id}`)
      .set(auth)
      .send({ variants: [{ sku: "MM-NEEM-100", label: "100 ml", price: 31900, stock: 30 }] });
    expect(fixed.body.product.variants[0].stock).toBe(30);
    expect(await StockMovement.findOne({ reason: "correction" }).lean()).toMatchObject({ delta: 8, stockAfter: 30 });

    // Clearing the HSN code removes it.
    const cleared = await request(app).patch(`/api/admin/products/${id}`).set(auth).send({ hsn: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.product.hsn).toBeUndefined();
  });

  it("dashboard watch list honours each variant's alert level", async () => {
    const auth = await admin();
    await request(app).post("/api/admin/products").set(auth).send(newProduct({ variants: [{ sku: "MM-NEEM-100", label: "100 ml", price: 29900, stock: 15, lowStockThreshold: 10 }, { sku: "MM-NEEM-200", label: "200 ml", price: 49900, stock: 40, lowStockThreshold: 50 }] }));
    const res = await request(app).get("/api/admin/dashboard").set(auth);
    expect(res.status).toBe(200);
    expect(res.body.stock.watch.map((w) => [w.sku, w.level])).toEqual([["MM-NEEM-200", "low"]]);
  });
});
