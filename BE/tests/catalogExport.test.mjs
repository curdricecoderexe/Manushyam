import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { startDb, stopDb, clearDb } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { Product } = require("../Models/Product.js");
const { Faq, Page } = require("../Models/Content.js");
const { seedCatalog, seedIfEmpty } = require("../Services/seed.js");
const { exportCatalog, render } = require("../Scripts/exportCatalog.js");
const seed = require("../Data/catalogSeed.js");

beforeAll(startDb);
afterAll(stopDb);

describe("catalogue export (npm run catalog:export)", () => {
  it("writes admin edits back in the seed's shape, without business-only or database-only fields", async () => {
    await clearDb();
    await seedCatalog();
    const first = seed.products[0];
    await Product.updateOne(
      { slug: first.slug },
      { $set: { name: "Edited in admin", "variants.0.price": 55500, internal: { costPrice: 12000, supplier: "Secret Herbs" }, "rating.average": 4.9 } }
    );
    await Faq.create({ topic: "orders", question: "Added in admin?", answer: "Yes.", sortOrder: 999 });

    const data = await exportCatalog();
    const edited = data.products.find((p) => p.slug === first.slug);
    expect(edited.name).toBe("Edited in admin");
    expect(edited.variants[0].price).toBe(55500);
    for (const key of ["_id", "__v", "internal", "rating", "priceFrom", "inStock", "createdAt", "related"]) expect(edited).not.toHaveProperty(key);
    expect(JSON.stringify(data)).not.toContain("Secret Herbs");
    expect(data.faqs.at(-1).question).toBe("Added in admin?");
    expect(data.settings.rating).toEqual(seed.settings.rating);
    expect(data.products).toHaveLength(seed.products.length);

    // The written file seeds an empty store with the same content.
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "catalog-")), "catalogSeed.js");
    fs.writeFileSync(file, render(data));
    const written = require(file);
    expect(written.products).toEqual(data.products);

    await clearDb();
    for (const p of written.products) await Product.create(p);
    await Faq.insertMany(written.faqs);
    for (const p of written.pages) await Page.create(p);
    const reloaded = await Product.findOne({ slug: first.slug });
    expect(reloaded.name).toBe("Edited in admin");
    expect(reloaded.priceFrom).toBe(Math.min(...written.products.find((p) => p.slug === first.slug).variants.map((v) => v.price)));
    expect(await Faq.countDocuments()).toBe(written.faqs.length);
  });
});

describe("seed on first start (SEED_ON_EMPTY)", () => {
  it("loads the launch catalogue into an empty database, and never touches a store that has products", async () => {
    await clearDb();
    const created = await seedIfEmpty();
    expect(created.products).toBe(seed.products.length);
    expect(await Product.countDocuments()).toBe(seed.products.length);

    await Product.deleteOne({ slug: seed.products[0].slug });
    expect(await seedIfEmpty()).toBeNull();
    expect(await Product.countDocuments()).toBe(seed.products.length - 1);
  });
});
