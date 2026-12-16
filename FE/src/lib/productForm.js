// Product editor state ↔ API payload, live validation that mirrors BE/Validators/catalog.js,
// the "Ready to publish" checklist and the product object the live preview renders.

export const lines = (s) =>
  String(s ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
export const list = (s) =>
  String(s ?? "")
    .split(",")
    .map((l) => l.trim())
    .filter(Boolean);
export const paras = (s) =>
  String(s ?? "")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
export const toRupees = (paise) => (paise === null || paise === undefined ? "" : String(paise / 100));
export const toPaise = (rupees) => (rupees === "" || rupees === null || rupees === undefined ? undefined : Math.round(Number(rupees) * 100));
export const slugify = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

// `saved` marks variants that already exist on the server: their SKU is fixed (orders refer to it)
// and their stock only changes through "Adjust stock", which records the change in the ledger.
export const EMPTY_VARIANT = { sku: "", label: "", price: "", mrp: "", stock: "0", weightGrams: "", barcode: "", lowStockThreshold: "", isDefault: false, saved: false };

// Mirrors stockLevel() in BE/Models/Product.js.
export const DEFAULT_LOW_STOCK = 20;
export const CRITICAL_STOCK = 5;
export function stockLevel(stock, lowStockThreshold) {
  const n = Number(stock) || 0;
  const low = lowStockThreshold === "" || lowStockThreshold === null || lowStockThreshold === undefined ? DEFAULT_LOW_STOCK : Number(lowStockThreshold);
  if (n <= 0) return "out";
  if (n <= Math.min(CRITICAL_STOCK, low)) return "critical";
  if (n <= low) return "low";
  return "healthy";
}

// GS1 check digit for EAN-8, UPC-A (12), EAN-13 and GTIN-14 (same rule as the server).
export function validGtin(code) {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

export function inventorySummary(variants) {
  const counts = { healthy: 0, low: 0, critical: 0, out: 0 };
  let units = 0;
  for (const v of variants) {
    counts[stockLevel(v.stock, v.lowStockThreshold)] += 1;
    units += Math.max(0, Number(v.stock) || 0);
  }
  return { units, ...counts };
}
export const EMPTY = {
  name: "",
  slug: "",
  tagline: "",
  summary: "",
  description: "",
  audience: "men",
  type: "therapy",
  hsn: "",
  status: "draft",
  sortOrder: "0",
  concerns: [],
  freeFrom: [],
  badges: "",
  keywords: "",
  benefits: "",
  extracts: "",
  oils: "",
  support: "",
  howToUse: "",
  faqs: [],
  images: [],
  variants: [{ ...EMPTY_VARIANT, isDefault: true }],
  seoTitle: "",
  seoDescription: "",
  costPrice: "",
  supplier: "",
  notes: "",
};

export function fromProduct(p) {
  return {
    name: p.name,
    slug: p.slug,
    tagline: p.tagline ?? "",
    summary: p.summary ?? "",
    description: (p.description ?? []).join("\n\n"),
    audience: p.audience,
    type: p.type,
    hsn: p.hsn ?? "",
    status: p.status,
    sortOrder: String(p.sortOrder ?? 0),
    concerns: p.concerns ?? [],
    freeFrom: p.freeFrom ?? [],
    badges: (p.badges ?? []).join(", "),
    keywords: (p.keywords ?? []).join(", "),
    benefits: (p.benefits ?? []).join("\n"),
    extracts: (p.ingredients?.extracts ?? []).join("\n"),
    oils: (p.ingredients?.oils ?? []).join("\n"),
    support: (p.ingredients?.support ?? []).join("\n"),
    howToUse: (p.howToUse ?? []).join("\n"),
    faqs: (p.faqs ?? []).map((f) => ({ q: f.q, a: f.a })),
    images: (p.images ?? []).map((i) => ({ url: i.url, alt: i.alt ?? "" })),
    variants: p.variants.map((v) => ({
      sku: v.sku,
      label: v.label,
      price: toRupees(v.price),
      mrp: toRupees(v.mrp),
      stock: String(v.stock),
      weightGrams: v.weightGrams ? String(v.weightGrams) : "",
      barcode: v.barcode ?? "",
      lowStockThreshold: v.lowStockThreshold === null || v.lowStockThreshold === undefined ? "" : String(v.lowStockThreshold),
      isDefault: Boolean(v.isDefault),
      saved: true,
    })),
    seoTitle: p.seo?.title ?? "",
    seoDescription: p.seo?.description ?? "",
    costPrice: toRupees(p.internal?.costPrice),
    supplier: p.internal?.supplier ?? "",
    notes: p.internal?.notes ?? "",
  };
}

// Only fields the strict server schema accepts; empty optional text is left out.
export function toPayload(f, { isAdmin, isUpdate = false }) {
  const opt = (v) => (v && String(v).trim() ? String(v).trim() : undefined);
  const body = {
    name: f.name.trim(),
    slug: f.slug.trim(),
    tagline: opt(f.tagline),
    summary: opt(f.summary),
    description: paras(f.description),
    audience: f.audience,
    type: f.type,
    status: f.status,
    sortOrder: Number(f.sortOrder) || 0,
    concerns: f.concerns,
    freeFrom: f.freeFrom,
    badges: list(f.badges),
    keywords: list(f.keywords),
    benefits: lines(f.benefits),
    ingredients: { extracts: lines(f.extracts), oils: lines(f.oils), support: lines(f.support) },
    howToUse: lines(f.howToUse),
    faqs: f.faqs.filter((x) => x.q.trim() && x.a.trim()).map((x) => ({ q: x.q.trim(), a: x.a.trim() })),
    images: f.images.filter((i) => i.url.trim()).map((i) => ({ url: i.url.trim(), alt: i.alt.trim() })),
    // Saved variants leave stock out: the server keeps the live count (sales may have happened
    // since the form was opened). New variants send their opening stock.
    variants: f.variants.map((v) => ({
      sku: v.sku.trim().toUpperCase(),
      label: v.label.trim(),
      price: toPaise(v.price) ?? 0,
      ...(v.mrp !== "" ? { mrp: toPaise(v.mrp) } : {}),
      ...(v.saved ? {} : { stock: Number(v.stock) || 0 }),
      isDefault: v.isDefault,
      ...(v.weightGrams !== "" ? { weightGrams: Number(v.weightGrams) } : {}),
      ...(v.barcode?.trim() ? { barcode: v.barcode.trim() } : {}),
      ...(v.lowStockThreshold !== "" && v.lowStockThreshold !== undefined ? { lowStockThreshold: Number(v.lowStockThreshold) } : v.saved ? { lowStockThreshold: null } : {}),
    })),
    seo: { title: opt(f.seoTitle), description: opt(f.seoDescription) },
    hsn: opt(f.hsn),
  };
  if (isAdmin) body.internal = { costPrice: toPaise(f.costPrice), supplier: opt(f.supplier), notes: opt(f.notes) };
  const out = JSON.parse(JSON.stringify(body)); // drops undefined keys
  if (isUpdate && !out.hsn) out.hsn = null; // clearing the field removes the code
  return out;
}

// --- Validation -------------------------------------------------------------------------------

export const SLUG_RX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKU_RX = /^[A-Z0-9-]{3,40}$/;
export const IMAGE_RX = /^\/images\/[\w\-./]+$|^https:\/\/[^\s"'<>]+$/;
const MAX_PRICE = 100000; // ₹ (server: 10,000,000 paise)

function tooLong(items, max, count, noun) {
  if (items.length > count) return `Up to ${count} ${noun}`;
  const long = items.find((x) => x.length > max);
  return long ? `“${long.slice(0, 24)}…” is longer than ${max} characters` : undefined;
}

function moneyError(value, { required }) {
  if (value === "" || value === null || value === undefined) return required ? "Enter a price" : undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "Enter an amount in rupees";
  if (n > MAX_PRICE) return `Up to ₹${MAX_PRICE.toLocaleString("en-IN")}`;
  if (Math.round(n * 100) !== n * 100) return "Use at most 2 decimals";
  return undefined;
}

// Field errors keyed by path ("name", "variants.0.sku", "images.1.url"…). `check` is the server
// availability result for the current slug and SKUs (null while unknown).
export function validateProduct(f, check = null) {
  const e = {};
  const name = f.name.trim();
  if (name.length < 2) e.name = name ? "Use at least 2 characters" : "Enter the product name";
  else if (name.length > 120) e.name = "Up to 120 characters";

  const slug = f.slug.trim();
  if (!slug) e.slug = "Enter a URL slug";
  else if (slug.length > 80) e.slug = "Up to 80 characters";
  else if (!SLUG_RX.test(slug)) e.slug = "Use lowercase letters, numbers and single hyphens";
  else if (check?.slug?.value === slug && check.slug.available === false) e.slug = `This URL is taken${check.slug.product ? ` by “${check.slug.product}”` : ""}`;

  if (f.tagline.length > 120) e.tagline = "Up to 120 characters";
  if (f.summary.length > 240) e.summary = "Up to 240 characters";
  const desc = paras(f.description);
  if (desc.length > 12) e.description = "Up to 12 paragraphs";
  else if (desc.some((p) => p.length > 2000)) e.description = "Each paragraph can be up to 2,000 characters";

  const badges = tooLong(list(f.badges), 24, 4, "badges");
  if (badges) e.badges = badges;
  const keywords = tooLong(list(f.keywords), 40, 20, "keywords");
  if (keywords) e.keywords = keywords;
  const benefits = tooLong(lines(f.benefits), 120, 10, "benefits");
  if (benefits) e.benefits = benefits;
  const steps = tooLong(lines(f.howToUse), 400, 10, "steps");
  if (steps) e.howToUse = steps;
  for (const [k, count] of [["extracts", 20], ["oils", 20], ["support", 30]]) {
    const msg = tooLong(lines(f[k]), 60, count, "lines");
    if (msg) e[k] = msg;
  }

  if (f.images.length > 10) e.images = "Up to 10 images";
  f.images.forEach((img, i) => {
    const url = img.url.trim();
    if (url && !IMAGE_RX.test(url)) e[`images.${i}.url`] = "Use an https:// URL or a /images/… path";
    if (img.alt.length > 160) e[`images.${i}.alt`] = "Up to 160 characters";
  });

  f.faqs.forEach((q, i) => {
    if (!q.q.trim() && !q.a.trim()) return;
    if (q.q.trim().length < 3) e[`faqs.${i}.q`] = "Write the question (3+ characters)";
    else if (q.q.length > 200) e[`faqs.${i}.q`] = "Up to 200 characters";
    if (!q.a.trim()) e[`faqs.${i}.a`] = "Write the answer";
    else if (q.a.length > 1000) e[`faqs.${i}.a`] = "Up to 1,000 characters";
  });

  if (!f.variants.length) e.variants = "Add at least one variant";
  if (f.variants.length > 20) e.variants = "Up to 20 variants";
  if (f.variants.filter((v) => v.isDefault).length > 1) e.variants = "Only one default variant";
  const seen = new Map();
  const codes = new Map();
  f.variants.forEach((v, i) => {
    const sku = v.sku.trim().toUpperCase();
    const p = `variants.${i}`;
    if (!sku) e[`${p}.sku`] = "Enter a SKU";
    else if (!SKU_RX.test(sku)) e[`${p}.sku`] = "3–40 letters, numbers or hyphens";
    else if (seen.has(sku)) e[`${p}.sku`] = `Same SKU as variant ${seen.get(sku) + 1}`;
    else if (check?.skus?.[sku]?.available === false) e[`${p}.sku`] = `SKU used by “${check.skus[sku].product ?? "another product"}”`;
    if (sku && !seen.has(sku)) seen.set(sku, i);
    if (!v.label.trim()) e[`${p}.label`] = "Enter a label (e.g. 200 ml)";
    else if (v.label.length > 80) e[`${p}.label`] = "Up to 80 characters";
    const price = moneyError(v.price, { required: true });
    if (price) e[`${p}.price`] = price;
    const mrp = moneyError(v.mrp, { required: false });
    if (mrp) e[`${p}.mrp`] = mrp;
    else if (!price && v.mrp !== "" && Number(v.mrp) < Number(v.price)) e[`${p}.mrp`] = "MRP can’t be below the price";
    const stock = Number(v.stock);
    if (v.stock === "" || !Number.isInteger(stock) || stock < 0) e[`${p}.stock`] = "Whole number, 0 or more";
    else if (stock > 1000000) e[`${p}.stock`] = "Up to 1,000,000";
    if (v.weightGrams !== "" && (!(Number(v.weightGrams) >= 0) || Number(v.weightGrams) > 50000)) e[`${p}.weightGrams`] = "0–50,000 g";
    const low = v.lowStockThreshold ?? "";
    if (low !== "" && (!Number.isInteger(Number(low)) || Number(low) < 0 || Number(low) > 100000)) e[`${p}.lowStockThreshold`] = "Whole number, 0–100,000";
    const code = (v.barcode ?? "").trim();
    if (code) {
      if (!/^\d+$/.test(code)) e[`${p}.barcode`] = "Digits only";
      else if (![8, 12, 13, 14].includes(code.length)) e[`${p}.barcode`] = "8, 12, 13 or 14 digits (EAN / UPC)";
      else if (!validGtin(code)) e[`${p}.barcode`] = "Check digit doesn’t match — re-scan or re-type it";
      else if (codes.has(code)) e[`${p}.barcode`] = `Same barcode as variant ${codes.get(code) + 1}`;
      else if (check?.barcodes?.[code]?.available === false) e[`${p}.barcode`] = `Barcode used by “${check.barcodes[code].product ?? "another product"}”`;
      if (!codes.has(code)) codes.set(code, i);
    }
  });

  const hsn = (f.hsn ?? "").trim();
  if (hsn && !/^\d{4,8}$/.test(hsn)) e.hsn = "4–8 digits (e.g. 33059011)";

  if (f.seoTitle.length > 70) e.seoTitle = "Up to 70 characters";
  if (f.seoDescription.length > 160) e.seoDescription = "Up to 160 characters";
  return e;
}

export const defaultVariant = (f) => f.variants.find((v) => v.isDefault) ?? f.variants[0];

// Live "Ready to publish" list. `required` items block publishing; the rest are recommendations.
export function publishChecklist(f, errors, check) {
  const has = (prefix) => Object.keys(errors).some((k) => k === prefix || k.startsWith(`${prefix}.`));
  const slug = f.slug.trim();
  const slugChecked = check?.slug?.value === slug;
  const dv = defaultVariant(f);
  const items = [
    { id: "name", label: "Product name", ok: !errors.name, required: true },
    { id: "slug", label: slugChecked || !SLUG_RX.test(slug) ? "URL slug is valid and free" : "URL slug is valid (checking availability…)", ok: !errors.slug, required: true },
    { id: "images", label: "At least one product image", ok: f.images.some((i) => IMAGE_RX.test(i.url.trim())) && !has("images"), required: true },
    { id: "description", label: "Description", ok: paras(f.description).length > 0 && !errors.description, required: true },
    { id: "benefits", label: "At least one benefit", ok: lines(f.benefits).length > 0 && !errors.benefits, required: true },
    { id: "variants", label: "Variants have a SKU, label and valid price", ok: f.variants.length > 0 && !has("variants"), required: true },
    { id: "price", label: "Selling price above ₹0", ok: Boolean(dv) && Number(dv.price) > 0, required: true },
    { id: "stock", label: "Default variant in stock", ok: Boolean(dv) && Number(dv.stock) > 0, required: false, hint: "Customers will see “Out of stock”" },
    { id: "summary", label: "Card summary", ok: Boolean(f.summary.trim()), required: false, hint: "Shown on listing cards" },
    { id: "howToUse", label: "How to use steps", ok: lines(f.howToUse).length > 0, required: false },
    { id: "seoTitle", label: "SEO title", ok: Boolean(f.seoTitle.trim()) && !errors.seoTitle, required: false, hint: "Defaults to the name" },
    { id: "seoDescription", label: "SEO description", ok: Boolean(f.seoDescription.trim()) && !errors.seoDescription, required: false, hint: "Defaults to the summary" },
  ];
  const done = items.filter((i) => i.ok).length;
  const missing = items.filter((i) => i.required && !i.ok);
  return { items, percent: Math.round((done / items.length) * 100), missing };
}

// The shape the storefront components expect (see BE Product.toPublic / toCard).
export function previewProduct(f) {
  const images = f.images.filter((i) => IMAGE_RX.test(i.url.trim())).map((i) => ({ url: i.url.trim(), alt: i.alt.trim() || f.name }));
  const dv = defaultVariant(f) ?? EMPTY_VARIANT;
  const price = toPaise(dv.price) ?? 0;
  const mrp = dv.mrp !== "" ? toPaise(dv.mrp) : null;
  return {
    name: f.name.trim() || "Product name",
    slug: f.slug.trim() || "new-product",
    tagline: f.tagline.trim(),
    summary: f.summary.trim(),
    audience: f.audience,
    type: f.type,
    badges: list(f.badges),
    images,
    image: images[0] ?? null,
    description: paras(f.description),
    benefits: lines(f.benefits),
    ingredients: { extracts: lines(f.extracts), oils: lines(f.oils), support: lines(f.support) },
    howToUse: lines(f.howToUse),
    faqs: f.faqs.filter((x) => x.q.trim() && x.a.trim()).map((x) => ({ q: x.q.trim(), a: x.a.trim() })),
    freeFrom: f.freeFrom,
    price,
    mrp,
    discountPercent: mrp && mrp > price && price > 0 ? Math.round(((mrp - price) / mrp) * 100) : 0,
    inStock: Number(dv.stock) > 0,
    defaultSku: dv.sku.trim().toUpperCase(),
    variants: f.variants.map((v) => ({ sku: v.sku.trim().toUpperCase(), label: v.label.trim() || "Variant", price: toPaise(v.price) ?? 0, stock: Number(v.stock) || 0, isDefault: v === dv })),
  };
}
