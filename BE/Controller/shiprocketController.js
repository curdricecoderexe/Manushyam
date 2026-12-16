const { Order } = require("../Models/Order");
const sr = require("../Services/shiprocket");
const { applyTracking } = require("../Services/orders");
const { packagingFor } = require("../Services/packaging");
const { audit } = require("../Services/audit");
const { isActive: onIndiaPost } = require("../Services/indiaPost");
const { getEnv } = require("../Config/runtime");
const { AppError } = require("../Utils/AppError");

// Every Shiprocket action available from the admin order panel. Each one is recorded in
// order.shipment.log (success or the provider's error), so the team can see what was done and why it failed.

const BEFORE_PICKUP = ["paid", "cod_confirmed", "processing", "packed"];
const IN_TRANSIT = ["shipped", "out_for_delivery"];

// Fields cleared when a cancelled Shiprocket order is pushed again (the log and tracking history stay).
const BOOKING_FIELDS = ["partner", "service", "manifestedAt", "shiprocketOrderId", "shipmentId", "awb", "courier", "courierId", "trackingUrl", "labelUrl", "manifestUrl", "invoiceUrl", "bookedAt", "pushedAt", "pickupScheduledAt", "pickupDate", "error", "warning", "cancelledAt", "alert", "lastStatus", "ndr"];
const AWB_FIELDS = ["awb", "courier", "courierId", "trackingUrl", "labelUrl", "manifestUrl", "pickupScheduledAt", "pickupDate"];

function requireShiprocket() {
  if (!sr.shiprocketConfigured()) throw new AppError(503, "SHIPPING_UNAVAILABLE", "Shiprocket isn’t configured. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD to the API settings.");
}

async function loadOrder(id) {
  const order = await Order.findById(id);
  if (!order) throw AppError.notFound("Order not found");
  return order;
}

// Forward-shipment actions: never act at Shiprocket on a parcel that India Post carries. (Returns may still use Shiprocket.)
async function loadForward(id) {
  const order = await loadOrder(id);
  if (onIndiaPost(order.shipment)) throw new AppError(409, "OTHER_COURIER", "This order ships with India Post. Cancel that booking first to use Shiprocket.");
  return order;
}

const conflict = (code, message) => new AppError(409, code, message);
const prefixed = (obj, prefix = "shipment.") => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [`${prefix}${k}`, v]));

// Runs one Shiprocket action: on success applies { set, unset } and logs it; on failure logs the error and rethrows.
async function act(req, order, action, run) {
  const entry = { at: new Date(), action, by: req.user.id };
  let out;
  try {
    out = (await run()) ?? {};
  } catch (err) {
    await Order.updateOne({ _id: order._id }, { $push: { "shipment.log": { ...entry, ok: false, note: String(err.message).slice(0, 300) } } });
    throw err;
  }
  const update = { $push: { "shipment.log": { ...entry, ok: true, note: out.note ? String(out.note).slice(0, 300) : undefined } } };
  if (out.set && Object.keys(out.set).length) update.$set = out.set;
  if (out.unset?.length) update.$unset = Object.fromEntries(out.unset.map((k) => [k, 1]));
  await Order.updateOne({ _id: order._id }, update);
  audit(req, { action: `shipment.${action}`, resource: "order", resourceId: order._id, after: out.audit ?? { note: out.note }, summary: `${order.orderNumber}: ${out.note ?? action}` });
  return out;
}

async function respond(res, order, extra = {}) {
  const updated = await Order.findById(order._id);
  res.json({ order: updated.toAdmin(), ...extra });
}

// --- Forward shipment ---------------------------------------------------------------------------

// Send the order to Shiprocket now (before packing), without booking a courier.
async function push(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  if (!BEFORE_PICKUP.includes(order.status)) throw conflict("INVALID_TRANSITION", "Only confirmed orders that haven’t shipped can be pushed to Shiprocket.");
  const s = order.shipment ?? {};
  if (s.shipmentId && !s.cancelledAt) throw conflict("ALREADY_PUSHED", "This order is already in Shiprocket.");
  const packaging = await packagingFor(order.items, { boxId: req.body.boxId });
  await act(req, order, "push", async () => {
    const created = await sr.createOrder(order, packaging);
    return {
      set: prefixed({ ...created, pushedAt: new Date(), error: null }),
      unset: s.cancelledAt ? BOOKING_FIELDS.filter((k) => !(k in created) && !["pushedAt", "error"].includes(k)).map((k) => `shipment.${k}`) : [],
      note: `Shiprocket order ${created.shiprocketOrderId} · shipment ${created.shipmentId} · ${packaging.box.name}`,
      audit: { shiprocketOrderId: created.shiprocketOrderId, box: packaging.box.name },
    };
  });
  return respond(res, order);
}

// Re-send address, items, box and weight (e.g. after the customer corrected their address).
async function update(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  if (!s.shipmentId || s.cancelledAt) throw conflict("NOT_PUSHED", "Push the order to Shiprocket first.");
  if (s.awb) throw conflict("AWB_ASSIGNED", "A courier is already assigned. Release the AWB before changing the shipment.");
  const packaging = await packagingFor(order.items, { boxId: req.body.boxId });
  await act(req, order, "update", async () => {
    await sr.updateOrder(order, packaging);
    return { set: prefixed({ box: packaging.box, weightGrams: packaging.weightGrams, volumetricWeightGrams: packaging.volumetricWeightGrams }), note: `Details re-sent · ${packaging.box.name} · ${packaging.weightGrams} g` };
  });
  return respond(res, order);
}

// Couriers that serve this order's PIN code, with rates (for choosing who to assign).
async function couriers(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  const packaging = s.weightGrams ? { weightGrams: Math.max(s.weightGrams, s.volumetricWeightGrams ?? 0), box: s.box } : await packagingFor(order.items);
  const list = await sr.courierRates({ pincode: order.address.pincode, weightGrams: packaging.weightGrams, cod: order.paymentMethod === "cod", declaredValuePaise: order.amounts.total, box: packaging.box });
  res.set("Cache-Control", "no-store");
  res.json({ couriers: list, weightGrams: packaging.weightGrams, cod: order.paymentMethod === "cod", pincode: order.address.pincode });
}

async function assignAwb(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  if (!s.shipmentId || s.cancelledAt) throw conflict("NOT_PUSHED", "Push the order to Shiprocket first.");
  if (s.awb) throw conflict("AWB_ASSIGNED", "A courier is already assigned.");
  if (!BEFORE_PICKUP.includes(order.status)) throw conflict("INVALID_TRANSITION", "This order can’t be assigned a courier now.");
  await act(req, order, "awb", async () => {
    const awb = await sr.assignAwb(s.shipmentId, { courierId: req.body.courierId ?? getEnv().SHIPROCKET_COURIER_ID });
    return { set: prefixed({ ...awb, bookedAt: s.bookedAt ?? new Date(), error: null }), note: `${awb.courier ?? "Courier"} · AWB ${awb.awb}`, audit: awb };
  });
  return respond(res, order);
}

// Release the AWB so a different courier can be assigned (only before the courier collects it).
async function cancelAwb(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  if (!s.awb) throw conflict("NO_AWB", "No courier is assigned.");
  if (!BEFORE_PICKUP.includes(order.status)) throw conflict("ALREADY_SHIPPED", "The courier already has this parcel.");
  await act(req, order, "awb_cancel", async () => {
    await sr.cancelAwb(s.awb);
    return { unset: AWB_FIELDS.map((k) => `shipment.${k}`), note: `Released AWB ${s.awb} (${s.courier ?? "courier"})` };
  });
  return respond(res, order);
}

async function pickup(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  if (!s.awb || s.cancelledAt) throw conflict("NO_AWB", "Assign a courier before scheduling the pickup.");
  if (!BEFORE_PICKUP.includes(order.status)) throw conflict("ALREADY_SHIPPED", "The courier already has this parcel.");
  await act(req, order, "pickup", async () => {
    const out = await sr.schedulePickup(s.shipmentId, req.body.date);
    return { set: prefixed({ ...out, warning: null }), note: `Pickup ${out.pickupDate ?? "requested"}` };
  });
  return respond(res, order);
}

async function label(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  if (!s.awb || s.cancelledAt) throw conflict("NO_AWB", "Assign a courier before printing the label.");
  const out = await act(req, order, "label", async () => {
    const url = await sr.generateLabel(s.shipmentId);
    return { set: { "shipment.labelUrl": url }, note: "Label generated", url };
  });
  return respond(res, order, { url: out.url });
}

async function invoice(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  if (!s.shiprocketOrderId || s.cancelledAt) throw conflict("NOT_PUSHED", "Push the order to Shiprocket first.");
  const out = await act(req, order, "invoice", async () => {
    const url = await sr.printInvoice(s.shiprocketOrderId);
    return { set: { "shipment.invoiceUrl": url }, note: "Shiprocket invoice generated", url };
  });
  return respond(res, order, { url: out.url });
}

// Read the courier status now instead of waiting for the webhook / hourly sync.
async function track(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  if (!order.shipment?.awb) throw conflict("NO_AWB", "There’s no AWB to track yet.");
  const tracking = await sr.trackAwb(order.shipment.awb);
  const updated = await applyTracking(order, { status: tracking.currentStatus, events: tracking.events, trackingUrl: tracking.trackingUrl });
  res.json({ order: updated.toAdmin(), tracking: { status: tracking.currentStatus, events: tracking.events.length } });
}

// Cancel the Shiprocket order (and AWB) but keep our order — e.g. to push it again with other details.
async function cancel(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  if (!s.shiprocketOrderId || s.cancelledAt) throw conflict("NOT_PUSHED", "There’s no active Shiprocket order.");
  if (!BEFORE_PICKUP.includes(order.status)) throw conflict("ALREADY_SHIPPED", "The courier already has this parcel — use NDR or RTO instead.");
  await act(req, order, "cancel", async () => {
    await sr.cancelShipment(s.shiprocketOrderId);
    return { set: { "shipment.cancelledAt": new Date(), "shipment.error": null, "shipment.warning": null }, note: `Cancelled Shiprocket order ${s.shiprocketOrderId}${s.awb ? ` (AWB ${s.awb})` : ""}` };
  });
  return respond(res, order);
}

// Answer a failed delivery attempt: re-attempt (optionally with a new phone/address) or return to origin.
async function ndr(req, res) {
  requireShiprocket();
  const order = await loadForward(req.params.id);
  const s = order.shipment ?? {};
  if (!s.awb || !IN_TRANSIT.includes(order.status)) throw conflict("NOT_IN_TRANSIT", "NDR actions are only for parcels with the courier.");
  const { action, comments, phone, address } = req.body;
  await act(req, order, "ndr", async () => {
    await sr.ndrAction(s.awb, { action, comments, phone, address });
    return {
      set: { "shipment.ndr": { action, comments, at: new Date(), by: req.user.id }, ...(action === "re-attempt" ? { "shipment.alert": null } : {}) },
      note: action === "re-attempt" ? `Re-attempt requested${comments ? `: ${comments}` : ""}` : `Return to origin requested${comments ? `: ${comments}` : ""}`,
      audit: { action, comments },
    };
  });
  return respond(res, order);
}

// --- Returns (reverse pickup) --------------------------------------------------------------------

async function warehouseAddress() {
  const name = getEnv().SHIPROCKET_PICKUP_LOCATION;
  const list = await sr.pickupLocations();
  const hit = list.find((p) => p.name === name) ?? list.find((p) => p.primary) ?? list[0];
  if (!hit?.address || !hit.pincode) throw new AppError(502, "SHIPPING_PROVIDER_ERROR", "Add a pickup address in Shiprocket (Settings → Pickup addresses) first.");
  return hit;
}

async function pickupLocations(req, res) {
  requireShiprocket();
  res.json({ locations: await sr.pickupLocations(), selected: getEnv().SHIPROCKET_PICKUP_LOCATION });
}

async function createReturn(req, res) {
  requireShiprocket();
  const order = await loadOrder(req.params.id);
  if (order.status !== "delivered") throw conflict("INVALID_TRANSITION", "Returns can only be booked for delivered orders.");
  const existing = order.shipment?.return;
  if (existing?.shipmentId && !existing.cancelledAt) throw conflict("RETURN_EXISTS", "A return pickup is already booked.");
  const items = req.body.items?.length ? req.body.items : order.items.map((i) => ({ sku: i.sku, qty: i.qty }));
  for (const it of items) {
    const src = order.items.find((i) => i.sku === it.sku);
    if (!src || it.qty > src.qty) throw AppError.badRequest("Return quantities must match the order.", [{ path: "items", message: `${it.sku}: up to ${src?.qty ?? 0}` }]);
  }
  const packaging = await packagingFor(items.map((it) => ({ ...order.items.find((i) => i.sku === it.sku).toObject(), qty: it.qty })));
  const warehouse = await warehouseAddress();
  const reason = req.body.reason;
  await act(req, order, "return", async () => {
    const created = await sr.createReturn(order, { warehouse, packaging, items, reason });
    let awb = {};
    let error = null;
    try {
      awb = await sr.assignAwb(created.shipmentId, { isReturn: true });
    } catch (err) {
      error = String(err.message).slice(0, 300);
    }
    return {
      set: { "shipment.return": { ...created, ...awb, reason, error, createdAt: new Date() } },
      note: `Return ${created.shiprocketOrderId}${awb.awb ? ` · ${awb.courier ?? "courier"} AWB ${awb.awb}` : " · courier not assigned yet"}`,
      audit: { ...created, awb: awb.awb, items, reason },
    };
  });
  return respond(res, order);
}

async function returnAwb(req, res) {
  requireShiprocket();
  const order = await loadOrder(req.params.id);
  const r = order.shipment?.return;
  if (!r?.shipmentId || r.cancelledAt) throw conflict("NO_RETURN", "There’s no return pickup to assign.");
  if (r.awb) throw conflict("AWB_ASSIGNED", "The return already has a courier.");
  await act(req, order, "return_awb", async () => {
    const awb = await sr.assignAwb(r.shipmentId, { courierId: req.body.courierId, isReturn: true });
    return { set: { ...prefixed(awb, "shipment.return."), "shipment.return.error": null }, note: `Return ${awb.courier ?? "courier"} · AWB ${awb.awb}` };
  });
  return respond(res, order);
}

async function returnTrack(req, res) {
  requireShiprocket();
  const order = await loadOrder(req.params.id);
  const r = order.shipment?.return;
  if (!r?.awb) throw conflict("NO_AWB", "The return has no AWB yet.");
  const t = await sr.trackAwb(r.awb);
  await Order.updateOne({ _id: order._id }, { $set: { "shipment.return.lastStatus": t.currentStatus ? String(t.currentStatus).slice(0, 60) : r.lastStatus, ...(t.trackingUrl ? { "shipment.return.trackingUrl": t.trackingUrl } : {}) } });
  return respond(res, order);
}

async function returnCancel(req, res) {
  requireShiprocket();
  const order = await loadOrder(req.params.id);
  const r = order.shipment?.return;
  if (!r?.shiprocketOrderId || r.cancelledAt) throw conflict("NO_RETURN", "There’s no active return pickup.");
  await act(req, order, "return_cancel", async () => {
    await sr.cancelShipment(r.shiprocketOrderId);
    return { set: { "shipment.return.cancelledAt": new Date() }, note: `Cancelled return ${r.shiprocketOrderId}` };
  });
  return respond(res, order);
}

module.exports = { push, update, couriers, assignAwb, cancelAwb, pickup, label, invoice, track, cancel, ndr, pickupLocations, createReturn, returnAwb, returnTrack, returnCancel };
