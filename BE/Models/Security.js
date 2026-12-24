const mongoose = require("mongoose");

// --- Security events --------------------------------------------------------------------------
// One entry per security-relevant request: sign-ins, failures, lockouts, rate limits, denied admin
// access, attack-shaped input, scanner probes and blocked requests. Kept for SECURITY_RETENTION_DAYS.
const SEVERITIES = ["info", "low", "medium", "high", "critical"];

const EVENT_TYPES = [
  "auth.login",
  "auth.login_failed",
  "auth.admin_key_invalid",
  "auth.locked",
  "auth.otp_failed",
  "auth.otp_locked",
  "auth.password_reset",
  "auth.token_reuse",
  "auth.forced_logout",
  "access.denied",
  "rate.limited",
  "threat.sqli",
  "threat.nosqli",
  "threat.xss",
  "threat.traversal",
  "threat.cmdi",
  "threat.probe",
  "threat.scanner",
  "ip.blocked_request",
  "ip.auto_blocked",
];

const securityEventSchema = new mongoose.Schema(
  {
    type: { type: String, enum: EVENT_TYPES, required: true },
    severity: { type: String, enum: SEVERITIES, required: true },
    ip: { type: String, maxlength: 64 },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    email: { type: String, maxlength: 254 },
    method: String,
    path: { type: String, maxlength: 200 },
    status: Number,
    userAgent: { type: String, maxlength: 300 },
    country: { type: String, maxlength: 2 },
    requestId: String,
    // Why it was flagged, e.g. { rule: "sqli-union", field: "query.q", sample: "1 UNION SELECT…" }.
    details: mongoose.Schema.Types.Mixed,
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
securityEventSchema.index({ createdAt: -1 });
securityEventSchema.index({ ip: 1, createdAt: -1 });
securityEventSchema.index({ user: 1, createdAt: -1 });
securityEventSchema.index({ type: 1, createdAt: -1 });
securityEventSchema.index({ severity: 1, createdAt: -1 });
securityEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

securityEventSchema.methods.toAdmin = function toAdmin() {
  const { _id, __v, expiresAt, user, ...rest } = this.toObject();
  return { id: String(_id), user: user ? String(user) : null, ...rest };
};

// --- IP rules ---------------------------------------------------------------------------------
// "block" rules refuse every request from the address or range; "allow" rules are never auto-blocked.
// A rule with expiresAt is lifted automatically (TTL index).
const ipRuleSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ["block", "allow"], required: true },
    // A single address (v4 or v6) or a CIDR range, normalised.
    target: { type: String, required: true, maxlength: 64 },
    reason: { type: String, maxlength: 300 },
    source: { type: String, enum: ["manual", "auto"], default: "manual" },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    createdByEmail: String,
    hits: { type: Number, default: 0 },
    lastHitAt: Date,
    expiresAt: Date,
  },
  { timestamps: true }
);
ipRuleSchema.index({ kind: 1, target: 1 }, { unique: true });
ipRuleSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

ipRuleSchema.methods.toAdmin = function toAdmin() {
  const { _id, __v, createdBy, ...rest } = this.toObject();
  return { id: String(_id), createdBy: createdBy ? String(createdBy) : null, ...rest };
};

// --- Settings ---------------------------------------------------------------------------------
const securitySettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "security" },
    // Block an IP automatically once its threat score reaches `threshold` within `windowMinutes`.
    autoBlock: { type: Boolean, default: true },
    // 50 = five attack-shaped requests (high, 10 points each) in the window; low enough to stop scanners, high
    // enough that one curious visitor or a false positive on a shared mobile IP doesn't block everyone behind it.
    threshold: { type: Number, default: 50, min: 5, max: 1000 },
    windowMinutes: { type: Number, default: 10, min: 1, max: 1440 },
    // 0 = permanent.
    blockHours: { type: Number, default: 24, min: 0, max: 8760 },
    // Refuse requests whose User-Agent is a known attack tool (sqlmap, nikto, …).
    blockScanners: { type: Boolean, default: true },
    // Push high/critical events to admins as notifications.
    alertAdmins: { type: Boolean, default: true },
    // Email a 6-digit code to customers on every password sign-in. Staff and admins are always asked.
    // Seeded once at boot from env CUSTOMER_LOGIN_OTP; admins change it from Admin → Security.
    customerLoginOtp: { type: Boolean, default: true },
  },
  { timestamps: true }
);

securitySettingsSchema.methods.toAdmin = function toAdmin() {
  const { _id, __v, createdAt, ...rest } = this.toObject();
  return rest;
};

const SecurityEvent = mongoose.models.SecurityEvent || mongoose.model("SecurityEvent", securityEventSchema);
const IpRule = mongoose.models.IpRule || mongoose.model("IpRule", ipRuleSchema);
const SecuritySettings = mongoose.models.SecuritySettings || mongoose.model("SecuritySettings", securitySettingsSchema);

module.exports = { SecurityEvent, IpRule, SecuritySettings, SEVERITIES, EVENT_TYPES };
