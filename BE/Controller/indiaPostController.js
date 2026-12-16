const { Order } = require("../Models/Order");
const ip = require("../Services/indiaPost");
const orders = require("../Services/orders");
const { buildIndiaPostLabel } = require("../Services/indiaPostLabel");
const { packagingFor } = require("../Services/packaging");
const { audit } = require("../Services/audit");
const { AppError } = require("../Utils/AppError");

// India Post actions from the admin order panel (booking while packing goes through POST /orders/:id/status).

const BEFORE_HANDOVER = ["paid", "cod_confirmed", "processing", "packed"];
// Cleared on cancel so a later booking (with any courier) starts clean; the number stays in the log.
const BOOKING_FIELDS = ["partner", "service", "awb", "courier", "trackingUrl", "bookedAt", "manifestedAt", "error", "warning", "alert", "lastStatus"];
const conflict = (code, message) => new AppError(409, code, message);

async function loadOrder(id) {
  const order = await Order.findById(id);
  if (!order) throw AppError.notFound("Order not found");
  return order;
}

function requireArticle(order) {
  if (!ip.isActive(order.shipment)) throw conflict("NOT_BOOKED", "Book this order with India Post first.");
}

// Book, or send the booking again if India Post couldn't be reached the first time.
async function book(req, res) {
  const order = await loadOrder(req.params.id);
  if (!BEFORE_HANDOVER.includes(order.status)) throw conflict("INVALID_TRANSITION", "Only confirmed orders that haven’t shipped can be booked with India Post.");
  await ip.assertBookable(order, req.body.articleNumber);
  const updated = await orders.bookIndiaPost(order, { ...req.body, by: req.user.id });
  audit(req, { action: "shipment.indiapost_book", resource: "order", resourceId: order._id, after: { articleNumber: updated.shipment?.awb, error: updated.shipment?.error }, summary: `${order.orderNumber}: India Post ${updated.shipment?.awb ?? "not booked"}` });
  res.json({ order: updated.toAdmin() });
}

// India Post has no cancel call: the parcel simply isn't handed over.
async function cancel(req, res) {
  const order = await loadOrder(req.params.id);
  requireArticle(order);
  if (!BEFORE_HANDOVER.includes(order.status)) throw conflict("ALREADY_SHIPPED", "India Post already has this parcel.");
  const note = `Cancelled ${order.shipment.awb}${order.shipment.manifestedAt ? " — the booking was already sent; tell the booking office" : ""}`;
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: order.status, "shipment.awb": order.shipment.awb },
    { $unset: Object.fromEntries(BOOKING_FIELDS.map((k) => [`shipment.${k}`, 1])), $push: { "shipment.log": { at: new Date(), action: "indiapost_cancel", ok: true, note, by: req.user.id } } },
    { new: true }
  );
  if (!updated) throw conflict("ORDER_CHANGED", "This order was just updated. Please refresh and try again.");
  audit(req, { action: "shipment.indiapost_cancel", resource: "order", resourceId: order._id, after: { articleNumber: order.shipment.awb }, summary: `${order.orderNumber}: ${note}` });
  res.json({ order: updated.toAdmin() });
}

async function label(req, res) {
  const order = await loadOrder(req.params.id);
  requireArticle(order);
  const pdf = await buildIndiaPostLabel(order);
  res.set("Content-Type", "application/pdf");
  res.set("Content-Disposition", `attachment; filename="india-post-${order.shipment.awb}.pdf"`);
  res.set("Cache-Control", "no-store");
  res.send(pdf);
}

async function track(req, res) {
  const order = await loadOrder(req.params.id);
  requireArticle(order);
  if (!ip.indiaPostApiConfigured()) throw new AppError(503, "SHIPPING_UNAVAILABLE", "Automatic India Post tracking needs INDIAPOST_CUSTOMER_ID. Update the order’s status by hand.");
  const event = (await ip.latestEvents()).get(order.shipment.awb);
  const updated = event ? await orders.applyIndiaPostEvent(order, event) : order;
  res.json({ order: updated.toAdmin(), found: Boolean(event) });
}

async function rate(req, res) {
  if (!ip.indiaPostApiConfigured()) throw new AppError(503, "SHIPPING_UNAVAILABLE", "India Post rates need INDIAPOST_CUSTOMER_ID and a whitelisted server IP.");
  const order = await loadOrder(req.params.id);
  const s = order.shipment ?? {};
  const packaging = s.box?.lengthCm && s.weightGrams ? s : await packagingFor(order.items, { boxId: req.validatedQuery.boxId });
  const quote = await ip.tariff({ pincode: order.address.pincode, weightGrams: packaging.weightGrams, box: packaging.box });
  res.set("Cache-Control", "no-store");
  res.json(quote);
}

module.exports = { book, cancel, label, track, rate };
