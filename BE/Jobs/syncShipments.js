const { Order } = require("../Models/Order");
const { shiprocketConfigured, trackAwb } = require("../Services/shiprocket");
const { indiaPostApiConfigured, latestEvents } = require("../Services/indiaPost");
const { applyTracking, applyIndiaPostEvent } = require("../Services/orders");
const { logger } = require("../Utils/logger");

const STALE_MS = 50 * 60 * 1000;

// Hourly: fallback for missed Shiprocket webhooks, and the only tracking source for India Post.
async function syncShipments(now = new Date()) {
  const shiprocket = await syncShiprocket(now);
  const indiaPost = await syncIndiaPost(now);
  return { checked: shiprocket.checked + indiaPost.checked, updated: shiprocket.updated + indiaPost.updated };
}

// India Post publishes one file with the latest event of every article, so one download covers all orders.
async function syncIndiaPost(now) {
  if (!indiaPostApiConfigured()) return { checked: 0, updated: 0 };
  const open = await Order.find({ status: { $in: ["packed", "shipped", "out_for_delivery"] }, "shipment.partner": "india_post", "shipment.cancelledAt": { $exists: false } }).limit(1000);
  if (!open.length) return { checked: 0, updated: 0 };
  let updated = 0;
  try {
    const events = await latestEvents(now);
    for (const order of open) {
      const event = events.get(order.shipment.awb);
      if (!event) continue;
      try {
        const after = await applyIndiaPostEvent(order, event);
        if (after.status !== order.status) updated += 1;
      } catch (err) {
        logger.warn({ err: err.message, orderNumber: order.orderNumber }, "India Post sync failed for an order");
      }
    }
  } catch (err) {
    logger.warn({ err: err.message }, "India Post sync failed");
  }
  return { checked: open.length, updated };
}

async function syncShiprocket(now) {
  if (!shiprocketConfigured()) return { checked: 0, updated: 0 };
  const open = await Order.find({
    status: { $in: ["packed", "shipped", "out_for_delivery"] },
    "shipment.awb": { $exists: true, $ne: null },
    "shipment.partner": { $nin: ["india_post", "local"] },
    "shipment.cancelledAt": { $exists: false },
    $or: [{ "shipment.lastSyncedAt": { $exists: false } }, { "shipment.lastSyncedAt": { $lte: new Date(now.getTime() - STALE_MS) } }],
  }).limit(100);
  let updated = 0;
  for (const order of open) {
    try {
      const track = await trackAwb(order.shipment.awb);
      const after = await applyTracking(order, { status: track.currentStatus, events: track.events, trackingUrl: track.trackingUrl });
      if (after.status !== order.status) updated += 1;
    } catch (err) {
      logger.warn({ err: err.message, orderNumber: order.orderNumber }, "Shipment sync failed");
    }
  }
  return { checked: open.length, updated };
}

module.exports = { syncShipments };
