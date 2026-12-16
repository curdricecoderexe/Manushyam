import { describe, it, expect, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderRoute } from "../../test/renderRoute";
import { installFakeApi, signedInAs, admin } from "../../test/fakeApi";
import { previewProduct, publishChecklist, toPayload, validateProduct, EMPTY } from "../../lib/productForm";

const EMPTY_CART = { items: [], lines: [], count: 0, subtotal: 0, discount: 0, shipping: 0, total: 0, coupon: null, issues: [], canCheckout: false };
function base(handlers = {}) {
  return {
    ...signedInAs(admin),
    "GET /api/cart": () => [200, { cart: EMPTY_CART }],
    "GET /api/wishlist": () => [200, { products: [] }],
    "GET /api/notifications": () => [200, { notifications: [], unreadCount: 0 }],
    "GET /api/admin/products/check": (_, req) => [200, { ...(req.query.slug ? { slug: { value: req.query.slug, available: true } } : {}), skus: Object.fromEntries((req.query.skus ?? "").split(",").filter(Boolean).map((s) => [s, { available: true }])) }],
    ...handlers,
  };
}

async function openEditor(handlers) {
  const fake = installFakeApi(base(handlers));
  const user = userEvent.setup();
  renderRoute("/admin/products/new");
  const form = await screen.findByRole("form", { name: "Product details" });
  const preview = screen.getByRole("region", { name: "Live preview" });
  return { fake, user, form, preview };
}

describe("product editor live preview", () => {
  it("shows the storefront product page and listing card as you type", async () => {
    const { user, form, preview } = await openEditor();
    await user.type(within(form).getByLabelText(/^Name/), "Neem Scalp Oil");
    await user.type(within(form).getByLabelText(/^Price ₹/), "349");
    await user.type(within(form).getByLabelText(/^MRP ₹/), "499");
    await user.type(within(form).getByLabelText(/^Benefits/), "Soothes the scalp");
    await user.type(within(form).getByLabelText(/^Description/), "A cooling neem oil.");
    await user.type(within(form).getByLabelText(/^Badges/), "Bestseller");

    expect(await within(preview).findByRole("heading", { name: "Neem Scalp Oil" })).toBeInTheDocument();
    expect(within(preview).getByText("₹349")).toBeInTheDocument();
    expect(within(preview).getByText("₹499")).toBeInTheDocument();
    expect(within(preview).getByText("30% off")).toBeInTheDocument();
    expect(within(preview).getAllByText("Soothes the scalp").length).toBeGreaterThan(0);
    expect(within(preview).getByText(/For Men · Bestseller/)).toBeInTheDocument();
    expect(within(preview).getByText("Out of stock")).toBeInTheDocument();
    expect(within(preview).getByText("/solutions/neem-scalp-oil")).toBeInTheDocument();

    await user.click(within(preview).getByRole("button", { name: "Listing card" }));
    expect(within(preview).getByRole("heading", { name: "Neem Scalp Oil" }).tagName).toBe("H3");
    expect(within(preview).getByText("For Men")).toBeInTheDocument();
    // Types ~70 characters key by key; give it room when the whole suite runs in parallel.
  }, 15000);

  it("validates fields as you go, like the server does", async () => {
    const { user, form } = await openEditor();
    const sku = within(form).getByLabelText(/^SKU/);
    await user.type(sku, "ab");
    await user.tab();
    expect(await within(form).findByText("3–40 letters, numbers or hyphens")).toBeInTheDocument();
    await user.type(sku, "c-1");
    expect(within(form).queryByText("3–40 letters, numbers or hyphens")).not.toBeInTheDocument();

    await user.type(within(form).getByLabelText(/^Price ₹/), "400");
    await user.type(within(form).getByLabelText(/^MRP ₹/), "300");
    await user.tab();
    expect(within(form).getByText("MRP can’t be below the price")).toBeInTheDocument();

    await user.click(within(form).getByRole("button", { name: "Add by URL" }));
    await user.type(within(form).getByLabelText("Image URL"), "http://example.com/a.jpg");
    await user.tab();
    expect(within(form).getByText("Use an https:// URL or a /images/… path")).toBeInTheDocument();
  });

  it("warns straight away when the URL or a SKU is already used", async () => {
    const { user, form, fake } = await openEditor({
      "GET /api/admin/products/check": (_, req) => [200, { slug: { value: req.query.slug, available: req.query.slug !== "neem-oil", product: "Neem Oil" }, skus: { "MM-NEEM": { available: false, product: "Neem Oil" } } }],
    });
    await user.type(within(form).getByLabelText(/^Name/), "Neem Oil");
    await user.type(within(form).getByLabelText(/^SKU/), "MM-NEEM");
    expect(await within(form).findByText("This URL is taken by “Neem Oil”", {}, { timeout: 2000 })).toBeInTheDocument();
    expect(within(form).getByText("SKU used by “Neem Oil”")).toBeInTheDocument();
    const call = fake.calls.filter((c) => c.path === "/api/admin/products/check").at(-1);
    expect(call.query).toMatchObject({ slug: "neem-oil", skus: "MM-NEEM" });
  });

  it("blocks publishing until the required items are done, but drafts can be saved", async () => {
    const { user, form } = await openEditor();
    const checklist = screen.getByRole("region", { name: "Ready to publish" });
    await user.selectOptions(within(form).getByLabelText("Status"), "published");
    expect(within(form).getByRole("button", { name: "Create product" })).toBeDisabled();
    expect(within(checklist).getByText(/Fix \d+ required items to publish/)).toBeInTheDocument();
    await user.selectOptions(within(form).getByLabelText("Status"), "draft");
    expect(within(form).getByRole("button", { name: "Create product" })).toBeEnabled();
  });
});

describe("product form rules", () => {
  const filled = {
    ...EMPTY,
    name: "Neem Oil",
    slug: "neem-oil",
    description: "Cooling.",
    benefits: "Soothes",
    images: [{ url: "/images/products/neem.jpg", alt: "" }],
    variants: [
      { sku: "MM-A", label: "100 ml", price: "349", mrp: "", stock: "5", weightGrams: "", isDefault: true },
      { sku: "mm-a", label: "200 ml", price: "599", mrp: "", stock: "0", weightGrams: "", isDefault: false },
    ],
  };

  it("flags duplicate SKUs within the form and computes completeness", () => {
    const errors = validateProduct(filled);
    expect(errors["variants.1.sku"]).toBe("Same SKU as variant 1");
    const fixed = { ...filled, variants: [filled.variants[0], { ...filled.variants[1], sku: "MM-B" }] };
    const check = publishChecklist(fixed, validateProduct(fixed), null);
    expect(check.missing).toEqual([]);
    expect(check.percent).toBeGreaterThan(50);
    expect(previewProduct(fixed)).toMatchObject({ price: 34900, inStock: true, defaultSku: "MM-A", image: { url: "/images/products/neem.jpg", alt: "Neem Oil" } });
  });
});

const SAVED = {
  id: "p1",
  name: "Neem Oil",
  slug: "neem-oil",
  tagline: "",
  summary: "",
  description: ["Cooling."],
  audience: "unisex",
  type: "oil",
  hsn: "33059011",
  status: "draft",
  sortOrder: 0,
  concerns: [],
  freeFrom: [],
  badges: [],
  keywords: [],
  benefits: ["Soothes"],
  ingredients: {},
  howToUse: [],
  faqs: [],
  images: [],
  variants: [{ sku: "MM-NEEM-100", label: "100 ml", price: 34900, stock: 12, lowStockThreshold: 15, barcode: "8901030865237", isDefault: true }],
  seo: {},
  internal: {},
};

describe("product editor inventory", () => {
  async function openSaved(handlers = {}) {
    const fake = installFakeApi(
      base({
        "GET /api/admin/products/p1": () => [200, { product: SAVED }],
        "GET /api/admin/products/p1/movements": () => [200, { movements: [{ id: "m1", sku: "MM-NEEM-100", delta: 12, stockAfter: 12, reason: "initial", source: "admin", byEmail: "a@x.in", createdAt: "2026-12-01T10:00:00Z" }], total: 1, page: 1, pages: 1, byReason: {}, levels: {} }],
        ...handlers,
      })
    );
    const user = userEvent.setup();
    renderRoute("/admin/products/p1");
    const form = await screen.findByRole("form", { name: "Product details" });
    return { fake, user, form };
  }

  it("locks saved SKUs, shows stock level and history, and leaves stock out of the save", async () => {
    const { fake, user, form } = await openSaved({ "PATCH /api/admin/products/p1": (body) => [200, { product: { ...SAVED, variants: SAVED.variants.map((v) => ({ ...v, label: body.variants[0].label })) } }] });
    expect(within(form).getByLabelText(/^SKU/)).toHaveAttribute("readonly");
    expect(within(form).getByTestId("on-hand-MM-NEEM-100")).toHaveTextContent("12 units on hand");
    expect(within(form).getAllByText("Low").length).toBeGreaterThan(0);
    const history = screen.getByRole("region", { name: "Stock history" });
    expect(await within(history).findByText("Opening stock")).toBeInTheDocument();

    await user.clear(within(form).getByLabelText(/^Label/));
    await user.type(within(form).getByLabelText(/^Label/), "100 ml bottle");
    await user.click(within(form).getByRole("button", { name: "Save changes" }));
    const call = await vi.waitFor(() => {
      const c = fake.calls.find((x) => x.method === "PATCH" && x.path === "/api/admin/products/p1");
      if (!c) throw new Error("not saved yet");
      return c;
    });
    expect(call.body.variants[0]).toEqual(expect.not.objectContaining({ stock: expect.anything() }));
    expect(call.body.variants[0]).toMatchObject({ sku: "MM-NEEM-100", label: "100 ml bottle", barcode: "8901030865237", lowStockThreshold: 15 });
    expect(call.body.hsn).toBe("33059011");
  });

  it("adjusts stock through the ledger endpoint and keeps other unsaved edits", async () => {
    const { fake, user, form } = await openSaved({
      "PATCH /api/admin/products/p1/stock": (body) => [200, { product: { ...SAVED, variants: [{ ...SAVED.variants[0], stock: 12 + body.delta }] }, change: body.delta }],
    });
    await user.type(within(form).getByLabelText(/^Tagline/), "Cooling");
    await user.click(within(form).getByRole("button", { name: "Adjust stock for MM-NEEM-100" }));
    const dialog = await screen.findByRole("dialog", { name: "Adjust stock · MM-NEEM-100" });
    await user.type(within(dialog).getByLabelText(/^Units/), "30");
    expect(within(dialog).getByText("42")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/^Note/), "PO-118");
    await user.click(within(dialog).getByRole("button", { name: "Save adjustment" }));
    expect(await screen.findByText(/MM-NEEM-100: \+30 · now 42 on hand/)).toBeInTheDocument();
    expect(fake.calls.find((c) => c.path === "/api/admin/products/p1/stock").body).toEqual({ sku: "MM-NEEM-100", delta: 30, reason: "restock", note: "PO-118" });
    expect(within(form).getByLabelText(/^Tagline/)).toHaveValue("Cooling");
    expect(within(form).getByTestId("on-hand-MM-NEEM-100")).toHaveTextContent("42 units on hand");
  });

  it("can't remove more units than are on hand", async () => {
    const { user, form } = await openSaved();
    await user.click(within(form).getByRole("button", { name: "Adjust stock for MM-NEEM-100" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(within(dialog).getByLabelText("Reason")).toHaveValue("damage");
    await user.type(within(dialog).getByLabelText(/^Units/), "20");
    await user.click(within(dialog).getByRole("button", { name: "Save adjustment" }));
    expect(within(dialog).getByText("Only 12 in stock.")).toBeInTheDocument();
  });

  it("checks barcodes, alert levels and HSN codes", () => {
    const f = {
      ...EMPTY,
      hsn: "33A",
      variants: [
        { ...EMPTY.variants[0], sku: "MM-A", label: "x", price: "1", barcode: "8901030865230", lowStockThreshold: "-1" },
        { ...EMPTY.variants[0], sku: "MM-B", label: "y", price: "1", barcode: "8901030865237", isDefault: false },
        { ...EMPTY.variants[0], sku: "MM-C", label: "z", price: "1", barcode: "8901030865237", isDefault: false },
      ],
    };
    const e = validateProduct(f, { barcodes: {} });
    expect(e.hsn).toMatch(/4–8 digits/);
    expect(e["variants.0.barcode"]).toMatch(/Check digit/);
    expect(e["variants.0.lowStockThreshold"]).toBeDefined();
    expect(e["variants.2.barcode"]).toBe("Same barcode as variant 2");
    expect(toPayload({ ...f, hsn: "" }, { isAdmin: false, isUpdate: true }).hsn).toBeNull();
    expect(toPayload(f, { isAdmin: false }).variants[1]).toMatchObject({ stock: 0, barcode: "8901030865237" });
  });
});
