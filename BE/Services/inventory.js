const { Product } = require("../Models/Product");
const { StockMovement } = require("../Models/StockMovement");
const { AppError } = require("../Utils/AppError");

// Recompute the listing flag after stock moves (it is otherwise derived on save).
// Pipeline update (Mongoose 9 asks for `updatePipeline: true` at each call; Mongoose 8 ignores it).
const syncInStock = [{ $set: { inStock: { $anyElementTrue: [{ $map: { input: "$variants", in: { $gt: ["$$this.stock", 0] } } }] } } }];

// Writes ledger entries; inside a transaction when a session is given.
function logMovements(entries, session) {
  if (!entries.length) return null;
  return StockMovement.insertMany(entries, session ? { session } : {});
}

// Takes each line out of stock only if enough is left, so two buyers can never both get the last unit.
// Must run inside the order transaction: a failure part-way rolls back the earlier decrements.
// Every stock write bumps __v so a product form saved from stale data is refused (optimistic concurrency).
async function takeStock(lines, session, { order, orderNumber, reason = "sale" } = {}) {
  const entries = [];
  for (const { sku, qty, name } of lines) {
    const updated = await Product.findOneAndUpdate(
      { status: "published", variants: { $elemMatch: { sku, stock: { $gte: qty } } } },
      { $inc: { "variants.$.stock": -qty, __v: 1 } },
      { session, new: true, projection: { _id: 1, variants: 1 } }
    );
    if (!updated) {
      throw new AppError(409, "OUT_OF_STOCK", `${name ?? sku} just sold out or has fewer units left. Please review your cart.`, [{ path: sku, message: "Not enough stock" }]);
    }
    entries.push({ product: updated._id, sku, delta: -qty, stockAfter: updated.variants.find((v) => v.sku === sku)?.stock, reason, source: "customer", order, orderNumber });
  }
  await Product.updateMany({ "variants.sku": { $in: lines.map((l) => l.sku) } }, syncInStock, { session, updatePipeline: true });
  await logMovements(entries, session);
}

// Puts quantities back (cancelled / expired orders). Archived products still get their stock back.
async function returnStock(lines, session, { order, orderNumber, reason = "cancellation" } = {}) {
  const entries = [];
  for (const { sku, qty } of lines) {
    const updated = await Product.findOneAndUpdate({ "variants.sku": sku }, { $inc: { "variants.$.stock": qty, __v: 1 } }, { session, new: true, projection: { _id: 1, variants: 1 } });
    if (updated) entries.push({ product: updated._id, sku, delta: qty, stockAfter: updated.variants.find((v) => v.sku === sku)?.stock, reason, source: "system", order, orderNumber });
  }
  await Product.updateMany({ "variants.sku": { $in: lines.map((l) => l.sku) } }, syncInStock, { session, updatePipeline: true });
  await logMovements(entries, session);
}

// Manual stock change from the admin: either a signed `delta` (+20 restock, −2 damaged) or an
// absolute `stock` (a stock-take count). Atomic: never goes below zero, never loses a concurrent sale.
async function adjustStock(productId, { sku, delta, stock, reason, note, actor }) {
  let change;
  if (delta !== undefined) {
    if (delta === 0) throw AppError.badRequest("Enter a quantity other than 0", [{ path: "delta", message: "Can’t be 0" }]);
    const res = await Product.updateOne({ _id: productId, variants: { $elemMatch: { sku, stock: { $gte: Math.max(0, -delta) } } } }, { $inc: { "variants.$.stock": delta, __v: 1 } });
    if (res.modifiedCount !== 1) {
      if (!(await Product.exists({ _id: productId, "variants.sku": sku }))) throw AppError.notFound("Variant not found");
      throw new AppError(409, "INSUFFICIENT_STOCK", "You can’t remove more units than are in stock.", [{ path: "delta", message: "More than in stock" }]);
    }
    change = delta;
  } else {
    const before = await Product.findOneAndUpdate({ _id: productId, "variants.sku": sku }, { $set: { "variants.$.stock": stock }, $inc: { __v: 1 } }, { projection: { variants: 1 } });
    if (!before) throw AppError.notFound("Variant not found");
    change = stock - before.variants.find((v) => v.sku === sku).stock;
  }
  await Product.updateOne({ _id: productId }, syncInStock, { updatePipeline: true });
  const product = await Product.findById(productId).select(actor.role === "admin" ? "+internal" : "");
  const after = product.variants.find((v) => v.sku === sku).stock;
  if (change !== 0) {
    await logMovements([{ product: product._id, sku, delta: change, stockAfter: after, reason, note, source: actor.role === "admin" ? "admin" : "staff", by: actor.id, byEmail: actor.email }]);
  }
  return { product, change, stock: after };
}

module.exports = { takeStock, returnStock, adjustStock, logMovements, syncInStock };
