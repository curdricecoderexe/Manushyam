const express = require("express");
const ctrl = require("../Controller/paymentsController");
const accounts = require("../Controller/providerAccountsController");
const { validate } = require("../Middleware/validate");
const { requireAuth, requireRole } = require("../Middleware/auth");
const { limiters } = require("../Middleware/rateLimit");
const { schemas } = require("../Validators/payments");
const { schemas: orderSchemas } = require("../Validators/orders");

// Mounted at /api/admin. Payment settings, the webhook log and replays are admin-only; checking an
// order with Razorpay (which only ever applies what Razorpay reports) is open to staff too.
function adminPaymentRoutes() {
  const router = express.Router();
  const write = limiters.write();
  const byId = validate({ params: schemas.idParam });
  const staff = [requireAuth, requireRole("staff", "admin")];
  const admin = [requireAuth, requireRole("admin")];

  router.get("/payments/status", ...admin, ctrl.status);
  router.patch("/payments/settings", ...admin, write, validate({ body: schemas.paymentSettingsUpdate }), ctrl.updateSettings);
  router.get("/payments/webhooks", ...admin, validate({ query: schemas.webhookListQuery }), ctrl.listWebhooks);
  router.get("/payments/webhooks/:id", ...admin, byId, ctrl.getWebhook);
  router.post("/payments/webhooks/:id/replay", ...admin, write, byId, ctrl.replayWebhook);

  // Provider accounts: Razorpay transaction history and the Shiprocket wallet are admin-only; the shipments list is open to staff.
  router.get("/razorpay/transactions", ...admin, validate({ query: schemas.transactionsQuery }), accounts.razorpayTransactions);
  router.get("/shiprocket/wallet", ...admin, accounts.shiprocketWallet);
  router.get("/shiprocket/shipments", ...staff, validate({ query: schemas.shipmentsQuery }), accounts.shiprocketShipments);

  router.get("/orders/:id/payments", ...admin, byId, ctrl.orderPayments);
  router.post("/orders/:id/reconcile", ...staff, write, byId, ctrl.reconcile);
  router.post("/orders/:id/payment/claim", ...staff, write, byId, validate({ body: orderSchemas.adminClaimPayment }), ctrl.claim);
  return router;
}

module.exports = { adminPaymentRoutes };
