const crypto = require("crypto");
const webhooks = require("../Services/webhooks");
const { minimiseRazorpay, minimiseShiprocket } = webhooks;
const { verifyWebhookSignature } = require("../Services/razorpay");
const { getEnv } = require("../Config/runtime");
const { logger } = require("../Utils/logger");

function safeEqualText(a, b) {
  const ha = crypto.createHash("sha256").update(String(a ?? "")).digest();
  const hb = crypto.createHash("sha256").update(String(b ?? "")).digest();
  return crypto.timingSafeEqual(ha, hb) && Boolean(a);
}

async function razorpay(req, res) {
  if (!verifyWebhookSignature(req.body, req.get("x-razorpay-signature"))) {
    logger.warn({ ip: req.ip }, "Razorpay webhook with a bad signature");
    return res.status(400).json({ error: { code: "BAD_SIGNATURE", message: "Invalid signature", requestId: req.id } });
  }
  let event;
  try {
    event = JSON.parse(req.body.toString("utf8"));
  } catch {
    return res.status(400).json({ error: { code: "INVALID_JSON", message: "Invalid body", requestId: req.id } });
  }
  if (!event || typeof event !== "object" || typeof event.event !== "string") {
    return res.status(400).json({ error: { code: "INVALID_JSON", message: "Invalid body", requestId: req.id } });
  }
  // De-duplicated on the signed body, not the x-razorpay-event-id header: the signature covers only the body, so a
  // captured webhook replayed with a fresh header must still be recognised. Redeliveries of one event carry the
  // same body, so they collapse to the same id as before.
  const eventId = crypto.createHash("sha256").update(req.body).digest("hex");
  const { event: minimal, refs, occurredAt } = minimiseRazorpay(event);
  // A webhook secret shared with another Razorpay account (or a sub-merchant) must not move our orders.
  const accountId = getEnv().RAZORPAY_ACCOUNT_ID;
  const ignore = accountId && event.account_id && event.account_id !== accountId ? `Sent for another account (${String(event.account_id).slice(0, 40)})` : undefined;
  if (ignore) logger.warn({ accountId: event.account_id }, "Razorpay webhook for another account — ignored");

  const result = await webhooks.receive({ provider: "razorpay", eventId: eventId.slice(0, 120), type: event.event.slice(0, 80), payload: minimal, refs, occurredAt, ignore });
  res.json({ ok: true, result });
}

// Shiprocket tracking updates. Shiprocket expects a 200 for everything it sends, so unknown AWBs
// and irrelevant statuses are acknowledged rather than rejected.
async function shiprocket(req, res) {
  const token = getEnv().SHIPROCKET_WEBHOOK_TOKEN;
  if (!token || !safeEqualText(req.get("x-api-key"), token)) {
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Invalid token", requestId: req.id } });
  }
  let body;
  try {
    body = JSON.parse(req.body.toString("utf8") || "{}");
  } catch {
    return res.status(400).json({ error: { code: "INVALID_JSON", message: "Invalid body", requestId: req.id } });
  }
  if (!body?.awb) return res.json({ ok: true, result: "ignored" });

  const eventId = `${body.awb}:${body.current_status_id ?? body.current_status}:${body.current_timestamp ?? ""}`.slice(0, 200);
  const { payload, refs } = minimiseShiprocket(body);
  const result = await webhooks.receive({ provider: "shiprocket", eventId, type: String(body.current_status ?? "").slice(0, 80) || "status", payload, refs });
  res.json({ ok: true, result });
}

module.exports = { razorpay, shiprocket, safeEqualText };
