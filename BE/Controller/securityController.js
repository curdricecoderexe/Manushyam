const mongoose = require("mongoose");
const { SecurityEvent, IpRule } = require("../Models/Security");
const { User } = require("../Models/User");
const { RefreshToken } = require("../Models/RefreshToken");
const { AuditLog } = require("../Models/AuditLog");
const { Order } = require("../Models/Order");
const security = require("../Services/security");
const { revokeAllForUser } = require("../Services/tokens");
const { invalidateUser } = require("../Services/userCache");
const { audit } = require("../Services/audit");
const { toCsv } = require("../Services/csv");
const { AppError } = require("../Utils/AppError");

const PAGE = 50;
const FAILED_LOGIN = ["auth.login_failed", "auth.locked", "auth.otp_failed", "auth.otp_locked"];
const THREATS = ["threat.sqli", "threat.nosqli", "threat.xss", "threat.traversal", "threat.cmdi", "threat.probe", "threat.scanner"];

function eventFilter(q) {
  const filter = {};
  if (q.type) filter.type = q.type;
  else if (q.category === "auth") filter.type = { $regex: /^auth\./ };
  else if (q.category === "threat") filter.type = { $in: THREATS };
  else if (q.category === "ip") filter.type = { $regex: /^ip\./ };
  if (q.severity) filter.severity = { $in: ["info", "low", "medium", "high", "critical"].slice(security.SEVERITY_RANK[q.severity]) };
  if (q.ip) filter.ip = security.normalizeIp(q.ip);
  if (q.user) filter.user = q.user;
  if (q.email) filter.email = q.email.toLowerCase();
  if (q.from || q.to) {
    filter.createdAt = {};
    if (q.from) filter.createdAt.$gte = new Date(`${q.from}T00:00:00+05:30`);
    if (q.to) filter.createdAt.$lt = new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + 86400000);
  }
  return filter;
}

// Adds { email, role } of the linked account to each event.
async function withUsers(events) {
  const ids = [...new Set(events.map((e) => e.user).filter(Boolean).map(String))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }).select("email role").lean() : [];
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return events.map((e) => {
    const out = e.toAdmin();
    const u = out.user && byId.get(out.user);
    return { ...out, account: u ? { id: out.user, email: u.email, role: u.role } : null };
  });
}

// --- Overview ---------------------------------------------------------------------------------

async function overview(req, res) {
  const hours = req.validatedQuery.hours;
  const since = new Date(Date.now() - hours * 3600000);
  const match = { createdAt: { $gte: since } };
  const bucketMs = hours <= 48 ? 3600000 : 86400000;

  const [bySeverity, byType, topIps, timeline, recent, activeBlocks, users] = await Promise.all([
    SecurityEvent.aggregate([{ $match: match }, { $group: { _id: "$severity", n: { $sum: 1 } } }]),
    SecurityEvent.aggregate([{ $match: match }, { $group: { _id: "$type", n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    SecurityEvent.aggregate([
      { $match: { ...match, ip: { $exists: true, $ne: null }, severity: { $ne: "info" } } },
      {
        $group: {
          _id: "$ip",
          n: { $sum: 1 },
          last: { $max: "$createdAt" },
          worst: { $max: { $indexOfArray: [["info", "low", "medium", "high", "critical"], "$severity"] } },
          types: { $addToSet: "$type" },
          country: { $last: "$country" },
        },
      },
      { $sort: { worst: -1, n: -1 } },
      { $limit: 10 },
    ]),
    SecurityEvent.aggregate([
      { $match: { ...match, severity: { $ne: "info" } } },
      { $group: { _id: { $subtract: [{ $toLong: "$createdAt" }, { $mod: [{ $toLong: "$createdAt" }, bucketMs] }] }, n: { $sum: 1 }, threats: { $sum: { $cond: [{ $in: ["$type", THREATS] }, 1, 0] } } } },
      { $sort: { _id: 1 } },
    ]),
    SecurityEvent.find({ ...match, severity: { $in: ["high", "critical"] } }).sort({ createdAt: -1 }).limit(8),
    IpRule.countDocuments({ kind: "block", $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: new Date() } }] }),
    SecurityEvent.aggregate([{ $match: { ...match, type: "auth.login" } }, { $group: { _id: null, users: { $addToSet: "$user" }, ips: { $addToSet: "$ip" } } }]),
  ]);

  const count = (types) => byType.filter((t) => types.includes(t._id)).reduce((s, t) => s + t.n, 0);
  const severity = Object.fromEntries(["info", "low", "medium", "high", "critical"].map((s) => [s, bySeverity.find((b) => b._id === s)?.n ?? 0]));

  // Fill empty buckets so the chart has one column per hour/day.
  const start = since.getTime() - (since.getTime() % bucketMs);
  const buckets = [];
  for (let t = start; t <= Date.now(); t += bucketMs) {
    const hit = timeline.find((b) => Number(b._id) === t);
    buckets.push({ at: new Date(t).toISOString(), events: hit?.n ?? 0, threats: hit?.threats ?? 0 });
  }

  const settings = await security.getSettings();
  res.set("Cache-Control", "no-store");
  res.json({
    hours,
    totals: {
      events: Object.values(severity).reduce((a, b) => a + b, 0),
      highRisk: severity.high + severity.critical,
      failedLogins: count(FAILED_LOGIN),
      logins: count(["auth.login"]),
      threats: count(THREATS),
      rateLimited: count(["rate.limited"]),
      autoBlocked: count(["ip.auto_blocked"]),
      blockedRequests: count(["ip.blocked_request"]),
      activeBlocks,
      activeUsers: users[0]?.users.filter(Boolean).length ?? 0,
      loginIps: users[0]?.ips.filter(Boolean).length ?? 0,
    },
    severity,
    byType: byType.map((t) => ({ type: t._id, count: t.n })),
    topIps: await Promise.all(
      topIps.map(async (t) => ({
        ip: t._id,
        events: t.n,
        lastSeen: t.last,
        worst: ["info", "low", "medium", "high", "critical"][t.worst],
        types: t.types,
        country: t.country ?? null,
        blocked: Boolean(await security.findRule("block", t._id)),
        score: security.currentScore(t._id, settings.windowMinutes * 60000),
      }))
    ),
    timeline: { bucket: bucketMs === 3600000 ? "hour" : "day", points: buckets },
    recent: await withUsers(recent),
    settings,
  });
}

// --- Events -----------------------------------------------------------------------------------

async function listEvents(req, res) {
  const q = req.validatedQuery;
  const filter = eventFilter(q);
  const [events, total] = await Promise.all([
    SecurityEvent.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((q.page - 1) * PAGE)
      .limit(PAGE),
    SecurityEvent.countDocuments(filter),
  ]);
  res.set("Cache-Control", "no-store");
  res.json({ events: await withUsers(events), total, page: q.page, pages: Math.max(1, Math.ceil(total / PAGE)) });
}

async function exportEvents(req, res) {
  const events = await SecurityEvent.find(eventFilter(req.validatedQuery)).sort({ createdAt: -1 }).limit(10000).lean();
  const rows = events.map((e) => [e.createdAt.toISOString(), e.severity, e.type, e.ip ?? "", e.country ?? "", e.email ?? "", e.user ? String(e.user) : "", e.method ?? "", e.path ?? "", e.status ?? "", e.userAgent ?? "", e.details ? JSON.stringify(e.details) : "", e.requestId ?? ""]);
  const csv = toCsv(["time", "severity", "type", "ip", "country", "email", "user", "method", "path", "status", "user_agent", "details", "request_id"], rows);
  res.set("Cache-Control", "no-store");
  res.attachment(`security-events-${new Date().toISOString().slice(0, 10)}.csv`);
  res.type("text/csv").send(csv);
}

// --- IP intelligence --------------------------------------------------------------------------

async function ipReport(req, res) {
  const parsed = security.parseTarget(req.validatedQuery.ip);
  if (!parsed || parsed.prefix !== null) throw AppError.badRequest("Enter a single IPv4 or IPv6 address");
  const ip = parsed.target;
  const settings = await security.getSettings();

  const [summary, byType, events, eventUsers, sessionUsers, auditUsers, rules, hostnames] = await Promise.all([
    SecurityEvent.aggregate([{ $match: { ip } }, { $group: { _id: null, n: { $sum: 1 }, first: { $min: "$createdAt" }, last: { $max: "$createdAt" }, agents: { $addToSet: "$userAgent" }, countries: { $addToSet: "$country" } } }]),
    SecurityEvent.aggregate([{ $match: { ip } }, { $group: { _id: "$type", n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    SecurityEvent.find({ ip }).sort({ createdAt: -1 }).limit(100),
    SecurityEvent.aggregate([{ $match: { ip, user: { $exists: true, $ne: null } } }, { $group: { _id: "$user", n: { $sum: 1 }, last: { $max: "$createdAt" } } }]),
    RefreshToken.aggregate([{ $match: { ip: { $in: [ip, `::ffff:${ip}`] } } }, { $group: { _id: "$user", n: { $sum: 1 }, last: { $max: "$createdAt" } } }]),
    AuditLog.aggregate([{ $match: { ip: { $in: [ip, `::ffff:${ip}`] } } }, { $group: { _id: "$actor", n: { $sum: 1 }, last: { $max: "$createdAt" } } }]),
    IpRule.find({ target: ip }).sort({ createdAt: -1 }),
    security.reverseDns(ip),
  ]);

  const seen = new Map();
  for (const [source, list] of [["events", eventUsers], ["sessions", sessionUsers], ["audit", auditUsers]]) {
    for (const u of list) {
      const id = String(u._id);
      const cur = seen.get(id) ?? { id, sources: [], last: null };
      cur.sources.push(source);
      if (!cur.last || u.last > cur.last) cur.last = u.last;
      seen.set(id, cur);
    }
  }
  const accounts = seen.size ? await User.find({ _id: { $in: [...seen.keys()] } }).select("email name role isActive deletedAt").lean() : [];
  const block = await security.findRule("block", ip);
  const allow = await security.findRule("allow", ip);

  res.set("Cache-Control", "no-store");
  res.json({
    ip,
    ...security.classifyIp(ip),
    hostnames,
    countries: (summary[0]?.countries ?? []).filter(Boolean),
    firstSeen: summary[0]?.first ?? null,
    lastSeen: summary[0]?.last ?? null,
    totalEvents: summary[0]?.n ?? 0,
    userAgents: (summary[0]?.agents ?? []).filter(Boolean).slice(0, 20),
    byType: byType.map((t) => ({ type: t._id, count: t.n })),
    score: security.currentScore(ip, settings.windowMinutes * 60000),
    threshold: settings.threshold,
    blockedBy: block ? block.target : null,
    allowedBy: allow ? allow.target : null,
    isYou: security.normalizeIp(req.ip) === ip,
    rules: rules.map((r) => r.toAdmin()),
    users: accounts
      .map((a) => ({ id: String(a._id), email: a.email, name: a.name, role: a.role, status: a.deletedAt ? "deleted" : a.isActive ? "active" : "inactive", ...seen.get(String(a._id)) }))
      .sort((a, b) => new Date(b.last) - new Date(a.last)),
    events: await withUsers(events),
  });
}

// --- User activity ----------------------------------------------------------------------------

async function userActivity(req, res) {
  const { id } = req.params;
  const user = await User.findById(id).select("+failedLoginCount +lockUntil").lean();
  if (!user) throw AppError.notFound("User not found");
  const oid = new mongoose.Types.ObjectId(id);

  const [events, sessions, ips, auditEntries, orders, orderCount, loginStats] = await Promise.all([
    SecurityEvent.find({ $or: [{ user: oid }, { email: user.email }] }).sort({ createdAt: -1 }).limit(100),
    RefreshToken.find({ user: oid, revokedAt: { $exists: false }, rotatedAt: { $exists: false }, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).limit(20).lean(),
    SecurityEvent.aggregate([
      { $match: { $or: [{ user: oid }, { email: user.email }], ip: { $exists: true, $ne: null } } },
      { $group: { _id: "$ip", n: { $sum: 1 }, last: { $max: "$createdAt" }, first: { $min: "$createdAt" }, country: { $last: "$country" }, failures: { $sum: { $cond: [{ $in: ["$type", FAILED_LOGIN] }, 1, 0] } } } },
      { $sort: { last: -1 } },
      { $limit: 30 },
    ]),
    ["staff", "admin"].includes(user.role) ? AuditLog.find({ actor: oid }).sort({ createdAt: -1 }).limit(50) : [],
    Order.find({ user: oid }).sort({ createdAt: -1 }).limit(10).select("orderNumber status amounts.total createdAt").lean(),
    Order.countDocuments({ user: oid }),
    SecurityEvent.aggregate([{ $match: { $or: [{ user: oid }, { email: user.email }] } }, { $group: { _id: "$type", n: { $sum: 1 } } }]),
  ]);

  const stat = (t) => loginStats.filter((s) => [].concat(t).includes(s._id)).reduce((a, s) => a + s.n, 0);
  res.set("Cache-Control", "no-store");
  res.json({
    user: {
      id,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.deletedAt ? "deleted" : user.isActive ? "active" : "inactive",
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt ?? null,
      lockedUntil: user.lockUntil && user.lockUntil > new Date() ? user.lockUntil : null,
      failedLoginCount: user.failedLoginCount ?? 0,
    },
    stats: { logins: stat("auth.login"), failures: stat(FAILED_LOGIN), threats: stat(THREATS), orders: orderCount },
    sessions: sessions.map((s) => ({ id: String(s._id), startedAt: s.createdAt, expiresAt: s.expiresAt, ip: security.normalizeIp(s.ip) || null, userAgent: s.userAgent ?? null })),
    ips: await Promise.all(
      ips.map(async (i) => ({ ip: i._id, events: i.n, failures: i.failures, firstSeen: i.first, lastSeen: i.last, country: i.country ?? null, blocked: Boolean(await security.findRule("block", i._id)) }))
    ),
    events: await withUsers(events),
    audit: auditEntries.map((e) => e.toAdmin()),
    orders: orders.map((o) => ({ orderNumber: o.orderNumber, status: o.status, total: o.amounts?.total ?? 0, createdAt: o.createdAt })),
  });
}

// Signs the user out of every device: refresh tokens revoked, access tokens invalidated.
async function forceLogout(req, res) {
  const { id } = req.params;
  if (id === req.user.id) throw AppError.badRequest("Use “Sign out” to end your own session");
  const user = await User.findByIdAndUpdate(id, { $inc: { tokenVersion: 1 } }, { new: true }).select("email role");
  if (!user) throw AppError.notFound("User not found");
  await revokeAllForUser(id);
  invalidateUser(id);
  security.recordEvent(req, { type: "auth.forced_logout", severity: "medium", user: id, email: user.email, details: { by: req.user.id } });
  audit(req, { action: "security.force_logout", resource: "user", resourceId: id, summary: `Signed ${user.email} out of every device` });
  res.json({ ok: true });
}

async function unlockUser(req, res) {
  const { id } = req.params;
  const user = await User.findByIdAndUpdate(id, { $set: { failedLoginCount: 0 }, $unset: { lockUntil: 1 } }, { new: true }).select("email");
  if (!user) throw AppError.notFound("User not found");
  audit(req, { action: "security.unlock", resource: "user", resourceId: id, summary: `Unlocked sign-in for ${user.email}` });
  res.json({ ok: true });
}

// --- IP rules ---------------------------------------------------------------------------------

async function listRules(req, res) {
  const { kind, q } = req.validatedQuery;
  const filter = { $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: new Date() } }] };
  if (kind) filter.kind = kind;
  if (q) filter.target = { $regex: `^${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, $options: "i" };
  const rules = await IpRule.find(filter).sort({ createdAt: -1 }).limit(500);
  res.set("Cache-Control", "no-store");
  res.json({ rules: rules.map((r) => r.toAdmin()), yourIp: security.normalizeIp(req.ip) });
}

async function createRule(req, res) {
  const { kind, target, reason, hours } = req.body;
  const parsed = security.parseTarget(target);
  if (!parsed) throw AppError.badRequest("Enter an IPv4/IPv6 address or a CIDR range such as 203.0.113.0/24");
  const mine = security.normalizeIp(req.ip);
  if (kind === "block") {
    if (mine && security.covers(parsed, mine)) throw AppError.badRequest("That would block your own connection. Sign in from another network to block it.");
    if (parsed.prefix !== null && parsed.prefix < (parsed.type === "ipv4" ? 8 : 24)) throw AppError.badRequest("That range is too wide to block safely");
  }
  const expiresAt = hours ? new Date(Date.now() + hours * 3600000) : undefined;
  const actor = await User.findById(req.user.id).select("email").lean();
  const rule = await IpRule.findOneAndUpdate(
    { kind, target: parsed.target },
    {
      $set: { reason, source: "manual", createdBy: req.user.id, createdByEmail: actor?.email, ...(expiresAt ? { expiresAt } : {}) },
      ...(expiresAt ? {} : { $unset: { expiresAt: 1 } }),
      $setOnInsert: { hits: 0 },
    },
    { new: true, upsert: true }
  );
  await security.reloadRules();
  audit(req, { action: `security.${kind}`, resource: "ip-rule", resourceId: String(rule._id), after: { kind, target: parsed.target, reason, expiresAt }, summary: `${kind === "block" ? "Blocked" : "Allow-listed"} ${parsed.target}` });
  res.status(201).json({ rule: rule.toAdmin() });
}

async function deleteRule(req, res) {
  const { id } = req.params;
  const rule = await IpRule.findByIdAndDelete(id);
  if (!rule) throw AppError.notFound("Rule not found");
  await security.reloadRules();
  audit(req, { action: `security.un${rule.kind}`, resource: "ip-rule", resourceId: id, before: { kind: rule.kind, target: rule.target, reason: rule.reason }, summary: `Removed ${rule.kind} rule for ${rule.target}` });
  res.json({ deleted: true });
}

// --- Settings ---------------------------------------------------------------------------------

async function getSettings(req, res) {
  res.set("Cache-Control", "no-store");
  res.json({ settings: await security.getSettings() });
}

async function updateSettings(req, res) {
  const before = await security.getSettings();
  const settings = await security.updateSettings(req.body);
  audit(req, { action: "security.settings", resource: "security-settings", before, after: settings, summary: "Updated security settings" });
  res.json({ settings });
}

module.exports = { overview, listEvents, exportEvents, ipReport, userActivity, forceLogout, unlockUser, listRules, createRule, deleteRule, getSettings, updateSettings };
