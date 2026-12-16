// Labels and tones for the admin payments screens (mirrors BE Models/Order.js WEBHOOK_STATUSES / DISPUTE_STATUSES).
export const WEBHOOK_STATUS_LABELS = { processing: "Processing", processed: "Applied", failed: "Failed", ignored: "Ignored" };
export const WEBHOOK_STATUS_TONES = { processing: "blue", processed: "green", failed: "red", ignored: "grey" };

export const DISPUTE_LABELS = { open: "Dispute open", under_review: "Under review", action_required: "Action required", won: "Dispute won", lost: "Dispute lost", closed: "Dispute closed" };
export const DISPUTE_TONES = { open: "red", under_review: "amber", action_required: "red", won: "green", lost: "red", closed: "grey" };

export const PAYMENT_STATUS_TONES = { created: "grey", authorized: "amber", captured: "green", refunded: "purple", failed: "red" };

export const PROVIDER_LABELS = { razorpay: "Razorpay", shiprocket: "Shiprocket" };

// "3 min ago" style, for "last webhook received".
export function timeAgo(at, now = Date.now()) {
  if (!at) return "never";
  const s = Math.max(0, Math.round((now - new Date(at).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}
