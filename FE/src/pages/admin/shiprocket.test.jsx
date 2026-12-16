import { describe, it, expect } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderRoute } from "../../test/renderRoute";
import { installFakeApi, signedInAs, admin } from "../../test/fakeApi";

const EMPTY_CART = { items: [], lines: [], count: 0, subtotal: 0, discount: 0, shipping: 0, total: 0, coupon: null, issues: [], canCheckout: false };
const IMG = { url: "/images/products/pdp-men-therapy.jpg", alt: "Men Anti-Hairfall Shampoo and Oil" };
const order = (o = {}) => ({
  id: "o1",
  orderNumber: "MM261004-RDR5M",
  user: "u1",
  email: "ananya@example.com",
  customerName: "Ananya Sharma",
  items: [{ sku: "MM-MEN-THERAPY", slug: "men-anti-hairfall-therapy", name: "Men Anti-Hairfall Therapy", variantLabel: "Shampoo + Oil", image: IMG, price: 49900, qty: 1, lineTotal: 49900 }],
  address: { fullName: "Ananya Sharma", phone: "9876543210", line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001" },
  delivery: { method: "standard" },
  amounts: { subtotal: 49900, discount: 0, shipping: 0, codFee: 0, total: 49900 },
  paymentMethod: "cod",
  status: "cod_confirmed",
  history: [{ status: "cod_confirmed", at: "2026-10-04T10:00:00Z", source: "customer" }],
  payment: {},
  refund: { status: "none" },
  shipment: { events: [], log: [] },
  createdAt: "2026-10-04T10:00:00Z",
  ...o,
});

function setup(initial, extra = {}) {
  const state = { order: initial };
  const reply = (patch) => {
    state.order = { ...state.order, shipment: { ...state.order.shipment, ...patch } };
    return [200, { order: state.order }];
  };
  const fake = installFakeApi({
    ...signedInAs(admin),
    "GET /api/cart": () => [200, { cart: EMPTY_CART }],
    "GET /api/wishlist": () => [200, { products: [] }],
    "GET /api/notifications": () => [200, { notifications: [], unreadCount: 0 }],
    "GET /api/admin/orders": () => [200, { orders: [state.order], page: 1, pages: 1, total: 1, counts: {} }],
    "GET /api/admin/orders/o1": () => [200, { order: state.order, shiprocket: true }],
    "GET /api/admin/orders/o1/packaging": () => [200, { packaging: { usingFallback: false, suggested: { box: { id: "b1" }, units: 1, weightGrams: 580 }, boxes: [{ id: "b1", name: "Small", lengthCm: 18, breadthCm: 12, heightCm: 8, fits: true, weightGrams: 580, volumetricWeightGrams: 346, chargeableWeightGrams: 580 }] } }],
    "POST /api/admin/orders/o1/shiprocket/push": () => reply({ shiprocketOrderId: "9001", shipmentId: "7001", pushedAt: "2026-10-04T11:00:00Z", box: { name: "Small", lengthCm: 18, breadthCm: 12, heightCm: 8 }, weightGrams: 580, log: [{ at: "2026-10-04T11:00:00Z", action: "push", ok: true, note: "Shiprocket order 9001" }] }),
    "GET /api/admin/orders/o1/shiprocket/couriers": () => [200, { couriers: [{ id: "51", name: "Xpressbees", rate: 7100, etaDays: 5, cod: true, rating: 3.9, recommended: false }, { id: "14", name: "Delhivery", rate: 9250, etaDays: 4, cod: true, rating: 4.1, recommended: true }], weightGrams: 580, cod: true, pincode: "560001" }],
    "POST /api/admin/orders/o1/shiprocket/awb": (body) => reply({ awb: `AWB${body.courierId}`, courier: body.courierId === "51" ? "Xpressbees" : "Delhivery" }),
    "POST /api/admin/orders/o1/shiprocket/pickup": (body) => reply({ pickupScheduledAt: "2026-10-04T12:00:00Z", pickupDate: body.date }),
    ...extra,
  });
  return { fake, state };
}

const posted = (fake, path) => fake.calls.filter((c) => c.method === "POST" && c.path === `/api/admin/orders/o1/shiprocket/${path}`);

describe("order panel · Shiprocket", () => {
  it("shows product images and pushes, picks a courier by rate and schedules the pickup", async () => {
    const user = userEvent.setup();
    const { fake } = setup(order());
    renderRoute("/admin/orders?q=MM261004-RDR5M");
    const panel = await screen.findByRole("dialog", { name: "Order MM261004-RDR5M" });

    expect(await within(panel).findByRole("img", { name: IMG.alt })).toHaveAttribute("src", IMG.url);

    await user.click(within(panel).getByRole("button", { name: "Push to Shiprocket" }));
    await waitFor(() => expect(posted(fake, "push")[0]?.body).toEqual({ boxId: "b1" }));
    expect(await within(panel).findByText("9001")).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: "Compare couriers & rates" }));
    const rates = await within(panel).findByRole("list", { name: /Couriers for PIN 560001/ });
    expect(within(rates).getAllByRole("listitem").map((r) => r.textContent)).toEqual([expect.stringContaining("Xpressbees"), expect.stringContaining("Delhivery")]);
    await user.click(within(rates).getByRole("button", { name: "Assign Xpressbees" }));
    await waitFor(() => expect(posted(fake, "awb")[0]?.body).toEqual({ courierId: "51" }));
    expect(await within(panel).findByText("AWB51")).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: "Schedule pickup" }));
    const form = within(panel).getByRole("form", { name: "Pickup" });
    await user.click(within(form).getByRole("button", { name: "Request pickup" }));
    await waitFor(() => expect(posted(fake, "pickup")[0]?.body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/));
    expect(within(panel).getByRole("button", { name: "Change courier" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Cancel in Shiprocket" })).toBeInTheDocument();
  });

  it("answers a failed delivery and shows Shiprocket errors", async () => {
    const user = userEvent.setup();
    const transit = order({ status: "shipped", shipment: { shiprocketOrderId: "9001", shipmentId: "7001", awb: "AWB14", courier: "Delhivery", alert: { kind: "ndr", title: "Delivery attempt failed", at: "2026-10-06T10:00:00Z" }, events: [{ at: "2026-10-06T09:00:00Z", status: "UNDELIVERED", location: "Bengaluru", activity: "Customer not available" }], log: [] } });
    const { fake } = setup(transit, {
      "POST /api/admin/orders/o1/shiprocket/ndr": () => [200, { order: { ...transit, shipment: { ...transit.shipment, alert: null, ndr: { action: "re-attempt", comments: "After 6pm", at: "2026-10-06T11:00:00Z" } } } }],
      "POST /api/admin/orders/o1/shiprocket/track": () => [502, { error: { code: "SHIPPING_PROVIDER_ERROR", message: "Shiprocket is down" } }],
    });
    renderRoute("/admin/orders?q=MM261004-RDR5M");
    const panel = await screen.findByRole("dialog", { name: "Order MM261004-RDR5M" });

    await user.click(await within(panel).findByRole("button", { name: "Refresh tracking" }));
    expect(await within(panel).findByText("Shiprocket is down")).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: /Delivery problem \(NDR\)/ }));
    const form = within(panel).getByRole("form", { name: "Failed delivery" });
    await user.type(within(form).getByLabelText(/Note for the courier/), "After 6pm");
    await user.click(within(form).getByRole("button", { name: "Request re-attempt" }));
    await waitFor(() => expect(posted(fake, "ndr")[0]?.body).toEqual({ action: "re-attempt", comments: "After 6pm" }));
    expect(await within(panel).findByText(/Last NDR answer/)).toBeInTheDocument();
  });

  it("books a return pickup for a delivered order", async () => {
    const user = userEvent.setup();
    const delivered = order({ status: "delivered", shipment: { shiprocketOrderId: "9001", shipmentId: "7001", awb: "AWB14", events: [], log: [] } });
    const { fake } = setup(delivered, {
      "POST /api/admin/orders/o1/shiprocket/return": (body) => [200, { order: { ...delivered, shipment: { ...delivered.shipment, return: { shiprocketOrderId: "9100", shipmentId: "7100", awb: "RET555", courier: "Delhivery", reason: body.reason, createdAt: "2026-10-08T10:00:00Z" } } } }],
    });
    renderRoute("/admin/orders?q=MM261004-RDR5M");
    const panel = await screen.findByRole("dialog", { name: "Order MM261004-RDR5M" });
    await user.click(await within(panel).findByRole("button", { name: "Book return pickup" }));
    const form = within(panel).getByRole("form", { name: "Return pickup" });
    await user.type(within(form).getByLabelText(/Reason/), "Damaged bottle");
    await user.click(within(form).getByRole("button", { name: "Book return pickup" }));
    await waitFor(() => expect(posted(fake, "return")[0]?.body).toEqual({ reason: "Damaged bottle", items: [{ sku: "MM-MEN-THERAPY", qty: 1 }] }));
    expect(await within(panel).findByText("RET555")).toBeInTheDocument();
  });
});
