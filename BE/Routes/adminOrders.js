const express = require("express");
const ctrl = require("../Controller/adminOrderController");
const shipping = require("../Controller/shippingController");
const sr = require("../Controller/shiprocketController");
const indiaPost = require("../Controller/indiaPostController");
const { dashboard } = require("../Controller/dashboardController");
const { validate } = require("../Middleware/validate");
const { requireAuth, requireRole } = require("../Middleware/auth");
const { limiters } = require("../Middleware/rateLimit");
const { schemas } = require("../Validators/orders");

function adminOrderRoutes() {
  const router = express.Router();
  const write = limiters.write();
  const byId = validate({ params: schemas.idParam });
  const staff = [requireAuth, requireRole("staff", "admin")];
  const admin = [requireAuth, requireRole("admin")];

  router.get("/dashboard", ...staff, dashboard);

  // Fulfilment: staff and admins. Refunds and delivery rules: admins only.
  router.get("/orders", ...staff, validate({ query: schemas.adminListQuery }), ctrl.listOrders);
  router.get("/orders/:id", ...staff, byId, ctrl.getOrder);
  router.get("/orders/:id/invoice", ...staff, byId, ctrl.invoice);
  router.post("/orders/:id/status", ...staff, write, byId, validate({ body: schemas.statusUpdate }), ctrl.updateStatus);
  router.post("/orders/:id/shipment", ...staff, write, byId, validate({ body: schemas.bookShipment }), ctrl.retryShipment);
  router.get("/orders/:id/packaging", ...staff, byId, shipping.orderPackaging);
  router.post("/orders/:id/manifest", ...staff, write, byId, shipping.manifest);
  // Shiprocket: push, update, couriers & rates, AWB, pickup, label, invoice, tracking, cancel, NDR, returns.
  router.get("/shiprocket/pickup-locations", ...staff, sr.pickupLocations);
  router.post("/orders/:id/shiprocket/push", ...staff, write, byId, validate({ body: schemas.srPush }), sr.push);
  router.post("/orders/:id/shiprocket/update", ...staff, write, byId, validate({ body: schemas.srPush }), sr.update);
  router.get("/orders/:id/shiprocket/couriers", ...staff, byId, sr.couriers);
  router.post("/orders/:id/shiprocket/awb", ...staff, write, byId, validate({ body: schemas.srAwb }), sr.assignAwb);
  router.post("/orders/:id/shiprocket/awb/cancel", ...staff, write, byId, sr.cancelAwb);
  router.post("/orders/:id/shiprocket/pickup", ...staff, write, byId, validate({ body: schemas.srPickup }), sr.pickup);
  router.post("/orders/:id/shiprocket/label", ...staff, write, byId, sr.label);
  router.post("/orders/:id/shiprocket/invoice", ...staff, write, byId, sr.invoice);
  router.post("/orders/:id/shiprocket/track", ...staff, write, byId, sr.track);
  router.post("/orders/:id/shiprocket/cancel", ...staff, write, byId, sr.cancel);
  router.post("/orders/:id/shiprocket/ndr", ...staff, write, byId, validate({ body: schemas.srNdr }), sr.ndr);
  router.post("/orders/:id/shiprocket/return", ...admin, write, byId, validate({ body: schemas.srReturn }), sr.createReturn);
  router.post("/orders/:id/shiprocket/return/awb", ...admin, write, byId, validate({ body: schemas.srAwb }), sr.returnAwb);
  router.post("/orders/:id/shiprocket/return/track", ...staff, write, byId, sr.returnTrack);
  router.post("/orders/:id/shiprocket/return/cancel", ...admin, write, byId, sr.returnCancel);

  // India Post: book (or re-send the booking), cancel before handover, label, tracking, postage.
  router.post("/orders/:id/indiapost/book", ...staff, write, byId, validate({ body: schemas.indiaPostBook }), indiaPost.book);
  router.post("/orders/:id/indiapost/cancel", ...staff, write, byId, indiaPost.cancel);
  router.get("/orders/:id/indiapost/label", ...staff, byId, indiaPost.label);
  router.post("/orders/:id/indiapost/track", ...staff, write, byId, indiaPost.track);
  router.get("/orders/:id/indiapost/rate", ...staff, byId, validate({ query: schemas.indiaPostRate }), indiaPost.rate);

  // Box sizes: everyone packing can see them; only admins change them.
  router.get("/boxes", ...staff, shipping.listBoxes);
  router.post("/boxes", ...admin, write, validate({ body: schemas.boxSize }), shipping.createBox);
  router.patch("/boxes/:id", ...admin, write, byId, validate({ body: schemas.boxSizeUpdate }), shipping.updateBox);
  router.delete("/boxes/:id", ...admin, write, byId, shipping.deleteBox);
  router.post("/orders/:id/refund/challenge", ...admin, write, byId, validate({ body: schemas.refundChallenge }), ctrl.refundChallenge);
  router.post("/orders/:id/refund", ...admin, write, byId, validate({ body: schemas.refund }), ctrl.refund);
  // Only cancelled, never-paid orders; confirmed with a code emailed to the admin.
  router.post("/orders/:id/delete/challenge", ...admin, write, byId, ctrl.deleteOrderChallenge);
  router.delete("/orders/:id", ...admin, write, byId, validate({ body: schemas.deleteConfirm }), ctrl.deleteOrder);

  router.get("/delivery", ...admin, ctrl.getDelivery);
  router.put("/delivery", ...admin, write, validate({ body: schemas.deliverySettings }), ctrl.updateDelivery);
  router.get("/pincode-rules", ...admin, ctrl.listPincodeRules);
  router.post("/pincode-rules", ...admin, write, validate({ body: schemas.pincodeRule }), ctrl.createPincodeRule);
  router.patch("/pincode-rules/:id", ...admin, write, byId, validate({ body: schemas.pincodeRuleUpdate }), ctrl.updatePincodeRule);
  router.delete("/pincode-rules/:id", ...admin, write, byId, ctrl.deletePincodeRule);

  return router;
}

module.exports = { adminOrderRoutes };
