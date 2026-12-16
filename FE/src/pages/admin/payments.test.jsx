import { describe, it, expect } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderRoute } from "../../test/renderRoute";
import { installFakeApi, signedInAs, admin, customer } from "../../test/fakeApi";
import { timeAgo } from "../../lib/payments";

const staff = { ...customer, id: "s1", email: "staff@example.com", role: "staff" };
const EMPTY_CART = { items: [], lines: [], count: 0, subtotal: 0, discount: 0, shipping: 0, total: 0, coupon: null, issues: [], canCheckout: false };
const now = new Date().toISOString();

const STATUS = {
  razorpay: { configured: true, mode: "live", keyId: "rzp_live_AbCd…", accountLocked: true, autoRefundOnCancel: true, refundSpeed: "normal", webhookPath: "/api/webhooks/razorpay", events: ["payment.captured", "refund.processed", "payment.dispute.created"] },
  webhooks: { lastReceivedAt: { razorpay: now }, last24h: { processed: 14, ignored: 2 }, failing: 1, stuck: 0, maxAttempts: 12 },
};
const ev = (o = {}) => ({ id: "w1", provider: "razorpay", eventId: "evt_1", type: "payment.captured", status: "processed", attempts: 1, lastError: null, note: null, refs: [], order: "o1", orderNumber: "MM261004-RDR5M", receivedAt: now, processedAt: now, nextAttemptAt: null, ...o });

function base(user, extra = {}) {
  return installFakeApi({
    ...signedInAs(user),
    "GET /api/cart": () => [200, { cart: EMPTY_CART }],
    "GET /api/wishlist": () => [200, { products: [] }],
    "GET /api/notifications": () => [200, { notifications: [], unreadCount: 0 }],
    "GET /api/admin/payments/status": () => [200, STATUS],
    ...extra,
  });
}

describe("payments & webhooks page", () => {
  it("is closed to staff", async () => {
    base(staff);
    renderRoute("/admin/payments");
    expect(await screen.findByRole("heading", { name: "You don’t have access to this page" })).toBeInTheDocument();
  });

  it("shows the Razorpay set-up and health, filters the log and replays a failed event", async () => {
    const user = userEvent.setup();
    let failed = ev({ id: "w2", eventId: "evt_2", type: "payment.authorized", status: "failed", attempts: 2, lastError: "Razorpay unreachable", nextAttemptAt: now });
    const fake = base(admin, {
      "GET /api/admin/payments/webhooks": (body, req) => [200, { events: req.query.status === "failed" ? [failed] : [ev(), failed], page: 1, pages: 1, total: 2, types: ["payment.authorized", "payment.captured"] }],
      "GET /api/admin/payments/webhooks/w2": () => [200, { event: { ...failed, payload: { event: "payment.authorized", payload: { payment: { entity: { id: "pay_1" } } } } } }],
      "POST /api/admin/payments/webhooks/w2/replay": () => {
        failed = { ...failed, status: "processed", attempts: 3, lastError: null };
        return [200, { event: { ...failed, payload: {} } }];
      },
    });
    renderRoute("/admin/payments");
    expect(await screen.findByRole("heading", { name: "Payments & webhooks" })).toBeInTheDocument();
    expect(await screen.findByText("Live — taking real payments")).toBeInTheDocument();
    expect(screen.getByText(/\/api\/webhooks\/razorpay$/)).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Webhook events to enable" })).getByText("payment.dispute.created")).toBeInTheDocument();
    expect(screen.getByText("Failed — retrying")).toBeInTheDocument();

    const table = await screen.findByRole("table", { name: "Webhook events" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    await user.selectOptions(screen.getByLabelText("Status"), "failed");
    await waitFor(() => expect(fake.calls.filter((c) => c.path === "/api/admin/payments/webhooks").at(-1).query).toMatchObject({ status: "failed" }));

    await user.click(await screen.findByRole("button", { name: "payment.authorized" }));
    const dialog = await screen.findByRole("dialog", { name: "Webhook event" });
    expect(await within(dialog).findByText("Razorpay unreachable")).toBeInTheDocument();
    expect(within(dialog).getByText(/"pay_1"/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Replay now" }));
    expect(await screen.findByText("Event applied.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Replay now" })).not.toBeInTheDocument();
    expect(within(dialog).queryByText("Razorpay unreachable")).not.toBeInTheDocument();
  });

  it("warns when no Razorpay webhook has ever arrived", async () => {
    base(admin, {
      "GET /api/admin/payments/status": () => [200, { ...STATUS, webhooks: { ...STATUS.webhooks, lastReceivedAt: {} } }],
      "GET /api/admin/payments/webhooks": () => [200, { events: [], page: 1, pages: 1, total: 0, types: [] }],
    });
    renderRoute("/admin/payments");
    expect(await screen.findByText(/No Razorpay webhook has arrived yet/)).toBeInTheDocument();
    expect(await screen.findByText("No webhook events match.")).toBeInTheDocument();
  });

  it("formats relative times", () => {
    const t = Date.parse("2026-12-13T10:00:00Z");
    expect(timeAgo(null, t)).toBe("never");
    expect(timeAgo("2026-12-13T09:59:30Z", t)).toBe("just now");
    expect(timeAgo("2026-12-13T09:45:00Z", t)).toBe("15 min ago");
    expect(timeAgo("2026-12-13T05:00:00Z", t)).toBe("5 h ago");
    expect(timeAgo("2026-12-08T10:00:00Z", t)).toBe("5 days ago");
  });
});

const order = (o = {}) => ({
  id: "o1",
  orderNumber: "MM261004-RDR5M",
  user: "u1",
  email: "ananya@example.com",
  customerName: "Ananya Sharma",
  items: [{ sku: "MM-MEN-THERAPY", slug: "men-anti-hairfall-therapy", name: "Men Anti-Hairfall Therapy", price: 49900, qty: 1, lineTotal: 49900 }],
  address: { fullName: "Ananya Sharma", phone: "9876543210", line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001" },
  delivery: { method: "standard" },
  amounts: { subtotal: 49900, discount: 0, shipping: 0, codFee: 0, total: 49900 },
  paymentMethod: "razorpay",
  status: "payment_pending",
  history: [],
  payment: { razorpayOrderId: "order_ABC", failedAttempts: 1, lastError: "Card declined" },
  refund: { status: "none" },
  shipment: { events: [], log: [] },
  createdAt: now,
  ...o,
});

describe("order panel · payment", () => {
  it("lets staff check an unpaid order with Razorpay", async () => {
    const user = userEvent.setup();
    let current = order();
    const fake = base(staff, {
      "GET /api/admin/orders": () => [200, { orders: [current], page: 1, pages: 1, total: 1, counts: {} }],
      "GET /api/admin/orders/o1": () => [200, { order: current, shiprocket: false }],
      "POST /api/admin/orders/o1/reconcile": () => {
        current = order({ status: "paid", payment: { razorpayOrderId: "order_ABC", razorpayPaymentId: "pay_OK", capturedAt: now, method: "upi" } });
        return [200, { order: current, result: "paid" }];
      },
    });
    renderRoute("/admin/orders?q=MM261004-RDR5M");
    const panel = await screen.findByRole("dialog", { name: "Order MM261004-RDR5M" });
    const payment = await within(panel).findByRole("region", { name: "Payment" });
    expect(within(payment).getByText("Card declined")).toBeInTheDocument();
    expect(within(payment).queryByRole("button", { name: "Payment attempts & webhooks" })).not.toBeInTheDocument();
    await user.click(within(payment).getByRole("button", { name: "Check with Razorpay" }));
    await waitFor(() => expect(fake.calls.some((c) => c.method === "POST" && c.path === "/api/admin/orders/o1/reconcile")).toBe(true));
    expect(await within(payment).findByText("pay_OK")).toBeInTheDocument();
    expect(within(payment).queryByRole("button", { name: "Check with Razorpay" })).not.toBeInTheDocument();
  });

  it("shows a dispute and, for admins, Razorpay's attempts and webhooks", async () => {
    const user = userEvent.setup();
    const paid = order({ status: "delivered", payment: { razorpayOrderId: "order_ABC", razorpayPaymentId: "pay_OK", capturedAt: now, method: "card", dispute: { id: "disp_1", status: "action_required", amount: 49900, reason: "Item not received", respondBy: now } } });
    base(admin, {
      "GET /api/admin/orders": () => [200, { orders: [paid], page: 1, pages: 1, total: 1, counts: {} }],
      "GET /api/admin/orders/o1": () => [200, { order: paid, shiprocket: false }],
      "GET /api/admin/orders/o1/payments": () => [200, { available: true, payments: [{ id: "pay_FAIL", status: "failed", method: "card", amount: 49900, amountRefunded: 0, captured: false, error: "Bank declined", createdAt: now }, { id: "pay_OK", status: "captured", method: "card", amount: 49900, amountRefunded: 0, captured: true, error: null, createdAt: now }], events: [ev()] }],
    });
    renderRoute("/admin/orders?q=MM261004-RDR5M");
    const panel = await screen.findByRole("dialog", { name: "Order MM261004-RDR5M" });
    const payment = await within(panel).findByRole("region", { name: "Payment" });
    expect(within(payment).getByText("Action required")).toBeInTheDocument();
    expect(within(payment).getByText(/Item not received/)).toBeInTheDocument();
    await user.click(within(payment).getByRole("button", { name: "Payment attempts & webhooks" }));
    const attempts = await within(payment).findByRole("list", { name: "Payment attempts" });
    expect(within(attempts).getByText("Bank declined")).toBeInTheDocument();
    expect(within(within(payment).getByRole("list", { name: "Webhooks for this order" })).getByText("payment.captured")).toBeInTheDocument();
    expect(within(payment).getByRole("link", { name: "Open in the webhook log" })).toHaveAttribute("href", "/admin/payments?q=MM261004-RDR5M");
  });
});
