const mongoose = require("mongoose");
const { SEVERITIES } = require("./Security");

// Security incidents (blue-team cases). Detections (Services/detections.js) correlate raw security
// events into one incident per rule + entity (an IP, an account…); repeat activity updates the open
// incident instead of creating another. Analysts triage, investigate, run response actions and close it.
const INCIDENT_STATUSES = ["open", "investigating", "contained", "resolved", "false_positive"];
const ACTIVE_STATUSES = ["open", "investigating", "contained"];
const TIMELINE_KINDS = ["created", "activity", "status", "assign", "severity", "note", "action"];

const timelineSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    kind: { type: String, enum: TIMELINE_KINDS, required: true },
    text: { type: String, maxlength: 1000 },
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    byEmail: String,
  },
  { _id: false }
);

const incidentSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    title: { type: String, required: true, maxlength: 200 },
    summary: { type: String, maxlength: 500 },
    // Detection rule id (see DETECTIONS) or "manual".
    detection: { type: String, required: true },
    severity: { type: String, enum: SEVERITIES, required: true },
    status: { type: String, enum: INCIDENT_STATUSES, default: "open" },
    // Rule + entity, e.g. "credential-stuffing:ip:203.0.113.10". While the incident is active it is
    // also stored in `openKey` (unique), so concurrent detection runs can't open a second case.
    dedupeKey: { type: String, required: true },
    openKey: { type: String },
    tactics: { type: [String], default: [] },
    techniques: { type: [String], default: [] },
    entities: {
      _id: false,
      ips: { type: [String], default: [] },
      users: { type: [mongoose.Schema.Types.ObjectId], default: [] },
      emails: { type: [String], default: [] },
      paths: { type: [String], default: [] },
    },
    eventCount: { type: Number, default: 0 },
    // A sample of the correlated events (most recent last), capped.
    events: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    firstSeen: Date,
    lastSeen: Date,
    assignee: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    acknowledgedAt: Date,
    containedAt: Date,
    resolvedAt: Date,
    resolution: { type: String, maxlength: 1000 },
    timeline: { type: [timelineSchema], default: [] },
  },
  { timestamps: true }
);
incidentSchema.index({ openKey: 1 }, { unique: true, sparse: true });
incidentSchema.index({ status: 1, severity: 1, lastSeen: -1 });
incidentSchema.index({ dedupeKey: 1, createdAt: -1 });
incidentSchema.index({ "entities.ips": 1 });
incidentSchema.index({ "entities.users": 1 });
incidentSchema.index({ createdAt: -1 });

incidentSchema.methods.toAdmin = function toAdmin({ full = false } = {}) {
  const o = this.toObject({ versionKey: false });
  const base = {
    id: String(o._id),
    number: o.number,
    title: o.title,
    summary: o.summary ?? null,
    detection: o.detection,
    severity: o.severity,
    status: o.status,
    tactics: o.tactics,
    techniques: o.techniques,
    entities: { ips: o.entities?.ips ?? [], users: (o.entities?.users ?? []).map(String), emails: o.entities?.emails ?? [], paths: o.entities?.paths ?? [] },
    eventCount: o.eventCount,
    firstSeen: o.firstSeen ?? null,
    lastSeen: o.lastSeen ?? null,
    assignee: o.assignee ? String(o.assignee) : null,
    acknowledgedAt: o.acknowledgedAt ?? null,
    containedAt: o.containedAt ?? null,
    resolvedAt: o.resolvedAt ?? null,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
  if (!full) return base;
  return { ...base, resolution: o.resolution ?? null, timeline: (o.timeline ?? []).map((t) => ({ ...t, by: t.by ? String(t.by) : null })) };
};

// Per-rule overrides set by admins: { rules: { "brute-force": { enabled: false, threshold: 20 } } }.
const detectionConfigSchema = new mongoose.Schema({ _id: { type: String, default: "detections" }, rules: { type: mongoose.Schema.Types.Mixed, default: {} } }, { timestamps: true, minimize: false });

// One entry per detection run (pipeline health on the dashboard); kept for 7 days.
const detectionRunSchema = new mongoose.Schema(
  {
    at: { type: Date, required: true },
    durationMs: Number,
    hits: Number,
    created: Number,
    updated: Number,
    rules: mongoose.Schema.Types.Mixed,
  },
  { timestamps: false }
);
detectionRunSchema.index({ at: 1 }, { expireAfterSeconds: 7 * 86400 });

const Incident = mongoose.models.Incident || mongoose.model("Incident", incidentSchema);
const DetectionConfig = mongoose.models.DetectionConfig || mongoose.model("DetectionConfig", detectionConfigSchema);
const DetectionRun = mongoose.models.DetectionRun || mongoose.model("DetectionRun", detectionRunSchema);

module.exports = { Incident, DetectionConfig, DetectionRun, INCIDENT_STATUSES, ACTIVE_STATUSES, TIMELINE_KINDS };
