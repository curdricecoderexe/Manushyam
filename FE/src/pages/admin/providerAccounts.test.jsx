import { describe, it, expect } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderRoute } from "../../test/renderRoute";
import { installFakeApi, signedInAs, admin, customer } from "../../test/fakeApi";

const EMPTY_CART = { items: [], lines: [], count: 0, subtotal: 0, discount: 0, shipping: 0, total: 0, coupon: null, issues: [], canCheckout: false };
const staff = { ...customer, id: "u5", name: "Asha Staff", email: "staff@manushyam.com", role: "staff" };

function base(user, extra = {}) {
  return installFakeApi({
    ...signedInAs(user),
    "GET /api/cart": () => [200, { cart: EMPTY_CART }],
    "GET /api/wishlist": () => [200, { products: [] }],
    "GET /api/notifications": () => [200, { notifications: [], unreadCount: 0 }],
    ...extra,
  });
}
const lastCall = (fake, method, path) => fake.calls.filter((c) => c.method === method && c.path === path).at(-1);

const SHIPMENT = {
  id: "o1",
  orderNumber: "MM261201-S0001",
  status: "shipped",
  createdAt: "2026-12-01T10:00:00Z",
  paymentMethod: "cod",
  total: 49900,
  customer: "Asha Rao",
  destination: { city: "Chennai", state: "Tamil Nadu", pincode: "600001" },
  items: [{ name: "Men Anti-Hairfall Therapy", variant: "Kit", sku: "MM-MEN-THERAPY", qty: 2 }],
  shipment: { awb: "AWB123", courier: "Delhivery", trackingUrl: "https://shiprocket.co/tracking/AWB123", lastStatus: "IN TRANSIT", alert: null, error: null, weightGrams: 650, box: "Small", pickupDate: "2026-12-02" },
};
const COUNTS = { all: 1, awaiting_pickup: 0, in_transit: 1, delivered: 0, rto: 0, issue: 0 };

describe("Shiprocket page", () => {
  it("shows the wallet balance with a recharge link, and shipments with products and status", async () => {
    const fake = base(admin, {
      "GET /api/admin/shiprocket/wallet": () => [200, { configured: true, balance: 123450, fetchedAt: "2026-12-24T05:00:00Z", rechargeUrl: "https://app.shiprocket.in/billing" }],
      "GET /api/admin/shiprocket/shipments": () => [200, { shipments: [SHIPMENT], counts: COUNTS, page: 1, pages: 1, total: 1 }],
    });
    const u = userEvent.setup();
    renderRoute("/admin/shiprocket");
    expect(await screen.findByText("₹1,234.50")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Recharge wallet/ })).toHaveAttribute("href", "https://app.shiprocket.in/billing");
    const table = await screen.findByRole("table", { name: "Shiprocket shipments" });
    expect(within(table).getByText("Men Anti-Hairfall Therapy")).toBeInTheDocument();
    expect(within(table).getByText("AWB123")).toBeInTheDocument();
    expect(within(table).getByText("Courier: IN TRANSIT")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: /Track/ })).toHaveAttribute("href", SHIPMENT.shipment.trackingUrl);

    await u.click(screen.getByRole("tab", { name: /In transit/ }));
    await waitFor(() => expect(lastCall(fake, "GET", "/api/admin/shiprocket/shipments")?.query.status).toBe("in_transit"));
  });

  it("flags a low wallet balance and hides the wallet from staff", async () => {
    base(admin, {
      "GET /api/admin/shiprocket/wallet": () => [200, { configured: true, balance: 20000, fetchedAt: "2026-12-24T05:00:00Z", rechargeUrl: "https://app.shiprocket.in/billing" }],
      "GET /api/admin/shiprocket/shipments": () => [200, { shipments: [], counts: { ...COUNTS, all: 0, in_transit: 0 }, page: 1, pages: 1, total: 0 }],
    });
    const { unmount } = renderRoute("/admin/shiprocket");
    expect(await screen.findByText("Low balance")).toBeInTheDocument();
    unmount();

    const fake = base(staff, { "GET /api/admin/shiprocket/shipments": () => [200, { shipments: [SHIPMENT], counts: COUNTS, page: 1, pages: 1, total: 1 }] });
    renderRoute("/admin/shiprocket");
    expect(await screen.findByRole("table", { name: "Shiprocket shipments" })).toBeInTheDocument();
    expect(screen.queryByText("Shiprocket wallet")).not.toBeInTheDocument();
    expect(lastCall(fake, "GET", "/api/admin/shiprocket/wallet")).toBeUndefined();
  });
});

describe("Razorpay page", () => {
  const PAYMENT = { id: "pay_1", amount: 49900, currency: "INR", status: "captured", method: "card", detail: "Visa •••• 4242", email: "c@example.com", contact: "+919876543210", fee: 1178, tax: 180, amountRefunded: 0, refundStatus: null, error: null, razorpayOrderId: "order_X1", orderNumber: "MM261201-S0001", inStore: true, createdAt: "2026-12-16T05:00:00Z" };

  it("lists payments linked to orders, switches to refunds and settlements", async () => {
    const fake = base(admin, {
      "GET /api/admin/razorpay/transactions": (_b, req) =>
        req.query.type === "settlements"
          ? [200, { configured: true, mode: "test", type: "settlements", items: [{ id: "setl_1", amount: 480000, fees: 11780, tax: 1800, status: "processed", utr: "UTR123", createdAt: "2026-12-16T05:00:00Z" }], page: 1, hasMore: false }]
          : [200, { configured: true, mode: "test", type: "payments", items: [PAYMENT], page: 1, hasMore: true }],
    });
    const u = userEvent.setup();
    renderRoute("/admin/razorpay");
    const table = await screen.findByRole("table", { name: "Razorpay payments" });
    expect(within(table).getByText("pay_1")).toBeInTheDocument();
    expect(within(table).getByText("Visa •••• 4242")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "MM261201-S0001" })).toHaveAttribute("href", "/admin/orders?q=MM261201-S0001");
    expect(screen.getByText(/Test mode/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Older/ })).toBeEnabled();

    await u.click(screen.getByRole("tab", { name: "Settlements" }));
    expect(await screen.findByRole("table", { name: "Razorpay settlements" })).toBeInTheDocument();
    expect(screen.getByText("UTR123")).toBeInTheDocument();
    expect(lastCall(fake, "GET", "/api/admin/razorpay/transactions")?.query).toMatchObject({ type: "settlements", page: "1" });
  });

  it("explains when Razorpay isn't connected and is closed to staff", async () => {
    base(admin, { "GET /api/admin/razorpay/transactions": () => [200, { configured: false, items: [], hasMore: false }] });
    const { unmount } = renderRoute("/admin/razorpay");
    expect(await screen.findByText(/Razorpay isn’t connected/)).toBeInTheDocument();
    unmount();
    base(staff);
    renderRoute("/admin/razorpay");
    expect(await screen.findByRole("heading", { name: "You don’t have access to this page" })).toBeInTheDocument();
  });
});
