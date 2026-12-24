const { z } = require("zod");
const { WEBHOOK_STATUSES } = require("../Models/Order");

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Not found");

const istDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

const schemas = {
  idParam: z.object({ id: objectId }).strict(),
  // Razorpay account history (payments / refunds / settlements), IST dates inclusive.
  transactionsQuery: z
    .object({
      type: z.enum(["payments", "refunds", "settlements"]).default("payments"),
      from: istDate.optional(),
      to: istDate.optional(),
      page: z.coerce.number().int().min(1).max(200).default(1),
    })
    .strict(),
  // Orders booked with Shiprocket.
  shipmentsQuery: z
    .object({
      status: z.enum(["all", "awaiting_pickup", "in_transit", "delivered", "rto", "issue"]).default("all"),
      q: z.string().trim().max(60).optional(),
      page: z.coerce.number().int().min(1).max(500).default(1),
    })
    .strict(),
  webhookListQuery: z
    .object({
      provider: z.enum(["razorpay", "shiprocket"]).optional(),
      status: z.enum(WEBHOOK_STATUSES).optional(),
      type: z
        .string()
        .trim()
        .regex(/^[a-z0-9_. -]{1,80}$/i, "Unknown event type")
        .optional(),
      // An order number, Razorpay id (order_/pay_/rfnd_/disp_…), AWB or event id.
      q: z.string().trim().max(120).optional(),
      page: z.coerce.number().int().min(1).max(500).default(1),
    })
    .strict(),
  paymentSettingsUpdate: z
    .object({
      autoRefundOnCancel: z.boolean().optional(),
      codEnabled: z.boolean().optional(),
    })
    .strict()
    .refine((v) => Object.keys(v).length > 0, { message: "Set at least one toggle" }),
};

module.exports = { schemas };
