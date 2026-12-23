// Writes the store's current catalogue and storefront content back into Data/catalogSeed.js, so edits made in
// the admin panel are kept in git: `npm run catalog:export`. Review the diff before committing.
//
//   npm run catalog:export                                   → reads MONGODB_URI from BE/.env
//   MONGODB_URI="<live uri>" npm run catalog:export          → reads another database (e.g. the live one)
//   npm run catalog:export -- --out /tmp/catalog.js          → writes somewhere else
//
// Exported: products, hero slides, FAQs, policy pages and site settings: what `npm run seed` loads.
// Left out on purpose:
//   - ids, timestamps, ratings (rebuilt from reviews) and derived fields (priceFrom, inStock)
//   - product cost price, supplier and notes (business-only; never in the repo)
//   - "related products" links (database ids that mean nothing in a new database)
// Blog posts, orders, customers and other personal data are never exported.
require("dotenv").config({ quiet: true });
const fs = require("fs");
const path = require("path");
const { loadEnv } = require("../Config/env");
const { connectDB, disconnectDB } = require("../Config/db");
const { Product } = require("../Models/Product");
const { HeroSlide, Faq, Page, Settings } = require("../Models/Content");

const DEFAULT_OUT = path.resolve(__dirname, "../Data/catalogSeed.js");
const DROP = new Set(["_id", "__v", "createdAt", "updatedAt"]);
const PRODUCT_DROP = new Set([...DROP, "rating", "priceFrom", "inStock", "internal", "related"]);

// Plain JSON-safe copy without database-only fields; empty values are left out to keep the file short.
function clean(value, drop = DROP) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => clean(v, null));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (drop?.has(k) || k === "_id" || v === undefined || v === null) continue;
      if (Array.isArray(v) && v.length === 0) continue;
      out[k] = clean(v, null);
    }
    return out;
  }
  return value;
}

function render(data) {
  const block = (name, value) => `const ${name} = ${JSON.stringify(value, null, 2)};\n`;
  return [
    "// Catalogue and storefront content exported from the store database by `npm run catalog:export`",
    `// on ${new Date().toISOString().slice(0, 10)}. \`npm run seed\` loads it into an empty store and never overwrites admin edits.`,
    "// Re-run the export after editing in the admin panel; hand edits here are replaced by the next export.",
    "",
    block("products", data.products),
    block("heroSlides", data.heroSlides),
    block("faqs", data.faqs),
    block("pages", data.pages),
    block("settings", data.settings),
    "module.exports = { products, heroSlides, faqs, pages, settings };",
    "",
  ].join("\n");
}

async function exportCatalog() {
  const [products, heroSlides, faqs, pages, settings] = await Promise.all([
    Product.find().sort({ sortOrder: 1, createdAt: 1 }).lean(),
    HeroSlide.find().sort({ sortOrder: 1, createdAt: 1 }).lean(),
    Faq.find().sort({ sortOrder: 1, createdAt: 1 }).lean(),
    Page.find().sort({ sortOrder: 1, createdAt: 1 }).lean(),
    Settings.findById("site").lean(),
  ]);
  return {
    products: products.map((p) => clean(p, PRODUCT_DROP)),
    heroSlides: heroSlides.map((s) => clean(s)),
    faqs: faqs.map((f) => clean(f)),
    pages: pages.map((p) => clean(p)),
    settings: settings ? clean(settings) : {},
  };
}

/* eslint-disable no-console -- CLI output */
async function main() {
  const i = process.argv.indexOf("--out");
  const out = i > -1 ? path.resolve(process.argv[i + 1]) : DEFAULT_OUT;
  await connectDB(loadEnv().MONGODB_URI, { retries: 1 });
  const data = await exportCatalog();
  await disconnectDB();
  if (!data.products.length) throw new Error("the database has no products; nothing written (wrong MONGODB_URI?)");
  fs.writeFileSync(out, render(data));
  console.log(
    `Wrote ${path.relative(process.cwd(), out)}: ${data.products.length} products, ${data.heroSlides.length} hero slides, ` +
      `${data.faqs.length} FAQs, ${data.pages.length} pages and the site settings. Check \`git diff\` before committing.`
  );
}

if (require.main === module) {
  main().catch(async (err) => {
    console.error(`Catalogue export failed: ${err.message}`);
    await disconnectDB().catch(() => {});
    process.exit(1);
  });
}

module.exports = { exportCatalog, render };
