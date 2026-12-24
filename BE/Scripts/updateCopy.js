// One-off content update for text already in the database (seeding never overwrites existing documents):
//   1. the brand is spelled "Manushyam" (not "ManushyaM") in store content;
//   2. shipping is charged by location, so the old "free shipping on all orders" FAQ, policy text and
//      announcement are replaced — only where they still read exactly as seeded (admin edits are kept).
// Dry run by default; pass --apply to write.  npm run update-copy [-- --apply]
require("dotenv").config({ quiet: true });
const mongoose = require("mongoose");
const { loadEnv } = require("../Config/env");
const { connectDB, disconnectDB } = require("../Config/db");

const apply = process.argv.includes("--apply");
const log = (...a) => console.log(...a); // eslint-disable-line no-console -- CLI output

// Store-content collections (customer data, orders and logs are left alone).
const COLLECTIONS = ["products", "blogposts", "blogcategories", "faqs", "pages", "settings", "appearances", "heroslides"];

// Exact seeded strings → their replacements.
const EXACT = new Map([
  ["Is shipping free?", "How much is shipping?"],
  ["Yes, shipping is free on all orders.", "Shipping charges depend on your delivery location (PIN code). The exact amount is shown at checkout before you pay."],
  [
    "Shipping is free on all orders. Any Cash on Delivery handling fee is shown at checkout before you place your order.",
    "Shipping charges depend on your delivery location (PIN code) and the delivery speed you choose. The exact shipping charge, and any Cash on Delivery fee, is shown at checkout before you place your order.",
  ],
  ["Free Shipping on all orders", "Delivery across India"],
]);

function rewrite(value) {
  if (typeof value === "string") {
    const exact = EXACT.get(value);
    const next = (exact ?? value).replaceAll("ManushyaM", "Manushyam");
    return next;
  }
  if (Array.isArray(value)) return value.map(rewrite);
  if (value && typeof value === "object" && !(value instanceof Date) && !(value instanceof mongoose.Types.ObjectId) && !Buffer.isBuffer(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v)]));
  }
  return value;
}

(async () => {
  const env = loadEnv();
  await connectDB(env.MONGODB_URI);
  const db = mongoose.connection.db;
  const existing = new Set((await db.listCollections().toArray()).map((c) => c.name));
  let changed = 0;
  for (const name of COLLECTIONS.filter((c) => existing.has(c))) {
    const col = db.collection(name);
    for await (const doc of col.find({})) {
      const { _id, ...rest } = doc;
      const next = rewrite(rest);
      const set = Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(rest[k])));
      if (!Object.keys(set).length) continue;
      changed += 1;
      log(`${apply ? "Updating" : "Would update"} ${name} ${_id}: ${Object.keys(set).join(", ")}`);
      if (apply) await col.updateOne({ _id }, { $set: set });
    }
  }
  log(changed ? `${changed} document(s) ${apply ? "updated" : "to update — run again with --apply to write"}.` : "Nothing to update.");
  await disconnectDB();
})().catch((err) => {
  console.error(err.message); // eslint-disable-line no-console -- CLI output
  process.exit(1);
});
