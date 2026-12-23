const { Product } = require("../Models/Product");
const { HeroSlide, Faq, Page, Settings } = require("../Models/Content");
const data = require("../Data/catalogSeed");
const blog = require("../Data/blogSeed");
const { BlogCategory, BlogPost } = require("../Models/Blog");
const { preparePost } = require("./blog");

// Inserts launch content that isn't there yet. Never overwrites edits made through the admin panel.
async function seedCatalog() {
  const created = { products: 0, heroSlides: 0, faqs: 0, pages: 0, blogCategories: 0, blogPosts: 0 };

  for (const p of data.products) {
    if (!(await Product.exists({ slug: p.slug }))) {
      // create() (not insertMany) so validation and derived fields (priceFrom, inStock) apply.
      await Product.create(p);
      created.products += 1;
    }
  }
  if ((await HeroSlide.estimatedDocumentCount()) === 0) {
    await HeroSlide.insertMany(data.heroSlides);
    created.heroSlides = data.heroSlides.length;
  }
  if ((await Faq.estimatedDocumentCount()) === 0) {
    await Faq.insertMany(data.faqs);
    created.faqs = data.faqs.length;
  }
  for (const page of data.pages) {
    if (!(await Page.exists({ slug: page.slug }))) {
      await Page.create(page);
      created.pages += 1;
    }
  }
  await Settings.updateOne({ _id: "site" }, { $setOnInsert: data.settings }, { upsert: true });

  for (const c of blog.categories) {
    const res = await BlogCategory.updateOne({ slug: c.slug }, { $setOnInsert: c }, { upsert: true });
    created.blogCategories += res.upsertedCount;
  }
  const catIds = new Map((await BlogCategory.find({ slug: { $in: blog.categories.map((c) => c.slug) } })).map((c) => [c.slug, c._id]));
  for (const { category, ...post } of blog.posts) {
    if (await BlogPost.exists({ slug: post.slug })) continue;
    // Seeded HTML goes through the same sanitiser as admin edits.
    await BlogPost.create(preparePost({ ...post, status: "published", publishAt: new Date(post.publishAt), category: catIds.get(category) }));
    created.blogPosts += 1;
  }
  return created;
}

// Adds launch FAQs a store that is already running doesn't have yet (matched by question). Existing ones are
// never changed; a launch FAQ that was deleted or reworded in the admin panel comes back, so run it once.
async function addMissingFaqs() {
  const have = new Set((await Faq.find().select("question").lean()).map((f) => f.question.trim().toLowerCase()));
  const missing = data.faqs.filter((f) => !have.has(f.question.toLowerCase()));
  if (missing.length) await Faq.insertMany(missing);
  return missing.map((f) => f.question);
}

// A new (e.g. live) database gets the launch catalogue on the API's first start, so the store is never empty.
// Only when there are no products at all: a store that has products is left exactly as the admins made it.
async function seedIfEmpty() {
  if (await Product.exists({})) return null;
  return seedCatalog();
}

module.exports = { seedCatalog, seedIfEmpty, addMissingFaqs };
