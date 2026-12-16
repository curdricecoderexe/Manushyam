const mongoose = require("mongoose");
const { SecurityEvent, IpRule } = require("../Models/Security");
const { Incident, DetectionRun, ACTIVE_STATUSES } = require("../Models/Incident");
const { User } = require("../Models/User");
const security = require("../Services/security");
const detections = require("../Services/detections");
const { postureReport } = require("../Services/posture");
const { revokeAllForUser } = require("../Services/tokens");
const { invalidateUser } = require("../Services/userCache");
const { emit, ADMIN_ROOM } = require("../Services/realtime");
const { audit } = require("../Services/audit");
const { toCsv } = require("../Services/csv");
const { AppError } = require("../Utils/AppError");

const PAGE = 25;
const TZ = "Asia/Kolkata";
const SEVERITIES = ["info", "low", "medium", "high", "critical"];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const avg = (list) => (list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null);

async function actorEmail(req) {
  return (await User.findById(req.user.id).select("email").lean())?.email;
}

// --- SOC overview --------------------------------------------------------------------------------

function threatLevel(openBySeverity, totals) {
  if (openBySeverity.critical) return { level: "severe", label: "Severe", reason: `${openBySeverity.critical} critical incident${openBySeverity.critical === 1 ? "" : "s"} open` };
  if (openBySeverity.high) return { level: "high", label: "High", reason: `${openBySeverity.high} high-severity incident${openBySeverity.high === 1 ? "" : "s"} open` };
  if (openBySeverity.medium || totals.threats > 50) return { level: "elevated", label: "Elevated", reason: openBySeverity.medium ? `${openBySeverity.medium} medium incident${openBySeverity.medium === 1 ? "" : "s"} open` : `${totals.threats} attacks blocked` };
  if (totals.threats || totals.failedLogins > 20) return { level: "guarded", label: "Guarded", reason: "Routine attack noise, nothing open" };
  return { level: "low", label: "Low", reason: "Quiet" };
}

async function soc(req, res) {
  const { hours } = req.validatedQuery;
  const now = new Date();
  const since = new Date(now - hours * 3600000);
  const match = { createdAt: { $gte: since } };
  const noisy = { ...match, severity: { $ne: "info" } };

  const [openIncidents, incidentsInRange, byType, heat, endpoints, countries, auth, lastRun, recentIncidents, blocks] = await Promise.all([
    Incident.aggregate([{ $match: { status: { $in: ACTIVE_STATUSES } } }, { $group: { _id: { severity: "$severity", status: "$status" }, n: { $sum: 1 } } }]),
    Incident.find({ createdAt: { $gte: since } }).select("severity status detection techniques createdAt acknowledgedAt containedAt resolvedAt").lean(),
    SecurityEvent.aggregate([{ $match: match }, { $group: { _id: "$type", n: { $sum: 1 } } }]),
    SecurityEvent.aggregate([
      { $match: noisy },
      { $project: { p: { $dateToParts: { date: "$createdAt", timezone: TZ } }, dow: { $dayOfWeek: { date: "$createdAt", timezone: TZ } } } },
      { $group: { _id: { d: "$dow", h: "$p.hour" }, n: { $sum: 1 } } },
    ]),
    SecurityEvent.aggregate([
      { $match: { ...match, type: { $regex: /^(threat\.|access\.denied|rate\.limited)/ }, path: { $exists: true, $ne: "" } } },
      { $group: { _id: "$path", n: { $sum: 1 }, ips: { $addToSet: "$ip" }, types: { $addToSet: "$type" } } },
      { $sort: { n: -1 } },
      { $limit: 8 },
    ]),
    SecurityEvent.aggregate([{ $match: { ...noisy, country: { $exists: true, $ne: null } } }, { $group: { _id: "$country", n: { $sum: 1 }, ips: { $addToSet: "$ip" } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
    SecurityEvent.aggregate([{ $match: { ...match, type: { $in: ["auth.login", "auth.login_failed", "auth.locked", "auth.otp_failed", "auth.token_reuse"] } } }, { $group: { _id: "$type", n: { $sum: 1 }, ips: { $addToSet: "$ip" } } }]),
    DetectionRun.findOne().sort({ at: -1 }).lean(),
    Incident.find({ status: { $in: ACTIVE_STATUSES } }).sort({ lastSeen: -1 }).limit(6),
    IpRule.countDocuments({ kind: "block", $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }] }),
  ]);

  const open = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  const openByStatus = Object.fromEntries(ACTIVE_STATUSES.map((s) => [s, 0]));
  for (const r of openIncidents) {
    open[r._id.severity] += r.n;
    openByStatus[r._id.status] += r.n;
  }
  const typeCount = Object.fromEntries(byType.map((t) => [t._id, t.n]));
  const sum = (pred) => byType.filter((t) => pred(t._id)).reduce((s, t) => s + t.n, 0);
  const totals = {
    events: sum(() => true),
    threats: sum((t) => t.startsWith("threat.")),
    failedLogins: (typeCount["auth.login_failed"] ?? 0) + (typeCount["auth.locked"] ?? 0),
    blockedRequests: typeCount["ip.blocked_request"] ?? 0,
    autoBlocked: typeCount["ip.auto_blocked"] ?? 0,
    activeBlocks: blocks,
  };

  // MITRE ATT&CK coverage: evidence per technique from raw events, plus incidents that cite it.
  const evidence = {};
  for (const [type, n] of Object.entries(typeCount)) for (const t of detections.EVENT_TECHNIQUES[type] ?? []) evidence[t] = (evidence[t] ?? 0) + n;
  const incidentsByTechnique = {};
  for (const i of incidentsInRange) for (const t of i.techniques ?? []) incidentsByTechnique[t] = (incidentsByTechnique[t] ?? 0) + 1;
  const detectedBy = {};
  for (const d of detections.DETECTIONS) for (const t of d.techniques) (detectedBy[t] ??= []).push(d.id);
  const attack = detections.TACTICS.map((tactic) => ({
    ...tactic,
    techniques: Object.entries(detections.TECHNIQUES)
      .filter(([, t]) => t.tactic === tactic.id)
      .map(([id, t]) => ({ id, name: t.name, events: evidence[id] ?? 0, incidents: incidentsByTechnique[id] ?? 0, detections: detectedBy[id] ?? [] })),
  }));

  // Response metrics (minutes).
  const ack = incidentsInRange.filter((i) => i.acknowledgedAt).map((i) => (i.acknowledgedAt - i.createdAt) / 60000);
  const resolved = incidentsInRange.filter((i) => i.resolvedAt);
  const ttr = resolved.map((i) => (i.resolvedAt - i.createdAt) / 60000);
  const contain = incidentsInRange.filter((i) => i.containedAt).map((i) => (i.containedAt - i.createdAt) / 60000);

  const authCount = (t) => auth.find((a) => a._id === t)?.n ?? 0;
  const logins = authCount("auth.login");
  const failed = authCount("auth.login_failed");

  res.set("Cache-Control", "no-store");
  res.json({
    hours,
    threat: threatLevel(open, totals),
    totals,
    incidents: {
      open,
      openByStatus,
      openTotal: Object.values(open).reduce((a, b) => a + b, 0),
      createdInRange: incidentsInRange.length,
      resolvedInRange: resolved.length,
      falsePositiveRate: resolved.length ? Math.round((resolved.filter((i) => i.status === "false_positive").length / resolved.length) * 100) : null,
      mttaMinutes: avg(ack),
      mttcMinutes: avg(contain),
      mttrMinutes: avg(ttr),
      recent: recentIncidents.map((i) => i.toAdmin()),
    },
    attack,
    // 7 rows (Sun..Sat) × 24 hours, India time.
    heatmap: Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => heat.find((c) => c._id.d === d + 1 && c._id.h === h)?.n ?? 0)),
    endpoints: endpoints.map((e) => ({ path: e._id, events: e.n, ips: e.ips.filter(Boolean).length, types: e.types })),
    countries: countries.map((c) => ({ country: c._id, events: c.n, ips: c.ips.filter(Boolean).length })),
    auth: {
      logins,
      failed,
      locked: authCount("auth.locked"),
      otpFailed: authCount("auth.otp_failed"),
      tokenReuse: authCount("auth.token_reuse"),
      failureRate: logins + failed ? Math.round((failed / (logins + failed)) * 100) : null,
      attackingIps: (auth.find((a) => a._id === "auth.login_failed")?.ips ?? []).filter(Boolean).length,
    },
    pipeline: lastRun ? { lastRunAt: lastRun.at, durationMs: lastRun.durationMs, hits: lastRun.hits, created: lastRun.created, stale: now - lastRun.at > 15 * 60000 } : null,
  });
}

// --- Incidents -----------------------------------------------------------------------------------

async function analysts() {
  const list = await User.find({ role: "admin", isActive: true, deletedAt: { $exists: false } }).select("email name").sort({ email: 1 }).limit(100).lean();
  return list.map((u) => ({ id: String(u._id), email: u.email, name: u.name }));
}

async function listIncidents(req, res) {
  const { status, severity, detection, q, page } = req.validatedQuery;
  const filter = {};
  if (status === "active") filter.status = { $in: ACTIVE_STATUSES };
  else if (status === "closed") filter.status = { $in: ["resolved", "false_positive"] };
  else if (status) filter.status = status;
  if (severity) filter.severity = severity;
  if (detection) filter.detection = detection;
  if (q) {
    const ip = security.parseTarget(q);
    const or = [{ number: q.toUpperCase() }, { title: new RegExp(escapeRegex(q), "i") }, { "entities.emails": q.toLowerCase() }];
    if (ip && ip.prefix === null) or.push({ "entities.ips": ip.target });
    if (mongoose.isValidObjectId(q)) or.push({ "entities.users": new mongoose.Types.ObjectId(q) });
    filter.$or = or;
  }
  const [list, total, counts] = await Promise.all([
    Incident.find(filter)
      .sort({ lastSeen: -1, _id: -1 })
      .skip((page - 1) * PAGE)
      .limit(PAGE),
    Incident.countDocuments(filter),
    Incident.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]),
  ]);
  // Within the page: active first (open → investigating → contained), then closed, newest activity first.
  const order = { open: 0, investigating: 1, contained: 2, resolved: 3, false_positive: 4 };
  list.sort((a, b) => order[a.status] - order[b.status] || (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
  res.set("Cache-Control", "no-store");
  res.json({
    incidents: list.map((i) => i.toAdmin()),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE)),
    counts: Object.fromEntries(counts.map((c) => [c._id, c.n])),
    analysts: await analysts(),
    detections: detections.DETECTIONS.map((d) => ({ id: d.id, title: d.title })),
  });
}

async function loadIncident(id) {
  const incident = await Incident.findById(id);
  if (!incident) throw AppError.notFound("Incident not found");
  return incident;
}

async function incidentView(incident) {
  const settings = await security.getSettings();
  const [events, users, related] = await Promise.all([
    SecurityEvent.find({ _id: { $in: incident.events } }).sort({ createdAt: -1 }),
    User.find({ _id: { $in: incident.entities.users } }).select("email name role isActive blockedAt lastLoginAt").lean(),
    Incident.find({ _id: { $ne: incident._id }, $or: [{ "entities.ips": { $in: incident.entities.ips } }, { "entities.users": { $in: incident.entities.users } }, { "entities.emails": { $in: incident.entities.emails } }] })
      .sort({ createdAt: -1 })
      .limit(10),
  ]);
  const ips = await Promise.all(
    incident.entities.ips.map(async (ip) => ({
      ip,
      ...security.classifyIp(ip),
      blocked: Boolean(await security.findRule("block", ip)),
      allowed: Boolean(await security.findRule("allow", ip)),
      score: security.currentScore(ip, settings.windowMinutes * 60000),
    }))
  );
  const rule = detections.DETECTION_BY_ID[incident.detection];
  return {
    ...incident.toAdmin({ full: true }),
    detectionInfo: rule ? { id: rule.id, title: rule.title, description: rule.description } : { id: incident.detection, title: "Raised by an analyst", description: null },
    techniqueInfo: incident.techniques.map((t) => ({ id: t, name: detections.TECHNIQUES[t]?.name ?? t, tactic: detections.TACTICS.find((x) => x.id === detections.TECHNIQUES[t]?.tactic)?.name ?? null })),
    ips,
    users: users.map((u) => ({ id: String(u._id), email: u.email, name: u.name, role: u.role, status: u.blockedAt ? "blocked" : u.isActive ? "active" : "inactive", lastLoginAt: u.lastLoginAt ?? null })),
    events: events.map((e) => e.toAdmin()),
    related: related.map((r) => r.toAdmin()),
  };
}

async function getIncident(req, res) {
  res.set("Cache-Control", "no-store");
  res.json({ incident: await incidentView(await loadIncident(req.params.id)), analysts: await analysts() });
}

const STATUS_TEXT = { open: "Re-opened", investigating: "Investigating", contained: "Contained", resolved: "Resolved", false_positive: "Closed as false positive" };

// Builds the status change (timestamps, open-key release) shared by triage and response actions.
function statusChange(incident, to, now = new Date()) {
  const set = { status: to };
  const unset = {};
  if (to !== "open" && !incident.acknowledgedAt) set.acknowledgedAt = now;
  if (to === "contained" && !incident.containedAt) set.containedAt = now;
  if (["resolved", "false_positive"].includes(to)) {
    set.resolvedAt = now;
    unset.openKey = "";
  } else {
    set.openKey = incident.dedupeKey;
    if (incident.resolvedAt) unset.resolvedAt = "";
  }
  return { set, unset };
}

async function updateIncident(req, res) {
  const incident = await loadIncident(req.params.id);
  const { status, severity, assignee, resolution } = req.body;
  const by = req.user.id;
  const byEmail = await actorEmail(req);
  const set = {};
  const unset = {};
  const timeline = [];

  if (status && status !== incident.status) {
    if (["resolved", "false_positive"].includes(status) && !resolution && !incident.resolution) throw AppError.badRequest("Add a resolution note before closing the incident.", [{ path: "resolution", message: "Required to close" }]);
    // Re-opening: another active incident may already hold this rule + entity.
    if (ACTIVE_STATUSES.includes(status) && !ACTIVE_STATUSES.includes(incident.status)) {
      const clash = await Incident.exists({ openKey: incident.dedupeKey, _id: { $ne: incident._id } });
      if (clash) throw new AppError(409, "INCIDENT_ACTIVE", "A newer incident for the same activity is already open.");
    }
    const change = statusChange(incident, status);
    Object.assign(set, change.set);
    Object.assign(unset, change.unset);
    timeline.push({ kind: "status", text: `${STATUS_TEXT[status]}${resolution ? `: ${resolution}` : ""}`, by, byEmail });
  }
  if (severity && severity !== incident.severity) {
    set.severity = severity;
    timeline.push({ kind: "severity", text: `Severity ${incident.severity} → ${severity}`, by, byEmail });
  }
  if (assignee !== undefined && String(assignee ?? "") !== String(incident.assignee ?? "")) {
    if (assignee) {
      const a = await User.findOne({ _id: assignee, role: "admin", isActive: true }).select("email").lean();
      if (!a) throw AppError.badRequest("Assign the incident to an active admin.", [{ path: "assignee", message: "Not an admin" }]);
      set.assignee = assignee;
      if (!incident.acknowledgedAt && !set.acknowledgedAt) set.acknowledgedAt = new Date();
      timeline.push({ kind: "assign", text: `Assigned to ${a.email}`, by, byEmail });
    } else {
      unset.assignee = "";
      timeline.push({ kind: "assign", text: "Unassigned", by, byEmail });
    }
  }
  if (resolution !== undefined) set.resolution = resolution;
  if (!timeline.length && resolution === undefined) return res.json({ incident: await incidentView(incident) });

  const updated = await Incident.findByIdAndUpdate(incident._id, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}), ...(timeline.length ? { $push: { timeline: { $each: timeline } } } : {}) }, { new: true });
  emit(ADMIN_ROOM, "security:incident", updated.toAdmin());
  audit(req, { action: "incident.update", resource: "incident", resourceId: incident._id, before: { status: incident.status, severity: incident.severity, assignee: incident.assignee ? String(incident.assignee) : null }, after: { status: updated.status, severity: updated.severity, assignee: updated.assignee ? String(updated.assignee) : null }, summary: incident.number });
  res.json({ incident: await incidentView(updated) });
}

async function addNote(req, res) {
  const incident = await loadIncident(req.params.id);
  const entry = { kind: "note", text: req.body.text, by: req.user.id, byEmail: await actorEmail(req) };
  const updated = await Incident.findByIdAndUpdate(incident._id, { $push: { timeline: entry }, ...(incident.acknowledgedAt ? {} : { $set: { acknowledgedAt: new Date() } }) }, { new: true });
  audit(req, { action: "incident.note", resource: "incident", resourceId: incident._id, summary: incident.number });
  res.status(201).json({ incident: await incidentView(updated) });
}

// Analyst-raised incident (e.g. from a tip-off or an IP lookup).
async function createIncident(req, res) {
  const { title, severity, summary, ips = [], emails = [] } = req.body;
  const parsedIps = ips.map((ip) => security.parseTarget(ip));
  if (parsedIps.some((p) => !p || p.prefix !== null)) throw AppError.badRequest("Enter single IP addresses", [{ path: "ips", message: "Invalid IP" }]);
  const users = emails.length ? await User.find({ email: { $in: emails } }).select("_id").lean() : [];
  const number = await detections.nextIncidentNumber();
  const byEmail = await actorEmail(req);
  const now = new Date();
  const incident = await Incident.create({
    number,
    title,
    summary,
    detection: "manual",
    severity,
    status: "investigating",
    dedupeKey: `manual:${number}`,
    openKey: `manual:${number}`,
    entities: { ips: parsedIps.map((p) => p.target), emails, users: users.map((u) => u._id) },
    firstSeen: now,
    lastSeen: now,
    acknowledgedAt: now,
    assignee: req.user.id,
    timeline: [{ kind: "created", text: `Raised by ${byEmail ?? "an admin"}`, by: req.user.id, byEmail }],
  });
  await detections.alertIncident(incident);
  audit(req, { action: "incident.create", resource: "incident", resourceId: incident._id, after: { title, severity }, summary: number });
  res.status(201).json({ incident: await incidentView(incident) });
}

// --- Response actions (playbooks) ----------------------------------------------------------------

async function blockIps(req, incident, hours) {
  const mine = security.normalizeIp(req.ip);
  const byEmail = await actorEmail(req);
  const expiresAt = hours ? new Date(Date.now() + hours * 3600000) : undefined;
  const done = [];
  const skipped = [];
  for (const ip of incident.entities.ips) {
    const { scope } = security.classifyIp(ip);
    if (ip === mine) skipped.push(`${ip} (your connection)`);
    else if (scope === "loopback") skipped.push(`${ip} (loopback)`);
    else if (await security.findRule("allow", ip)) skipped.push(`${ip} (allow-listed)`);
    else {
      await IpRule.findOneAndUpdate(
        { kind: "block", target: ip },
        { $set: { reason: `${incident.number}: ${incident.title}`.slice(0, 300), source: "manual", createdBy: req.user.id, createdByEmail: byEmail, ...(expiresAt ? { expiresAt } : {}) }, ...(expiresAt ? {} : { $unset: { expiresAt: 1 } }), $setOnInsert: { hits: 0 } },
        { upsert: true }
      );
      done.push(ip);
    }
  }
  if (done.length) await security.reloadRules();
  return { done, skipped, text: `Blocked ${done.length ? done.join(", ") : "no IPs"}${hours ? ` for ${hours} h` : " permanently"}${skipped.length ? ` · skipped ${skipped.join(", ")}` : ""}` };
}

async function signOutUsers(req, incident) {
  const done = [];
  const skipped = [];
  for (const id of incident.entities.users.map(String)) {
    if (id === req.user.id) {
      skipped.push("you");
      continue;
    }
    const user = await User.findByIdAndUpdate(id, { $inc: { tokenVersion: 1 } }, { new: true }).select("email");
    if (!user) continue;
    await revokeAllForUser(id);
    invalidateUser(id);
    security.recordEvent(req, { type: "auth.forced_logout", severity: "medium", user: id, email: user.email, details: { by: req.user.id, incident: incident.number } });
    done.push(user.email);
  }
  return { done, skipped, text: `Signed out of every device: ${done.length ? done.join(", ") : "nobody"}${skipped.length ? ` · skipped ${skipped.join(", ")}` : ""}` };
}

async function suspendUsers(req, incident) {
  const done = [];
  const skipped = [];
  for (const id of incident.entities.users.map(String)) {
    const user = await User.findById(id);
    if (!user || user.deletedAt || user.blockedAt) continue;
    if (id === req.user.id) {
      skipped.push("you");
      continue;
    }
    if (user.role === "admin") {
      const others = await User.countDocuments({ _id: { $ne: user._id }, role: "admin", isActive: true, deletedAt: { $exists: false } });
      if (!others) {
        skipped.push(`${user.email} (only admin)`);
        continue;
      }
    }
    user.set({ isActive: false, blockedAt: new Date(), blockedReason: `${incident.number}: ${incident.title}`.slice(0, 300), blockedBy: req.user.id, tokenVersion: user.tokenVersion + 1 });
    await user.save();
    await revokeAllForUser(user._id);
    invalidateUser(user._id);
    done.push(user.email);
  }
  return { done, skipped, text: `Suspended ${done.length ? done.join(", ") : "no accounts"}${skipped.length ? ` · skipped ${skipped.join(", ")}` : ""}` };
}

const ACTIONS = {
  block_ips: (req, incident, body) => blockIps(req, incident, body.hours),
  sign_out_users: (req, incident) => signOutUsers(req, incident),
  suspend_users: (req, incident) => suspendUsers(req, incident),
};

async function runAction(req, res) {
  const incident = await loadIncident(req.params.id);
  const { action } = req.body;
  if (action === "block_ips" && !incident.entities.ips.length) throw new AppError(409, "NO_TARGETS", "This incident has no IP addresses to block.");
  if (action !== "block_ips" && !incident.entities.users.length) throw new AppError(409, "NO_TARGETS", "This incident has no accounts linked to it.");
  const result = await ACTIONS[action](req, incident, req.body);
  const byEmail = await actorEmail(req);
  const set = {};
  const unset = {};
  // Taking action on an open incident acknowledges it; a successful block/suspension contains it.
  if (result.done.length && ["open", "investigating"].includes(incident.status)) {
    const change = statusChange(incident, "contained");
    Object.assign(set, change.set);
    Object.assign(unset, change.unset);
  } else if (!incident.acknowledgedAt) set.acknowledgedAt = new Date();
  const timeline = [{ kind: "action", text: result.text, by: req.user.id, byEmail }];
  if (set.status === "contained") timeline.push({ kind: "status", text: "Contained", by: req.user.id, byEmail });
  const updated = await Incident.findByIdAndUpdate(incident._id, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}), $push: { timeline: { $each: timeline } } }, { new: true });
  emit(ADMIN_ROOM, "security:incident", updated.toAdmin());
  audit(req, { action: `incident.${action}`, resource: "incident", resourceId: incident._id, after: { done: result.done, skipped: result.skipped }, summary: `${incident.number}: ${result.text}`.slice(0, 300) });
  res.json({ incident: await incidentView(updated), result: { done: result.done, skipped: result.skipped } });
}

// --- Detections ----------------------------------------------------------------------------------

async function listDetections(req, res) {
  const since = new Date(Date.now() - 7 * 86400000);
  const [config, stats, runs] = await Promise.all([
    detections.detectionConfig(),
    Incident.aggregate([{ $group: { _id: "$detection", total: { $sum: 1 }, week: { $sum: { $cond: [{ $gte: ["$createdAt", since] }, 1, 0] } }, active: { $sum: { $cond: [{ $in: ["$status", ACTIVE_STATUSES] }, 1, 0] } }, falsePositives: { $sum: { $cond: [{ $eq: ["$status", "false_positive"] }, 1, 0] } }, last: { $max: "$createdAt" } } }]),
    DetectionRun.find().sort({ at: -1 }).limit(12).lean(),
  ]);
  const byId = new Map(stats.map((s) => [s._id, s]));
  res.set("Cache-Control", "no-store");
  res.json({
    detections: detections.DETECTIONS.map((d) => {
      const s = byId.get(d.id);
      return {
        id: d.id,
        title: d.title,
        description: d.description,
        severity: d.severity,
        techniques: d.techniques.map((t) => ({ id: t, name: detections.TECHNIQUES[t]?.name ?? t })),
        windowMinutes: d.windowMinutes,
        defaultThreshold: d.threshold,
        unit: d.unit,
        ...detections.effective(d, config),
        stats: { total: s?.total ?? 0, week: s?.week ?? 0, active: s?.active ?? 0, falsePositives: s?.falsePositives ?? 0, lastFiredAt: s?.last ?? null },
      };
    }),
    runs: runs.map((r) => ({ at: r.at, durationMs: r.durationMs, hits: r.hits, created: r.created, updated: r.updated, errors: Object.entries(r.rules ?? {}).filter(([, v]) => typeof v === "string").map(([k, v]) => `${k}: ${v}`) })),
  });
}

async function updateDetection(req, res) {
  const rule = detections.DETECTION_BY_ID[req.params.rule];
  if (!rule) throw AppError.notFound("Detection not found");
  const before = detections.effective(rule, await detections.detectionConfig());
  const after = await detections.updateDetection(rule.id, req.body);
  audit(req, { action: "detection.update", resource: "detection", resourceId: rule.id, before, after, summary: rule.title });
  res.json({ detection: { id: rule.id, ...after } });
}

async function runNow(req, res) {
  const result = await detections.runDetections();
  res.json({ result });
}

// --- Posture & threat intel ------------------------------------------------------------------------

async function posture(req, res) {
  res.set("Cache-Control", "no-store");
  res.json(await postureReport());
}

// Indicators of compromise: attacker IPs from incidents, high-risk events and the blocklist, for a
// firewall / CDN / SIEM. Private, loopback and allow-listed addresses are never included.
async function iocs(req, res) {
  const { days, format } = req.validatedQuery;
  const since = new Date(Date.now() - days * 86400000);
  const [events, incidents, rules] = await Promise.all([
    SecurityEvent.aggregate([
      { $match: { createdAt: { $gte: since }, severity: { $in: ["high", "critical"] }, ip: { $exists: true, $ne: null }, type: { $ne: "access.denied" } } },
      { $group: { _id: "$ip", n: { $sum: 1 }, first: { $min: "$createdAt" }, last: { $max: "$createdAt" }, types: { $addToSet: "$type" }, country: { $last: "$country" } } },
    ]),
    Incident.find({ createdAt: { $gte: since }, status: { $ne: "false_positive" }, "entities.ips.0": { $exists: true } }).select("number entities.ips severity techniques").lean(),
    IpRule.find({ kind: "block", $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: new Date() } }] }).lean(),
  ]);
  const map = new Map();
  const entry = (ip) => {
    if (!map.has(ip)) map.set(ip, { ip, sources: new Set(), events: 0, firstSeen: null, lastSeen: null, types: new Set(), incidents: new Set(), techniques: new Set(), country: null });
    return map.get(ip);
  };
  for (const e of events) {
    const x = entry(e._id);
    x.sources.add("events");
    x.events = e.n;
    x.firstSeen = e.first;
    x.lastSeen = e.last;
    x.country = e.country ?? null;
    e.types.forEach((t) => x.types.add(t));
  }
  for (const i of incidents)
    for (const ip of i.entities.ips) {
      const x = entry(ip);
      x.sources.add("incident");
      x.incidents.add(i.number);
      i.techniques.forEach((t) => x.techniques.add(t));
    }
  for (const r of rules) if (security.parseTarget(r.target)?.prefix === null) entry(r.target).sources.add(r.source === "auto" ? "auto-block" : "blocklist");

  const out = [];
  for (const x of map.values()) {
    if (security.classifyIp(x.ip).scope !== "public") continue;
    if (await security.findRule("allow", x.ip)) continue;
    out.push({ ...x, sources: [...x.sources], types: [...x.types], incidents: [...x.incidents], techniques: [...x.techniques] });
  }
  out.sort((a, b) => b.incidents.length - a.incidents.length || b.events - a.events);

  res.set("Cache-Control", "no-store");
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === "txt") {
    res.attachment(`manushyam-blocklist-${stamp}.txt`);
    return res.type("text/plain").send(`# ManushyaM attacker IPs, last ${days} days, generated ${new Date().toISOString()}\n${out.map((x) => x.ip).join("\n")}\n`);
  }
  if (format === "csv") {
    res.attachment(`manushyam-iocs-${stamp}.csv`);
    return res.type("text/csv").send(toCsv(["indicator", "type", "sources", "events", "first_seen", "last_seen", "country", "event_types", "incidents", "mitre"], out.map((x) => [x.ip, security.classifyIp(x.ip).version === "IPv6" ? "ipv6-addr" : "ipv4-addr", x.sources.join(" "), x.events, x.firstSeen?.toISOString?.() ?? "", x.lastSeen?.toISOString?.() ?? "", x.country ?? "", x.types.join(" "), x.incidents.join(" "), x.techniques.join(" ")])));
  }
  res.json({ generatedAt: new Date(), days, count: out.length, indicators: out });
}

module.exports = { soc, listIncidents, getIncident, updateIncident, addNote, createIncident, runAction, listDetections, updateDetection, runNow, posture, iocs };
