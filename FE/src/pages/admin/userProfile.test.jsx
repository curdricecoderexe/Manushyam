import { describe, it, expect } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderRoute } from "../../test/renderRoute";
import { installFakeApi, signedInAs, admin } from "../../test/fakeApi";

const EMPTY_CART = { items: [], lines: [], count: 0, subtotal: 0, discount: 0, shipping: 0, total: 0, coupon: null, issues: [], canCheckout: false };
const IMG = { url: "/images/products/pdp-men-therapy.jpg", alt: "Men therapy" };
const now = "2026-11-20T10:00:00Z";

const detail = {
  user: { id: "u2", name: "Kavya Iyer", email: "kavya@example.com", phone: "9876543210", role: "customer", isActive: true, emailVerified: true, deletedAt: null, blockedAt: null, createdAt: "2026-01-10T10:00:00Z", lastLoginAt: now, lockedUntil: null, failedLoginCount: 0 },
  stats: { orders: 3, spent: 149700, avgOrder: 49900, cancelled: 0, lastOrderAt: now },
  cart: { lines: [{ sku: "MM-MEN-THERAPY", slug: "men", name: "Men Anti-Hairfall Therapy", variantLabel: "Kit", image: IMG, qty: 2, price: 49900, mrp: 59900, lineTotal: 99800, inStock: true, availableQty: 10 }], unavailable: [], count: 2, subtotal: 99800, discount: 0, total: 99800, coupon: null, issues: [], updatedAt: now },
  wishlist: [],
  addresses: [{ id: "a1", fullName: "Kavya Iyer", phone: "9876543210", line1: "4 Lake Rd", city: "Chennai", state: "Tamil Nadu", pincode: "600001", isDefault: true }],
  addressCount: 1,
  recentOrders: [],
  reviews: [],
  support: { chats: 0, recentChats: [], contactMessages: 1, newsletter: "subscribed" },
  insights: {
    firstOrderAt: "2026-02-01T10:00:00Z",
    customerForDays: 314,
    products: [{ sku: "MM-MEN-THERAPY", name: "Men Anti-Hairfall Therapy", variantLabel: "Kit", slug: "men", image: IMG, units: 3, spent: 149700, orders: 3, lastBoughtAt: now }],
    payments: { cod: { orders: 2, amount: 99800 }, razorpay: { orders: 1, amount: 49900 } },
    refunds: [],
    refundedTotal: 0,
    coupons: [{ code: "RITUAL10", discount: 4990, orderNumber: "MM261101-AAAAA", status: "delivered", at: now }],
  },
  contactMessages: [{ id: "c1", subject: "orders", status: "new", preview: "Where is my parcel?", createdAt: now }],
  notifications: { unread: 1, recent: [{ id: "n1", type: "order", title: "Your order has shipped", body: "", read: false, createdAt: now }] },
  adminHistory: [{ id: "h1", action: "user.role", summary: "kavya@example.com", actorEmail: "admin@manushyam.com", actorRole: "admin", before: { role: "staff" }, after: { role: "customer" }, createdAt: now }],
  security: { failedLogins30d: 0, sessions: [], ips: [], events: [{ id: "e1", type: "auth.login", severity: "info", ip: "203.0.113.5", createdAt: now }], link: "/admin/security?tab=users&user=u2" },
};

const orders = (status) => ({
  orders: status === "delivered" ? [] : [{ id: "o1", orderNumber: "MM261101-AAAAA", status: "delivered", paymentMethod: "cod", amounts: { subtotal: 49900, discount: 4990, shipping: 0, codFee: 0, total: 44910 }, coupon: "RITUAL10", refund: null, awb: "AWB1", courier: "Delhivery", invoiceNumber: "MM/26-27/000009", shipTo: "Chennai 600001", items: [{ sku: "MM-MEN-THERAPY", name: "Men Anti-Hairfall Therapy", variantLabel: "Kit", image: IMG, qty: 1, price: 49900, lineTotal: 49900 }], createdAt: now }],
  total: status === "delivered" ? 0 : 1,
  page: 1,
  pages: 1,
});

describe("full user profile", () => {
  it("shows every part of the account on one page with a section menu", async () => {
    const user = userEvent.setup();
    const fake = installFakeApi({
      ...signedInAs(admin),
      "GET /api/cart": () => [200, { cart: EMPTY_CART }],
      "GET /api/wishlist": () => [200, { products: [] }],
      "GET /api/notifications": () => [200, { notifications: [], unreadCount: 0 }],
      "GET /api/admin/users/u2": () => [200, detail],
      "GET /api/admin/users/u2/orders": (_, req) => [200, orders(req.query.status)],
    });
    renderRoute("/admin/users/u2");

    expect(await screen.findByRole("heading", { level: 1, name: "Kavya Iyer" })).toBeInTheDocument();
    // Section menu (chip bar for phones and sidebar for desktop).
    expect(screen.getAllByRole("navigation", { name: "Profile sections" })).toHaveLength(2);
    for (const title of ["Account & access", "Buying insights", "Cart", "Wishlist", "Orders", "Addresses", "Reviews & support", "Notifications", "Security", "Admin history"]) {
      expect(screen.getByRole("heading", { level: 2, name: new RegExp(`^${title}`) })).toBeInTheDocument();
    }

    const insights = screen.getByRole("region", { name: /Buying insights/ });
    expect(within(insights).getByRole("list", { name: "Products bought" })).toHaveTextContent(/3 units/);
    expect(within(insights).getByText("RITUAL10")).toBeInTheDocument();
    expect(within(insights).getByText("Cash on Delivery")).toBeInTheDocument();

    expect(within(screen.getByRole("region", { name: /^Cart/ })).getByText("Men Anti-Hairfall Therapy")).toBeInTheDocument();
    expect(screen.getByText("Where is my parcel?")).toBeInTheDocument();
    expect(screen.getByText("Your order has shipped")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: /Admin history/ })).getByText("user.role")).toBeInTheDocument();

    // Full order history: expand an order to see its items, filter by status.
    const ordersRegion = screen.getByRole("region", { name: /^Orders/ });
    const toggle = await within(ordersRegion).findByRole("button", { name: /MM261101-AAAAA/ });
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(ordersRegion).getByText("Invoice MM/26-27/000009")).toBeInTheDocument();
    await user.selectOptions(within(ordersRegion).getByLabelText("Status"), "delivered");
    await waitFor(() => expect(fake.calls.filter((c) => c.path === "/api/admin/users/u2/orders").at(-1).query).toMatchObject({ status: "delivered" }));
    expect(await within(ordersRegion).findByText("No orders with this status.")).toBeInTheDocument();
  });

  it("is linked from the users list", async () => {
    installFakeApi({
      ...signedInAs(admin),
      "GET /api/cart": () => [200, { cart: EMPTY_CART }],
      "GET /api/wishlist": () => [200, { products: [] }],
      "GET /api/notifications": () => [200, { notifications: [], unreadCount: 0 }],
      "GET /api/admin/users": () => [200, { users: [{ ...detail.user, orders: 3, spent: 149700 }], total: 1, page: 1, pages: 1, counts: { customer: 1 } }],
    });
    renderRoute("/admin/users");
    expect(await screen.findByRole("link", { name: "Full profile →" })).toHaveAttribute("href", "/admin/users/u2");
  });
});
