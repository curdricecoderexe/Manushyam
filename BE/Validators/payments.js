const { z } = require("zod");
const { WEBHOOK_STATUSES } = require("../Models/Order");

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Not found");

const schemas = {
  idParam: z.object({ id: objectId }).strict(),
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
};

module.exports = { schemas };
