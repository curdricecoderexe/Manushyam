const { Product, stockLevel } = require("../Models/Product");
const { StockMovement } = require("../Models/StockMovement");
const { User } = require("../Models/User");
const { adjustStock, logMovements } = require("../Services/inventory");
const { HeroSlide, Faq, Page, Settings, getSettings, toPublic } = require("../Models/Content");
const { uploadImage } = require("../Services/uploads");
const { escapeRegex } = require("../Services/search");
const { audit } = require("../Services/audit");
const { Order } = require("../Models/Order");
const { Review } = require("../Models/Review");
const { Cart, Wishlist } = require("../Models/Cart");
const { sendAdminCode, checkAdminCode } = require("../Services/adminOtp");
const { AppError } = require("../Utils/AppError");

// Cost price and supplier are admin-only; staff manage stock and copy but never see margins.
const canSeeInternal = (req) => req.user.role === "admin";

function adminView(req, product) {
  return product.toAdmin({ includeInternal: canSeeInternal(req) });
}

// Mongo duplicate-key errors become a clear 409 instead of a 500.
function duplicateToConflict(err) {
  if (err?.code === 11000) {
    const field = Object.keys(err.keyPattern || err.keyValue || {})[0] || "value";
    const label = field.startsWith("variants") ? "SKU" : field;
    return new AppError(409, "CONFLICT", `That ${label} is already in use`, [{ path: field === "variants.sku" ? "variants" : field, message: "Already in use" }]);
  }
  return err;
}

async function assertRelatedExist(ids, selfId) {
  if (!ids?.length) return;
  if (selfId && ids.includes(String(selfId))) throw AppError.badRequest("A product can’t be related to itself", [{ path: "related", message: "Remove this product" }]);
  const count = await Product.countDocuments({ _id: { $in: ids } });
  if (count !== new Set(ids).size) throw AppError.badRequest("Some related products don’t exist", [{ path: "related", message: "Unknown product" }]);
}

// --- Products ----------------------------------------------------------------------------------

async function listProducts(req, res) {
  const { status, q, page, limit } = req.validatedQuery;
  const filter = {};
  if (status) filter.status = status;
  if (q) {
    const rx = new RegExp(escapeRegex(q), "i");
    filter.$or = [{ name: rx }, { slug: rx }, { "variants.sku": rx }];
  }
  const query = Product.find(filter).sort({ sortOrder: 1, createdAt: -1 }).skip((page - 1) * limit).limit(limit);
  if (canSeeInternal(req)) query.select("+internal");
  const [items, total] = await Promise.all([query, Product.countDocuments(filter)]);
  res.json({ products: items.map((p) => adminView(req, p)), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
}

async function getProduct(req, res) {
  const query = Product.findById(req.params.id);
  if (canSeeInternal(req)) query.select("+internal");
  const product = await query;
  if (!product) throw AppError.notFound("Product not found");
  res.json({ product: adminView(req, product) });
}

// Whether a slug and SKUs are free (the product being edited doesn't count), so the editor can warn as you type.
async function checkProduct(req, res) {
  const { slug, skus = [], barcodes = [], exclude } = req.validatedQuery;
  const others = exclude ? { _id: { $ne: exclude } } : {};
  const [slugTaken, skuOwners, barcodeOwners] = await Promise.all([
    slug ? Product.findOne({ ...others, slug }).select("name").lean() : null,
    skus.length ? Product.find({ ...others, "variants.sku": { $in: skus } }).select("name variants.sku").lean() : [],
    barcodes.length ? Product.find({ ...others, "variants.barcode": { $in: barcodes } }).select("name variants.barcode").lean() : [],
  ]);
  const owner = new Map();
  for (const p of skuOwners) for (const v of p.variants) if (skus.includes(v.sku)) owner.set(v.sku, p.name);
  const codeOwner = new Map();
  for (const p of barcodeOwners) for (const v of p.variants) if (barcodes.includes(v.barcode)) codeOwner.set(v.barcode, p.name);
  const availability = (list, map) => Object.fromEntries(list.map((s) => [s, map.has(s) ? { available: false, product: map.get(s) } : { available: true }]));
  res.set("Cache-Control", "no-store");
  res.json({
    ...(slug ? { slug: { value: slug, available: !slugTaken, ...(slugTaken ? { product: slugTaken.name } : {}) } } : {}),
    skus: availability(skus, owner),
    barcodes: availability(barcodes, codeOwner),
  });
}

// Barcodes are unique across the catalogue (checked here: a unique index can't skip variants without one).
async function assertBarcodesFree(variants, selfId) {
  const codes = (variants ?? []).map((v) => v.barcode).filter(Boolean);
  if (!codes.length) return;
  const clash = await Product.findOne({ ...(selfId ? { _id: { $ne: selfId } } : {}), "variants.barcode": { $in: codes } }).select("name variants.barcode").lean();
  if (!clash) return;
  const code = clash.variants.find((v) => codes.includes(v.barcode))?.barcode;
  const index = variants.findIndex((v) => v.barcode === code);
  throw new AppError(409, "CONFLICT", `Barcode ${code} is already used by “${clash.name}”`, [{ path: `variants.${index}.barcode`, message: "Already in use" }]);
}

async function actor(req) {
  const u = await User.findById(req.user.id).select("email").lean();
  return { id: req.user.id, role: req.user.role, email: u?.email };
}

const ledgerSource = (req) => (req.user.role === "admin" ? "admin" : "staff");

async function createProduct(req, res) {
  const body = { ...req.body };
  if (!canSeeInternal(req)) delete body.internal;
  await assertRelatedExist(body.related);
  await assertBarcodesFree(body.variants);
  let product;
  try {
    product = await Product.create(body);
  } catch (err) {
    throw duplicateToConflict(err);
  }
  const who = await actor(req);
  await logMovements(product.variants.filter((v) => v.stock > 0).map((v) => ({ product: product._id, sku: v.sku, delta: v.stock, stockAfter: v.stock, reason: "initial", source: ledgerSource(req), by: who.id, byEmail: who.email, note: "Opening stock" })));
  audit(req, { action: "product.create", resourceId: product._id, after: product, summary: product.name });
  res.status(201).json({ product: adminView(req, product) });
}

// Saves the product form. Stock left out of a variant keeps the live value; a stock sent for an
// existing SKU is recorded as a correction. If an order (or another editor) changes the product
// between our read and our write, Mongoose refuses the stale save and we re-apply on fresh data.
async function updateProduct(req, res) {
  const body = { ...req.body };
  if (!canSeeInternal(req)) delete body.internal;
  if (body.hsn === null) body.hsn = undefined;
  await assertRelatedExist(body.related, req.params.id);
  if (body.variants) await assertBarcodesFree(body.variants, req.params.id);

  for (let attempt = 1; ; attempt += 1) {
    const product = await Product.findById(req.params.id).select("+internal");
    if (!product) throw AppError.notFound("Product not found");
    const patch = { ...body };
    if (patch.internal) patch.internal = { ...(product.internal?.toObject?.() ?? {}), ...patch.internal };
    const moves = [];
    if (patch.variants) {
      const current = new Map(product.variants.map((v) => [v.sku, v.stock]));
      patch.variants = patch.variants.map((v) => {
        const had = current.has(v.sku);
        const stock = v.stock ?? (had ? current.get(v.sku) : 0);
        const delta = stock - (had ? current.get(v.sku) : 0);
        if (delta !== 0) moves.push({ sku: v.sku, delta, stockAfter: stock, reason: had ? "correction" : "initial", note: had ? "Changed in the product form" : "Opening stock" });
        return { ...v, stock };
      });
    }
    if ("hsn" in patch && patch.hsn === undefined) {
      delete patch.hsn;
      product.hsn = undefined;
    }
    const before = product.toObject();
    product.set(patch);
    try {
      await product.save();
    } catch (err) {
      if (err?.name === "VersionError" && attempt < 3) continue;
      if (err?.name === "VersionError") throw new AppError(409, "PRODUCT_CHANGED", "Stock or details changed while you were saving. Reload and try again.");
      throw duplicateToConflict(err);
    }
    if (moves.length) {
      const who = await actor(req);
      await logMovements(moves.map((m) => ({ ...m, product: product._id, source: ledgerSource(req), by: who.id, byEmail: who.email })));
    }
    audit(req, { action: "product.update", resourceId: product._id, before, after: product, summary: product.name });
    return res.json({ product: adminView(req, product) });
  }
}

// Stock-only change used by the inventory screen and the editor's "Adjust stock": a signed delta
// (restock, damage…) or an absolute count (stock-take). Atomic and recorded in the stock ledger.
async function updateStock(req, res) {
  const { sku, stock, delta, reason, note } = req.body;
  const result = await adjustStock(req.params.id, { sku, stock, delta, reason, note, actor: await actor(req) });
  const previous = result.stock - result.change;
  audit(req, { action: "product.stock", resourceId: result.product._id, before: { [sku]: previous }, after: { [sku]: result.stock }, summary: `${sku}: ${previous} → ${result.stock} (${reason})` });
  res.json({ product: adminView(req, result.product), change: result.change });
}

// Stock ledger for a product (optionally one SKU), newest first.
async function listMovements(req, res) {
  const { sku, page } = req.validatedQuery;
  const product = await Product.findById(req.params.id).select("variants.sku variants.stock variants.lowStockThreshold").lean();
  if (!product) throw AppError.notFound("Product not found");
  const filter = { product: product._id, ...(sku ? { sku } : {}) };
  const PAGE = 30;
  const [items, total, totals] = await Promise.all([
    StockMovement.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * PAGE).limit(PAGE),
    StockMovement.countDocuments(filter),
    StockMovement.aggregate([{ $match: filter }, { $group: { _id: "$reason", units: { $sum: "$delta" }, n: { $sum: 1 } } }]),
  ]);
  res.set("Cache-Control", "no-store");
  res.json({
    movements: items.map((m) => m.toAdmin()),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE)),
    byReason: Object.fromEntries(totals.map((t) => [t._id, { units: t.units, count: t.n }])),
    levels: Object.fromEntries(product.variants.map((v) => [v.sku, stockLevel(v)])),
  });
}

// Products are archived, not deleted, so past orders keep pointing at a real document.
async function archiveProduct(req, res) {
  const product = await Product.findByIdAndUpdate(req.params.id, { $set: { status: "archived" } });
  if (!product) throw AppError.notFound("Product not found");
  audit(req, { action: "product.archive", resourceId: product._id, before: { status: product.status }, after: { status: "archived" }, summary: product.name });
  res.status(204).end();
}

// Permanent delete. Past orders keep their own copy of the name, price, weight and image, so they
// stay readable; the product's reviews, stock history and cart/wishlist entries go with it.
// Kept while an order that includes it is still open, so cancelling that order can return the stock.
const OPEN_STATUSES = ["payment_pending", "paid", "processing", "packed", "shipped", "out_for_delivery"];

async function assertDeletable(product) {
  const open = await Order.findOne({ "items.product": product._id, status: { $in: OPEN_STATUSES } }).select("orderNumber");
  if (open) throw new AppError(409, "PRODUCT_IN_USE", `Order ${open.orderNumber} with this product is still open. Delete the product once it’s delivered or cancelled, or archive it now.`);
}

async function deleteProductChallenge(req, res) {
  const product = await Product.findById(req.params.id);
  if (!product) throw AppError.notFound("Product not found");
  await assertDeletable(product);
  res.json({ ...(await sendAdminCode(req, "delete_product", { productId: String(product._id) })), name: product.name });
}

async function deleteProduct(req, res) {
  const product = await Product.findById(req.params.id);
  if (!product) throw AppError.notFound("Product not found");
  await assertDeletable(product);
  await checkAdminCode(req, "delete_product", req.body ?? {}, { productId: String(product._id) }, "Start the delete again to get a new code.");
  const skus = product.variants.map((v) => v.sku);
  await Promise.all([
    Review.deleteMany({ product: product._id }),
    StockMovement.deleteMany({ product: product._id }),
    Cart.updateMany({ "items.sku": { $in: skus } }, { $pull: { items: { sku: { $in: skus } } } }),
    Wishlist.updateMany({ products: product._id }, { $pull: { products: product._id } }),
    Product.updateMany({ related: product._id }, { $pull: { related: product._id } }),
  ]);
  await Product.deleteOne({ _id: product._id });
  audit(req, { action: "product.delete", resourceId: product._id, before: { name: product.name, slug: product.slug, status: product.status, skus }, summary: product.name });
  res.json({ deleted: true, name: product.name });
}

// --- CMS collections (admin only) --------------------------------------------------------------

function crud(Model, { sort, label, resource }) {
  return {
    async list(req, res) {
      const items = await Model.find().sort(sort);
      res.json({ items: items.map(toPublic) });
    },
    async create(req, res) {
      try {
        const doc = await Model.create(req.body);
        audit(req, { action: `${resource}.create`, resourceId: doc._id, after: doc });
        res.status(201).json({ item: toPublic(doc) });
      } catch (err) {
        throw duplicateToConflict(err);
      }
    },
    async update(req, res) {
      const doc = await Model.findById(req.params.id);
      if (!doc) throw AppError.notFound(`${label} not found`);
      const before = doc.toObject();
      doc.set(req.body);
      try {
        await doc.save();
      } catch (err) {
        throw duplicateToConflict(err);
      }
      audit(req, { action: `${resource}.update`, resourceId: doc._id, before, after: doc });
      res.json({ item: toPublic(doc) });
    },
    async remove(req, res) {
      const doc = await Model.findByIdAndDelete(req.params.id);
      if (!doc) throw AppError.notFound(`${label} not found`);
      audit(req, { action: `${resource}.delete`, resourceId: doc._id, before: doc });
      res.status(204).end();
    },
  };
}

const heroSlides = crud(HeroSlide, { sort: { sortOrder: 1, _id: 1 }, label: "Slide", resource: "heroSlide" });
const faqs = crud(Faq, { sort: { topic: 1, sortOrder: 1, _id: 1 }, label: "FAQ", resource: "faq" });
const pages = crud(Page, { sort: { sortOrder: 1, title: 1 }, label: "Page", resource: "page" });

async function getSiteSettings(req, res) {
  res.json({ settings: await getSettings() });
}

async function updateSiteSettings(req, res) {
  const before = await getSettings();
  // Social links are set one by one, so saving some of them keeps the rest.
  const { social, ...rest } = req.body;
  const update = { ...rest, ...Object.fromEntries(Object.entries(social ?? {}).map(([k, v]) => [`social.${k}`, v])) };
  await Settings.findByIdAndUpdate("site", { $set: update }, { upsert: true, runValidators: true, setDefaultsOnInsert: true });
  const after = await getSettings();
  audit(req, { action: "settings.update", resourceId: "site", before, after });
  res.json({ settings: after });
}

// --- Uploads -----------------------------------------------------------------------------------

async function upload(req, res) {
  if (!req.file) throw AppError.badRequest("Choose an image to upload", [{ path: "file", message: "Required" }]);
  const folder = req.body?.folder === "content" ? "content" : "products";
  const result = await uploadImage({ buffer: req.file.buffer, declaredType: req.file.mimetype, folder });
  res.status(201).json({ image: result });
}

module.exports = {
  listProducts,
  getProduct,
  checkProduct,
  createProduct,
  updateProduct,
  updateStock,
  listMovements,
  archiveProduct,
  deleteProductChallenge,
  deleteProduct,
  heroSlides,
  faqs,
  pages,
  getSiteSettings,
  updateSiteSettings,
  upload,
};
