const mongoose = require("mongoose");
const { SecurityEvent } = require("../Models/Security");
const { Incident, DetectionConfig, DetectionRun } = require("../Models/Incident");
const { Counter } = require("../Models/Order");
const { User } = require("../Models/User");
const { notify } = require("./notifications");
const { emit, ADMIN_ROOM } = require("./realtime");
const { logger } = require("../Utils/logger");
const { classifyIp } = require("./security");

// --- MITRE ATT&CK ----------------------------------------------------------------------------------
// Enterprise tactics and the techniques our telemetry can observe. Used to label events and incidents
// and to draw the coverage matrix on the blue-team dashboard.
const TACTICS = [
  { id: "TA0043", name: "Reconnaissance" },
  { id: "TA0001", name: "Initial Access" },
  { id: "TA0002", name: "Execution" },
  { id: "TA0004", name: "Privilege Escalation" },
  { id: "TA0006", name: "Credential Access" },
  { id: "TA0007", name: "Discovery" },
  { id: "TA0040", name: "Impact" },
];

const TECHNIQUES = {
  "T1595.002": { name: "Active Scanning: Vulnerability Scanning", tactic: "TA0043" },
  "T1595.003": { name: "Active Scanning: Wordlist Scanning", tactic: "TA0043" },
  T1190: { name: "Exploit Public-Facing Application", tactic: "TA0001" },
  T1078: { name: "Valid Accounts", tactic: "TA0001" },
  T1059: { name: "Command and Scripting Interpreter", tactic: "TA0002" },
  T1548: { name: "Abuse Elevation Control Mechanism", tactic: "TA0004" },
  "T1110.001": { name: "Brute Force: Password Guessing", tactic: "TA0006" },
  "T1110.003": { name: "Brute Force: Password Spraying", tactic: "TA0006" },
  "T1110.004": { name: "Brute Force: Credential Stuffing", tactic: "TA0006" },
  T1110: { name: "Brute Force", tactic: "TA0006" },
  T1539: { name: "Steal Web Session Cookie", tactic: "TA0006" },
  T1083: { name: "File and Directory Discovery", tactic: "TA0007" },
  T1499: { name: "Endpoint Denial of Service", tactic: "TA0040" },
};

// Raw event type → techniques it is evidence of.
const EVENT_TECHNIQUES = {
  "auth.login_failed": ["T1110.001"],
  "auth.locked": ["T1110.001"],
  "auth.otp_failed": ["T1110"],
  "auth.otp_locked": ["T1110"],
  "auth.token_reuse": ["T1539"],
  "access.denied": ["T1548"],
  "rate.limited": ["T1499"],
  "threat.sqli": ["T1190"],
  "threat.nosqli": ["T1190"],
  "threat.xss": ["T1190"],
  "threat.traversal": ["T1190", "T1083"],
  "threat.cmdi": ["T1190", "T1059"],
  "threat.probe": ["T1595.003"],
  "threat.scanner": ["T1595.002"],
};

const tacticsOf = (techniques) => [...new Set(techniques.map((t) => TECHNIQUES[t]?.tactic).filter(Boolean))];

const SEVERITY_RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };
const WEB_ATTACKS = ["threat.sqli", "threat.nosqli", "threat.xss", "threat.traversal", "threat.cmdi"];
const FAILED_LOGIN = ["auth.login_failed", "auth.locked"];
const SAMPLE = 50;

// --- Detection rules ---------------------------------------------------------------------------
// Each rule looks back `windowMinutes` and returns hits: one per entity over `threshold`. A hit's
// `filter` selects that entity's evidence (without a time bound) so the engine can count new events
// precisely across overlapping runs.

const groupHits = async ({ match, by, since, extra = {} }) =>
  SecurityEvent.aggregate([
    { $match: { ...match, createdAt: { $gte: since }, [by]: { $exists: true, $nin: [null, ""] } } },
    {
      $group: {
        _id: `$${by}`,
        n: { $sum: 1 },
        first: { $min: "$createdAt" },
        last: { $max: "$createdAt" },
        ips: { $addToSet: "$ip" },
        emails: { $addToSet: "$email" },
        users: { $addToSet: "$user" },
        paths: { $addToSet: "$path" },
        types: { $addToSet: "$type" },
        ...extra,
      },
    },
  ]);

const clean = (list, max = 20) => [...new Set((list ?? []).filter(Boolean).map(String))].slice(0, max);

const DETECTIONS = [
  {
    id: "credential-stuffing",
    title: "Credential stuffing",
    description: "One IP fails to sign in to many different accounts — a leaked password list being tried.",
    severity: "high",
    techniques: ["T1110.004"],
    windowMinutes: 15,
    threshold: 5,
    unit: "distinct accounts from one IP",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: { $in: FAILED_LOGIN } }, by: "ip", since });
      return rows
        .filter((r) => clean(r.emails, 1000).length >= threshold)
        .map((r) => ({
          key: `ip:${r._id}`,
          title: `Credential stuffing from ${r._id}`,
          summary: `${r.n} failed sign-ins against ${clean(r.emails, 1000).length} accounts`,
          ips: [r._id],
          emails: clean(r.emails),
          filter: { type: { $in: FAILED_LOGIN }, ip: r._id },
          first: r.first,
          last: r.last,
        }));
    },
  },
  {
    id: "brute-force",
    title: "Brute force on an account",
    description: "Many failed sign-ins for one account. From many IPs it is password spraying / a botnet.",
    severity: "high",
    techniques: ["T1110.001"],
    windowMinutes: 15,
    threshold: 10,
    unit: "failed sign-ins for one account",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: { $in: FAILED_LOGIN } }, by: "email", since });
      return rows
        .filter((r) => r.n >= threshold)
        .map((r) => {
          const ips = clean(r.ips, 1000);
          const distributed = ips.length >= 5;
          return {
            key: `email:${r._id}`,
            title: `${distributed ? "Distributed brute force" : "Brute force"} on ${r._id}`,
            summary: `${r.n} failed sign-ins from ${ips.length} IP${ips.length === 1 ? "" : "s"}`,
            severity: distributed ? "critical" : undefined,
            techniques: distributed ? ["T1110.001", "T1110.003"] : undefined,
            ips: ips.slice(0, 20),
            emails: [r._id],
            users: clean(r.users),
            filter: { type: { $in: FAILED_LOGIN }, email: r._id },
            first: r.first,
            last: r.last,
          };
        });
    },
  },
  {
    id: "account-takeover",
    title: "Possible account takeover",
    description: "A successful sign-in right after a burst of failures for the same account (guessed or stuffed password).",
    severity: "critical",
    techniques: ["T1078", "T1110"],
    windowMinutes: 30,
    threshold: 5,
    unit: "failures in the hour before a successful sign-in",
    async find(since, threshold) {
      const logins = await SecurityEvent.find({ type: "auth.login", createdAt: { $gte: since }, email: { $exists: true } }).sort({ createdAt: 1 }).limit(2000).lean();
      const hits = new Map();
      for (const login of logins) {
        if (hits.has(login.email)) continue;
        const failures = await SecurityEvent.find({ type: { $in: FAILED_LOGIN }, email: login.email, createdAt: { $gte: new Date(login.createdAt - 3600000), $lt: login.createdAt } }).select("ip createdAt").lean();
        if (failures.length < threshold) continue;
        hits.set(login.email, {
          key: `email:${login.email}`,
          title: `Possible account takeover: ${login.email}`,
          summary: `Signed in from ${login.ip ?? "an unknown IP"} after ${failures.length} failed attempts`,
          ips: clean([login.ip, ...failures.map((f) => f.ip)]),
          emails: [login.email],
          users: clean([login.user]),
          filter: { email: login.email, type: { $in: [...FAILED_LOGIN, "auth.login"] } },
          first: failures[0].createdAt,
          last: login.createdAt,
        });
      }
      return [...hits.values()];
    },
  },
  {
    id: "session-hijack",
    title: "Stolen session token reused",
    description: "A refresh token that was already rotated was presented again — someone else holds a copy of the session.",
    severity: "critical",
    techniques: ["T1539"],
    windowMinutes: 60,
    threshold: 1,
    unit: "token reuse events",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: "auth.token_reuse" }, by: "user", since });
      return rows
        .filter((r) => r.n >= threshold)
        .map((r) => ({
          key: `user:${r._id}`,
          title: "Session token reuse",
          summary: `${r.n} reuse${r.n === 1 ? "" : "s"} of a revoked session token`,
          ips: clean(r.ips),
          users: [String(r._id)],
          emails: clean(r.emails),
          filter: { type: "auth.token_reuse", user: r._id },
          first: r.first,
          last: r.last,
        }));
    },
  },
  {
    id: "web-exploitation",
    title: "Web exploitation attempts",
    description: "Repeated injection / XSS / traversal / command-injection payloads from one IP (all refused by the WAF).",
    severity: "high",
    techniques: ["T1190"],
    windowMinutes: 30,
    threshold: 3,
    unit: "attack payloads from one IP",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: { $in: WEB_ATTACKS } }, by: "ip", since });
      return rows
        .filter((r) => r.n >= threshold)
        .map((r) => {
          const kinds = r.types.map((t) => t.replace("threat.", ""));
          const techniques = [...new Set(r.types.flatMap((t) => EVENT_TECHNIQUES[t] ?? []))];
          return {
            key: `ip:${r._id}`,
            title: `Web attack from ${r._id}`,
            summary: `${r.n} blocked payloads (${kinds.join(", ")})`,
            severity: kinds.length >= 3 ? "critical" : undefined,
            techniques,
            ips: [r._id],
            users: clean(r.users),
            paths: clean(r.paths, 10),
            filter: { type: { $in: WEB_ATTACKS }, ip: r._id },
            first: r.first,
            last: r.last,
          };
        });
    },
  },
  {
    id: "distributed-attack",
    title: "Coordinated attack campaign",
    description: "The same attack signature from many IPs — a botnet or rotating proxies.",
    severity: "high",
    techniques: ["T1190"],
    windowMinutes: 60,
    threshold: 5,
    unit: "distinct IPs using one signature",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: { $in: WEB_ATTACKS } }, by: "details.rule", since });
      return rows
        .filter((r) => clean(r.ips, 1000).length >= threshold)
        .map((r) => ({
          key: `rule:${r._id}`,
          title: `Campaign: ${r._id} from ${clean(r.ips, 1000).length} IPs`,
          summary: `${r.n} payloads matching ${r._id}`,
          techniques: [...new Set(r.types.flatMap((t) => EVENT_TECHNIQUES[t] ?? []))],
          ips: clean(r.ips, 50),
          paths: clean(r.paths, 10),
          filter: { type: { $in: WEB_ATTACKS }, "details.rule": r._id },
          first: r.first,
          last: r.last,
        }));
    },
  },
  {
    id: "recon-scan",
    title: "Reconnaissance scan",
    description: "Probing for admin panels, config files and backups, or an attack tool's user agent.",
    severity: "medium",
    techniques: ["T1595.003"],
    windowMinutes: 30,
    threshold: 5,
    unit: "probes from one IP (any attack-tool hit counts)",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: { $in: ["threat.probe", "threat.scanner"] } }, by: "ip", since });
      return rows
        .filter((r) => r.n >= threshold || r.types.includes("threat.scanner"))
        .map((r) => ({
          key: `ip:${r._id}`,
          title: `${r.types.includes("threat.scanner") ? "Vulnerability scanner" : "Recon scan"} from ${r._id}`,
          summary: `${r.n} probe${r.n === 1 ? "" : "s"} for sensitive paths`,
          techniques: [...new Set(r.types.flatMap((t) => EVENT_TECHNIQUES[t] ?? []))],
          ips: [r._id],
          paths: clean(r.paths, 10),
          filter: { type: { $in: ["threat.probe", "threat.scanner"] }, ip: r._id },
          first: r.first,
          last: r.last,
        }));
    },
  },
  {
    id: "privilege-probe",
    title: "Privilege probing by a signed-in user",
    description: "A customer (or staff) account repeatedly calls admin-only APIs.",
    severity: "high",
    techniques: ["T1548"],
    windowMinutes: 60,
    threshold: 3,
    unit: "denied admin requests by one account",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: "access.denied" }, by: "user", since });
      return rows
        .filter((r) => r.n >= threshold)
        .map((r) => ({
          key: `user:${r._id}`,
          title: "Admin API probing by a signed-in account",
          summary: `${r.n} denied requests to ${clean(r.paths, 1000).length} admin endpoint${clean(r.paths, 1000).length === 1 ? "" : "s"}`,
          ips: clean(r.ips),
          users: [String(r._id)],
          emails: clean(r.emails),
          paths: clean(r.paths, 10),
          filter: { type: "access.denied", user: r._id },
          first: r.first,
          last: r.last,
        }));
    },
  },
  {
    id: "otp-abuse",
    title: "Verification-code guessing",
    description: "Wrong one-time codes for one email address, or a code challenge locked.",
    severity: "medium",
    techniques: ["T1110"],
    windowMinutes: 30,
    threshold: 5,
    unit: "wrong codes for one email (a lock counts)",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: { $in: ["auth.otp_failed", "auth.otp_locked"] } }, by: "email", since });
      return rows
        .filter((r) => r.n >= threshold || r.types.includes("auth.otp_locked"))
        .map((r) => ({
          key: `email:${r._id}`,
          title: `Code guessing on ${r._id}`,
          summary: `${r.n} wrong verification codes`,
          ips: clean(r.ips),
          emails: [r._id],
          filter: { type: { $in: ["auth.otp_failed", "auth.otp_locked"] }, email: r._id },
          first: r.first,
          last: r.last,
        }));
    },
  },
  {
    id: "request-flood",
    title: "Request flood",
    description: "One IP keeps hitting rate limits — scraping, automation or an application-layer DoS.",
    severity: "medium",
    techniques: ["T1499"],
    windowMinutes: 30,
    threshold: 5,
    unit: "rate-limit hits from one IP",
    async find(since, threshold) {
      const rows = await groupHits({ match: { type: "rate.limited" }, by: "ip", since });
      return rows
        .filter((r) => r.n >= threshold)
        .map((r) => ({
          key: `ip:${r._id}`,
          title: `Request flood from ${r._id}`,
          summary: `${r.n} rate-limit hits`,
          ips: [r._id],
          paths: clean(r.paths, 10),
          filter: { type: "rate.limited", ip: r._id },
          first: r.first,
          last: r.last,
        }));
    },
  },
  {
    id: "privileged-new-ip",
    title: "Staff / admin sign-in from a new IP",
    description: "A privileged account signs in from an address it hasn't used in the last 30 days.",
    severity: "medium",
    techniques: ["T1078"],
    windowMinutes: 30,
    threshold: 1,
    unit: "sign-ins from an unseen IP",
    async find(since) {
      const logins = await SecurityEvent.find({ type: "auth.login", createdAt: { $gte: since }, user: { $exists: true }, ip: { $exists: true } }).lean();
      if (!logins.length) return [];
      const privileged = await User.find({ _id: { $in: [...new Set(logins.map((l) => String(l.user)))] }, role: { $in: ["staff", "admin"] } }).select("email role").lean();
      const byId = new Map(privileged.map((u) => [String(u._id), u]));
      const hits = new Map();
      for (const l of logins) {
        const u = byId.get(String(l.user));
        const key = `user:${l.user}:ip:${l.ip}`;
        // Local / internal addresses (the server itself, an office LAN) aren't "new" in any useful sense.
        if (!u || hits.has(key) || classifyIp(l.ip).scope !== "public") continue;
        const lookback = new Date(since - 30 * 86400000);
        const [seenBefore, everBefore] = await Promise.all([
          SecurityEvent.exists({ type: "auth.login", user: l.user, ip: l.ip, createdAt: { $gte: lookback, $lt: since } }),
          SecurityEvent.exists({ type: "auth.login", user: l.user, createdAt: { $lt: since } }),
        ]);
        // A brand-new account has no history to compare with.
        if (seenBefore || !everBefore) continue;
        hits.set(key, {
          key,
          title: `${u.role === "admin" ? "Admin" : "Staff"} ${u.email} signed in from a new IP`,
          summary: `First sign-in from ${l.ip}${l.country ? ` (${l.country})` : ""} in 30 days`,
          severity: u.role === "admin" ? "high" : undefined,
          ips: [l.ip],
          users: [String(l.user)],
          emails: [u.email],
          filter: { type: "auth.login", user: l.user, ip: l.ip },
          first: l.createdAt,
          last: l.createdAt,
        });
      }
      return [...hits.values()];
    },
  },
];

const DETECTION_BY_ID = Object.fromEntries(DETECTIONS.map((d) => [d.id, d]));

// --- Config ------------------------------------------------------------------------------------

async function detectionConfig() {
  const doc = await DetectionConfig.findById("detections").lean();
  return doc?.rules ?? {};
}

function effective(rule, config) {
  const c = config[rule.id] ?? {};
  return { enabled: c.enabled !== false, threshold: c.threshold ?? rule.threshold };
}

async function updateDetection(id, patch) {
  const set = {};
  if (patch.enabled !== undefined) set[`rules.${id}.enabled`] = patch.enabled;
  if (patch.threshold !== undefined) set[`rules.${id}.threshold`] = patch.threshold;
  await DetectionConfig.updateOne({ _id: "detections" }, { $set: set }, { upsert: true });
  return effective(DETECTION_BY_ID[id], await detectionConfig());
}

// --- Incidents ---------------------------------------------------------------------------------

async function nextIncidentNumber() {
  const c = await Counter.findOneAndUpdate({ _id: "incident" }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `INC-${String(c.seq).padStart(6, "0")}`;
}

async function admins() {
  return User.find({ role: "admin", isActive: true, deletedAt: { $exists: false } }).select("_id").limit(50).lean();
}

async function alertIncident(incident, verb = "opened") {
  emit(ADMIN_ROOM, "security:incident", incident.toAdmin());
  if (SEVERITY_RANK[incident.severity] < SEVERITY_RANK.high) return;
  const list = await admins();
  notify(
    list.map((a) => a._id),
    { type: "security", title: `${incident.number} ${verb}: ${incident.title}`.slice(0, 120), body: (incident.summary ?? "").slice(0, 300), link: `/admin/blue-team?tab=incidents&incident=${incident._id}` }
  );
}

const objectIds = (list) => clean(list, 50).filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(id));

// Opens a new incident for a hit or adds the new evidence to the active one.
async function upsertIncident(rule, hit, { since, now = new Date() }) {
  const dedupeKey = `${rule.id}:${hit.key}`;
  const severity = hit.severity ?? rule.severity;
  const techniques = hit.techniques ?? rule.techniques;

  const active = await Incident.findOne({ openKey: dedupeKey });
  if (active) {
    const newer = { ...hit.filter, createdAt: { $gt: active.lastSeen ?? since, $lte: now } };
    const [count, fresh] = await Promise.all([SecurityEvent.countDocuments(newer), SecurityEvent.find(newer).sort({ createdAt: -1 }).limit(SAMPLE).select("_id createdAt").lean()]);
    if (!count) return null;
    const escalate = SEVERITY_RANK[severity] > SEVERITY_RANK[active.severity];
    const reopened = active.status === "contained";
    const timeline = [];
    if (reopened) timeline.push({ kind: "status", text: `Activity continued after containment (${count} new events) — back to investigating` });
    if (escalate) timeline.push({ kind: "severity", text: `Severity raised to ${severity}: ${hit.summary}` });
    const update = {
      $inc: { eventCount: count },
      $set: { lastSeen: fresh[0].createdAt, summary: hit.summary, ...(escalate ? { severity, title: hit.title } : {}), ...(reopened ? { status: "investigating" } : {}) },
      $addToSet: {
        techniques: { $each: techniques },
        tactics: { $each: tacticsOf(techniques) },
        "entities.ips": { $each: clean(hit.ips) },
        "entities.emails": { $each: clean(hit.emails) },
        "entities.users": { $each: objectIds(hit.users) },
        "entities.paths": { $each: clean(hit.paths, 10) },
      },
    };
    // $push and $addToSet can't touch the same path; events are pushed in a second update.
    const updated = await Incident.findOneAndUpdate({ _id: active._id, openKey: dedupeKey }, update, { new: true });
    if (!updated) return null;
    const after = await Incident.findByIdAndUpdate(
      updated._id,
      { $push: { events: { $each: fresh.map((e) => e._id).reverse(), $slice: -SAMPLE }, ...(timeline.length ? { timeline: { $each: timeline } } : {}) } },
      { new: true }
    );
    if (escalate || reopened) await alertIncident(after, escalate ? "escalated" : "re-opened");
    return { incident: after, created: false };
  }

  // A recent "false positive" verdict on the same rule + entity suppresses it for 7 days.
  const recent = await Incident.findOne({ dedupeKey }).sort({ createdAt: -1 }).lean();
  if (recent?.status === "false_positive" && recent.resolvedAt && now - recent.resolvedAt < 7 * 86400000) return null;

  const evidence = { ...hit.filter, createdAt: { $gte: since, $lte: now } };
  const [count, sample] = await Promise.all([SecurityEvent.countDocuments(evidence), SecurityEvent.find(evidence).sort({ createdAt: -1 }).limit(SAMPLE).select("_id createdAt").lean()]);
  if (!count) return null;
  const recurrence = recent ? ` Recurrence of ${recent.number}.` : "";
  try {
    const incident = await Incident.create({
      number: await nextIncidentNumber(),
      title: hit.title.slice(0, 200),
      summary: `${hit.summary}.${recurrence}`.slice(0, 500),
      detection: rule.id,
      severity,
      dedupeKey,
      openKey: dedupeKey,
      techniques,
      tactics: tacticsOf(techniques),
      entities: { ips: clean(hit.ips), emails: clean(hit.emails), users: objectIds(hit.users), paths: clean(hit.paths, 10) },
      eventCount: count,
      events: sample.map((e) => e._id).reverse(),
      firstSeen: hit.first ?? sample.at(-1).createdAt,
      lastSeen: sample[0].createdAt,
      timeline: [{ kind: "created", text: `Detected by “${rule.title}”: ${hit.summary}` }],
    });
    await alertIncident(incident);
    return { incident, created: true };
  } catch (err) {
    // Another run opened it a moment ago; the next run adds to it.
    if (err?.code === 11000) return null;
    throw err;
  }
}

let running = null;

// Runs every enabled detection once. Safe to call concurrently (one run at a time per process) and
// from several processes (incidents are unique per active rule + entity).
async function runDetections({ now = new Date(), only } = {}) {
  if (running) return running;
  running = (async () => {
    const started = Date.now();
    const config = await detectionConfig();
    const out = { created: 0, updated: 0, hits: 0, rules: {} };
    for (const rule of DETECTIONS) {
      if (only && rule.id !== only) continue;
      const { enabled, threshold } = effective(rule, config);
      if (!enabled) continue;
      const since = new Date(now - rule.windowMinutes * 60000);
      try {
        const hits = await rule.find(since, threshold);
        out.rules[rule.id] = hits.length;
        out.hits += hits.length;
        for (const hit of hits) {
          const r = await upsertIncident(rule, hit, { since, now });
          if (r?.created) out.created += 1;
          else if (r) out.updated += 1;
        }
      } catch (err) {
        logger.error({ rule: rule.id, err: err.message }, "Detection failed");
        out.rules[rule.id] = `error: ${err.message}`.slice(0, 200);
      }
    }
    out.durationMs = Date.now() - started;
    await DetectionRun.create({ at: now, ...out }).catch(() => {});
    return out;
  })().finally(() => {
    running = null;
  });
  return running;
}

module.exports = {
  TACTICS,
  TECHNIQUES,
  EVENT_TECHNIQUES,
  DETECTIONS,
  DETECTION_BY_ID,
  SEVERITY_RANK,
  tacticsOf,
  detectionConfig,
  effective,
  updateDetection,
  nextIncidentNumber,
  alertIncident,
  upsertIncident,
  runDetections,
};
