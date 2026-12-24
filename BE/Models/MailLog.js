const mongoose = require("mongoose");

// One row per outgoing email, so admins can see what reached a customer and when.
// Orders carry orderNumber (not just id) so we can filter by the number the admin sees.
const mailLogSchema = new mongoose.Schema(
  {
    to: { type: String, required: true, lowercase: true, trim: true },
    subject: { type: String, required: true },
    purpose: { type: String, required: true, index: true },
    orderNumber: { type: String, index: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", index: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", index: true },
    status: { type: String, enum: ["queued", "sent", "captured", "failed"], default: "queued", required: true },
    messageId: String,
    error: String,
    sentAt: Date,
    failedAt: Date,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Keep a year, then TTL removes the oldest rows.
mailLogSchema.index({ createdAt: -1 });
mailLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 365 });

const MailLog = mongoose.model("MailLog", mailLogSchema);

module.exports = { MailLog };
