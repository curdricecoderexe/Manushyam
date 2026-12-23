const mongoose = require("mongoose");

// Singleton (_id: "payments") for payment-side toggles an admin can flip at runtime.
// autoRefundOnCancel is tri-state: null = inherit RAZORPAY_AUTO_REFUND_ON_CANCEL from env,
// true/false override it.
const paymentSettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "payments" },
    autoRefundOnCancel: { type: Boolean, default: null },
  },
  { timestamps: true, minimize: false }
);

const PaymentSettings =
  mongoose.models.PaymentSettings || mongoose.model("PaymentSettings", paymentSettingsSchema);

async function getPaymentSettings() {
  const doc = await PaymentSettings.findById("payments").lean();
  return { autoRefundOnCancel: doc?.autoRefundOnCancel ?? null };
}

module.exports = { PaymentSettings, getPaymentSettings };
