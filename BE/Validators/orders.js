const { z } = require("zod");
const { ORDER_STATUSES, PAYMENT_METHODS, DELIVERY_METHODS } = require("../Models/Order");
const { INDIA_STATES } = require("../Data/indiaStates");

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Not found");
const pincode = z.string().trim().regex(/^[1-9][0-9]{5}$/, "Enter a valid 6-digit PIN code");
const paise = z.number().int().min(0).max(10_000_000);
const orderNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^MM\d{6}-[A-Z0-9]{5}$/, "Enter your order number, e.g. MM261004-7KQ2X");
const note = z.string().trim().max(300).optional();
const eta = z.object({ min: z.number().int().min(0).max(30), max: z.number().int().min(0).max(30) }).strict().refine((e) => e.max >= e.min, { message: "Max days must be at least min days" });
// Spaces and lower case from a typed or scanned India Post barcode are fine; the check digit is verified later.
const articleNumber = z
  .string()
  .max(30)
  .transform((v) => v.replace(/\s+/g, "").toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}\d{9}IN$/, "13 characters, e.g. EK123456785IN"));
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");
const page = z.coerce.number().int().min(1).max(500).default(1);

const cm = z.number().min(0.5, "At least 0.5 cm").max(300, "At most 300 cm");
const grams = z.number().int("Whole grams").min(0).max(100000);
function boxSchema() {
  return z
    .object({
      name: z.string().trim().min(1, "Give the box a name").max(60),
      code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9-]{1,20}$/, "Letters, numbers or -")
        .nullable()
        .optional(),
      lengthCm: cm,
      breadthCm: cm,
      heightCm: cm,
      emptyWeightGrams: grams.optional(),
      maxWeightGrams: grams.min(1).nullable().optional(),
      maxUnits: z.number().int().min(1).max(500).nullable().optional(),
      isActive: z.boolean().optional(),
      isDefault: z.boolean().optional(),
      notes: z.string().trim().max(200).optional(),
    })
    .strict();
}

const schemas = {
  deliveryCheck: z.object({ pincode, subtotal: z.coerce.number().int().min(0).max(10_000_000).optional() }).strict(),
  quote: z
    .object({
      addressId: objectId.optional(),
      pincode: pincode.optional(),
      deliveryMethod: z.enum(DELIVERY_METHODS).optional(),
      paymentMethod: z.enum(PAYMENT_METHODS).optional(),
    })
    .strict(),
  place: z
    .object({
      addressId: objectId,
      deliveryMethod: z.enum(DELIVERY_METHODS),
      paymentMethod: z.enum(PAYMENT_METHODS),
      // The total the customer reviewed; the order is refused if the server's total differs.
      expectedTotal: paise,
    })
    .strict(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, "Send an Idempotency-Key header (16–64 letters, digits, - or _)"),
  orderParam: z.object({ orderNumber }).strict(),
  listQuery: z.object({ page }).strict(),
  // "I paid but the order isn't confirmed": the Razorpay payment id, or nothing to just check again.
  claimPayment: z
    .object({
      paymentId: z
        .string()
        .trim()
        .regex(/^pay_[A-Za-z0-9]{6,40}$/, "Enter the payment id from Razorpay, e.g. pay_29QQoUBi66xm2f")
        .optional(),
    })
    .strict(),
  adminClaimPayment: z
    .object({
      paymentId: z.string().trim().regex(/^pay_[A-Za-z0-9]{6,40}$/, "Enter the payment id from Razorpay, e.g. pay_29QQoUBi66xm2f"),
      // Admins only: apply a payment that isn't linked to this order at Razorpay (checked by hand).
      allowUnlinked: z.boolean().optional(),
    })
    .strict(),
  verifyPayment: z
    .object({
      razorpay_order_id: z.string().regex(/^order_[A-Za-z0-9]{6,40}$/),
      razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]{6,40}$/),
      razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i),
    })
    .strict(),
  codConfirm: z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") }).strict(),
  cancel: z.object({ reason: z.string().trim().max(200).optional() }).strict(),
  track: z.object({ orderNumber, email: z.string().trim().toLowerCase().email("Enter the email used for the order").max(254) }).strict(),

  // --- admin ---
  idParam: z.object({ id: objectId }).strict(),
  adminListQuery: z
    .object({
      status: z.enum(ORDER_STATUSES).optional(),
      paymentMethod: z.enum(PAYMENT_METHODS).optional(),
      deliveryMethod: z.enum(DELIVERY_METHODS).optional(),
      q: z.string().trim().max(80).optional(),
      page,
    })
    .strict(),
  statusUpdate: z
    .object({
      status: z.enum(ORDER_STATUSES),
      note,
      // Manual shipping (when Shiprocket isn't used for this order).
      shipment: z
        .object({
          courier: z.string().trim().max(60).optional(),
          awb: z.string().trim().regex(/^[A-Za-z0-9-]{4,40}$/, "Invalid AWB").optional(),
          trackingUrl: z.string().trim().url().max(300).startsWith("https://", "Use an https link").optional(),
          // Local / instant delivery.
          riderName: z.string().trim().max(60).optional(),
          riderPhone: z.string().trim().regex(/^[6-9]\d{9}$/, "Enter a 10-digit mobile number").optional(),
        })
        .strict()
        .optional(),
      // Box to ship in when packing (Admin → Box sizes); empty = the suggested box.
      boxId: objectId.optional(),
      // Who ships it, chosen when packing. "manual" = no automatic booking. Empty = the order's default.
      partner: z.enum(["shiprocket", "india_post", "local", "manual"]).optional(),
      articleNumber: articleNumber.optional(),
    })
    .strict(),
  indiaPostBook: z.object({ boxId: objectId.optional(), articleNumber: articleNumber.optional() }).strict(),
  indiaPostRate: z.object({ boxId: objectId.optional() }).strict(),
  bookShipment: z.object({ boxId: objectId.optional() }).strict(),
  // --- Shiprocket actions from the order panel ---
  srPush: z.object({ boxId: objectId.optional() }).strict(),
  srAwb: z.object({ courierId: z.string().trim().regex(/^\d{1,8}$/, "Pick a courier").optional() }).strict(),
  srPickup: z
    .object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
        .refine((d) => {
          const day = new Date(`${d}T00:00:00+05:30`).getTime();
          const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) + "T00:00:00+05:30").getTime();
          return day >= today && day <= today + 7 * 86400000;
        }, "Pick a day in the next week")
        .optional(),
    })
    .strict(),
  srNdr: z
    .object({
      action: z.enum(["re-attempt", "return"]),
      comments: z.string().trim().max(200).optional(),
      phone: z.string().trim().regex(/^[6-9]\d{9}$/, "Enter a 10-digit mobile number").optional(),
      address: z.string().trim().max(200).optional(),
    })
    .strict(),
  srReturn: z
    .object({
      reason: z.string().trim().min(3, "Give a reason").max(300),
      items: z
        .array(z.object({ sku: z.string().trim().toUpperCase().max(40), qty: z.number().int().min(1).max(100) }).strict())
        .max(20)
        .optional(),
    })
    .strict(),
  boxSize: boxSchema(),
  boxSizeUpdate: boxSchema().partial(),
  refundChallenge: z
    .object({
      amount: z.number().int().min(1).max(10_000_000).optional(),
    })
    .strict(),
  refund: z
    .object({
      amount: z.number().int().min(1).max(10_000_000).optional(),
      note,
      reference: z.string().trim().max(120).optional(),
      challengeId: z.string().uuid(),
      code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code"),
    })
    .strict(),
  deliverySettings: z
    .object({
      standard: z.object({ fee: paise.max(500000), eta }).strict().partial().optional(),
      freeShippingThreshold: paise.optional(),
      express: z.object({ enabled: z.boolean(), fee: paise.max(500000), eta }).strict().partial().optional(),
      instant: z
        .object({
          enabled: z.boolean(),
          fee: paise.max(500000),
          etaHours: z.object({ min: z.number().int().min(0).max(24), max: z.number().int().min(0).max(24) }).strict().refine((e) => e.max >= e.min, { message: "Max hours must be at least min hours" }),
          opensAt: hhmm,
          cutoffAt: hhmm,
          days: z.array(z.number().int().min(0).max(6)).max(7),
          codAvailable: z.boolean(),
          maxOrder: paise,
          maxWeightGrams: z.number().int().min(0).max(100000),
        })
        .strict()
        .partial()
        .refine((v) => !v.opensAt || !v.cutoffAt || v.opensAt < v.cutoffAt, { message: "The cut-off must be after the opening time", path: ["cutoffAt"] })
        .optional(),
      cod: z.object({ enabled: z.boolean(), fee: paise.max(500000), maxOrder: paise }).strict().partial().optional(),
      minOrder: paise.optional(),
      serviceByDefault: z.boolean().optional(),
    })
    .strict(),
  pincodeRule: z
    .object({
      pincode: z.string().trim().regex(/^[1-9][0-9]{2}([0-9]{3})?$/, "Use a 6-digit PIN or a 3-digit region"),
      city: z.string().trim().max(60).optional(),
      state: z.enum(INDIA_STATES).optional(),
      serviceable: z.boolean().optional(),
      codAvailable: z.boolean().optional(),
      standardFee: paise.max(500000).optional(),
      eta: eta.optional(),
      expressAvailable: z.boolean().optional(),
      instantAvailable: z.boolean().optional(),
      note: z.string().trim().max(140).optional(),
      isActive: z.boolean().optional(),
    })
    .strict(),
};
schemas.pincodeRuleUpdate = schemas.pincodeRule.partial().strict();

module.exports = { schemas };
