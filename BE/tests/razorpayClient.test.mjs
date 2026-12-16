import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
import { buildApp } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const razorpay = require("../Services/razorpay.js");

const RZ = { RAZORPAY_KEY_ID: "rzp_test_client01", RAZORPAY_KEY_SECRET: "rz-client-secret", RAZORPAY_WEBHOOK_SECRET: "rz-client-webhook" };
const ok = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("Razorpay client", () => {
  beforeEach(() => {
    buildApp(RZ); // sets the runtime env the client reads
  });
  afterEach(() => vi.restoreAllMocks());

  it("retries reads and order creation after network errors, then succeeds", async () => {
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls += 1;
      if (calls < 3) throw new TypeError("fetch failed");
      return ok({ id: "order_RETRY01", amount: 49900 });
    });
    await expect(razorpay.createRazorpayOrder({ amount: 49900, receipt: "MM1" })).resolves.toMatchObject({ id: "order_RETRY01" });
    expect(calls).toBe(3);
  });

  it("gives up after the retries with a friendly 502", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    await expect(razorpay.fetchPayment("pay_X")).rejects.toMatchObject({ status: 502, code: "PAYMENT_PROVIDER_ERROR" });
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
  });

  it("never retries money-moving calls (capture, refund)", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    await expect(razorpay.capturePayment({ paymentId: "pay_X", amount: 100 })).rejects.toMatchObject({ status: 502 });
    await expect(razorpay.refundPayment({ paymentId: "pay_X", amount: 100 })).rejects.toMatchObject({ status: 502 });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("refuses to call Razorpay at all when it isn't configured", async () => {
    buildApp({ RAZORPAY_KEY_ID: "" });
    const spy = vi.spyOn(globalThis, "fetch");
    await expect(razorpay.fetchPayment("pay_X")).rejects.toMatchObject({ status: 503, code: "PAYMENTS_UNAVAILABLE" });
    expect(spy).not.toHaveBeenCalled();
  });
});
