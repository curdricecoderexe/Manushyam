const mongoose = require("mongoose");

// Stock ledger: one entry per change to a variant's stock, so every unit can be accounted for
// (opening stock, sales, cancellations, restocks, damage, corrections…). `delta` is signed;
// `stockAfter` is the level right after the change when it is known.
const STOCK_REASONS = ["initial", "restock", "sale", "cancellation", "return", "damage", "loss", "correction", "transfer"];
// Reasons a person can pick when adjusting stock by hand.
const MANUAL_REASONS = ["restock", "return", "damage", "loss", "correction", "transfer"];

const stockMovementSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
    sku: { type: String, required: true },
    delta: { type: Number, required: true },
    stockAfter: Number,
    reason: { type: String, enum: STOCK_REASONS, required: true },
    source: { type: String, enum: ["admin", "staff", "system", "customer"], default: "system" },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    orderNumber: String,
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    byEmail: String,
    note: { type: String, maxlength: 300 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
stockMovementSchema.index({ product: 1, createdAt: -1 });
stockMovementSchema.index({ sku: 1, createdAt: -1 });

stockMovementSchema.methods.toAdmin = function toAdmin() {
  const { _id, __v, product, order, by, ...rest } = this.toObject();
  return { id: String(_id), product: String(product), order: order ? String(order) : null, by: by ? String(by) : null, ...rest };
};

const StockMovement = mongoose.models.StockMovement || mongoose.model("StockMovement", stockMovementSchema);

module.exports = { StockMovement, STOCK_REASONS, MANUAL_REASONS };
