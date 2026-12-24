const net = require("net");
const dns = require("dns").promises;
const { SecurityEvent, IpRule, SecuritySettings } = require("../Models/Security");
const { User } = require("../Models/User");
const { notify } = require("./notifications");
const { emit, ADMIN_ROOM } = require("./realtime");
const { getEnv } = require("../Config/runtime");
const { logger } = require("../Utils/logger");

// Blue-team monitoring: records security events, scores each IP, blocks IPs (manually or automatically)
// and inspects requests for attack-shaped input. Scores and caches are per process (in memory); the
// rules and events themselves live in MongoDB, so every instance enforces the same blocklist.

const SEVERITY_SCORE = { info: 0, low: 1, medium: 3, high: 10, critical: 25 };
const SEVERITY_RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };
const CACHE_MS = 30 * 1000;

// --- IP helpers -------------------------------------------------------------------------------

// "::ffff:1.2.3.4" → "1.2.3.4" so v4 clients behind a dual-stack socket match v4 rules.
function normalizeIp(ip) {
  if (!ip) return "";
  const s = String(ip).trim();
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  return (mapped ? mapped[1] : s).toLowerCase();
}

// Accepts "1.2.3.4", "2001:db8::1", "10.0.0.0/8", "2001:db8::/32". Returns { target, type, address, prefix } or null.
function parseTarget(input) {
  const [rawAddress, rawPrefix, extra] = String(input ?? "").trim().split("/");
  if (extra !== undefined) return null;
  const address = normalizeIp(rawAddress);
  const version = net.isIP(address);
  if (!version) return null;
  const type = version === 4 ? "ipv4" : "ipv6";
  if (rawPrefix === undefined) return { target: address, type, address, prefix: null };
  if (!/^\d{1,3}$/.test(rawPrefix)) return null;
  const prefix = Number(rawPrefix);
  const max = version === 4 ? 32 : 128;
  if (prefix < 1 || prefix > max) return null;
  if (prefix === max) return { target: address, type, address, prefix: null };
  return { target: `${address}/${prefix}`, type, address, prefix };
}

const RESERVED = new net.BlockList();
for (const [a, p] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16], ["100.64.0.0", 10]]) RESERVED.addSubnet(a, p, "ipv4");
for (const [a, p] of [["fc00::", 7], ["fe80::", 10]]) RESERVED.addSubnet(a, p, "ipv6");
const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

function classifyIp(ip) {
  const address = normalizeIp(ip);
  const version = net.isIP(address);
  if (!version) return { version: null, scope: "unknown" };
  const type = version === 4 ? "ipv4" : "ipv6";
  const scope = LOOPBACK.check(address, type) ? "loopback" : RESERVED.check(address, type) ? "private" : "public";
  return { version: `IPv${version}`, scope };
}

function matches(rule, ip) {
  const version = net.isIP(ip);
  if (!version) return false;
  const type = version === 4 ? "ipv4" : "ipv6";
  if (rule.type !== type) return false;
  if (rule.prefix === null) return rule.address === ip;
  if (!rule.list) {
    rule.list = new net.BlockList();
    rule.list.addSubnet(rule.address, rule.prefix, type);
  }
  return rule.list.check(ip, type);
}

// True when a parsed rule target (single address or range) includes the address.
function covers(parsed, ip) {
  return matches({ ...parsed }, normalizeIp(ip));
}

// Country code set by the CDN/proxy in front of the API, when there is one (only trusted behind a proxy).
function countryOf(req) {
  if (!req?.app?.get("trust proxy")) return undefined;
  const raw = req.get("cf-ipcountry") || req.get("x-vercel-ip-country") || req.get("x-country-code");
  return raw && /^[A-Z]{2}$/i.test(raw) && raw.toUpperCase() !== "XX" ? raw.toUpperCase() : undefined;
}

// --- Rules and settings cache -----------------------------------------------------------------

let rulesCache = { at: 0, block: [], allow: [] };
let rulesLoading = null;
let settingsCache = { at: 0, value: null };

async function loadRules() {
  const now = new Date();
  const docs = await IpRule.find({ $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }] }).lean();
  const next = { at: Date.now(), block: [], allow: [] };
  for (const d of docs) {
    const parsed = parseTarget(d.target);
    if (parsed) next[d.kind].push({ ...parsed, id: String(d._id), expiresAt: d.expiresAt ?? null });
  }
  rulesCache = next;
  return next;
}

async function getRules() {
  if (Date.now() - rulesCache.at < CACHE_MS) return rulesCache;
  rulesLoading ??= loadRules().finally(() => (rulesLoading = null));
  // The first load waits; later refreshes keep serving the previous list while they run.
  if (rulesCache.at === 0) return rulesLoading;
  return rulesCache;
}

function reloadRules() {
  rulesCache = { ...rulesCache, at: 0 };
  return loadRules();
}

async function getSettings() {
  if (settingsCache.value && Date.now() - settingsCache.at < CACHE_MS) return settingsCache.value;
  const doc = (await SecuritySettings.findById("security")) ?? new SecuritySettings({ _id: "security" });
  settingsCache = { at: Date.now(), value: doc.toAdmin() };
  return settingsCache.value;
}

async function updateSettings(patch) {
  const doc = await SecuritySettings.findByIdAndUpdate("security", { $set: patch }, { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true });
  settingsCache = { at: Date.now(), value: doc.toAdmin() };
  return settingsCache.value;
}

// Called once at server boot, from server.js. Writes the initial SecuritySettings doc when it doesn't
// exist yet, seeding customerLoginOtp from env CUSTOMER_LOGIN_OTP so existing deployments carry their
// current behaviour forward. After that first boot, admins toggle it from Admin → Security.
async function seedSettingsFromEnv(env) {
  await SecuritySettings.updateOne(
    { _id: "security" },
    { $setOnInsert: { customerLoginOtp: env?.CUSTOMER_LOGIN_OTP ?? true } },
    { upsert: true, setDefaultsOnInsert: true }
  );
  settingsCache = { at: 0, value: null };
}

const live = (rule) => !rule.expiresAt || new Date(rule.expiresAt) > new Date();

async function findRule(kind, ip) {
  const address = normalizeIp(ip);
  const rules = await getRules();
  return rules[kind].find((r) => live(r) && matches(r, address)) ?? null;
}

// --- Scores -----------------------------------------------------------------------------------

const scores = new Map(); // ip → { score, start }
const throttled = new Map(); // key → expiry ms

function once(key, ms) {
  const now = Date.now();
  if ((throttled.get(key) ?? 0) > now) return false;
  throttled.set(key, now + ms);
  if (throttled.size > 20000) for (const [k, t] of throttled) if (t <= now) throttled.delete(k);
  return true;
}

function currentScore(ip, windowMs) {
  const entry = scores.get(normalizeIp(ip));
  if (!entry || Date.now() - entry.start > windowMs) return 0;
  return entry.score;
}

// Threat scores and automatic blocks are per IPv4 address, and per /64 for IPv6 (one home or phone gets a whole
// /64, so scoring single v6 addresses would let an attacker rotate past the threshold).
function ipv6Prefix64(address) {
  const [head, tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g || "0", 16).toString(16)).join(":")}::/64`;
}

function scoreKey(ip) {
  const address = normalizeIp(ip);
  return net.isIP(address) === 6 ? ipv6Prefix64(address) : address;
}

function addScore(ip, points, windowMs) {
  const now = Date.now();
  let entry = scores.get(ip);
  if (!entry || now - entry.start > windowMs) entry = { score: 0, start: now };
  entry.score += points;
  scores.set(ip, entry);
  if (scores.size > 50000) for (const [k, v] of scores) if (now - v.start > windowMs) scores.delete(k);
  return entry.score;
}

// --- Events -----------------------------------------------------------------------------------

const pending = new Set();
function track(promise) {
  const job = promise.catch((err) => logger.error({ err: err.message }, "Security event write failed")).finally(() => pending.delete(job));
  pending.add(job);
  return job;
}

// Tests wait for events written in the background.
async function flushSecurity() {
  while (pending.size) await Promise.all([...pending]);
}

function retentionDate() {
  const days = getEnv()?.SECURITY_RETENTION_DAYS ?? 180;
  return new Date(Date.now() + days * 86400000);
}

function fromRequest(req) {
  if (!req) return {};
  return {
    ip: normalizeIp(req.ip),
    method: req.method,
    path: (req.originalUrl || req.url || "").split("?")[0].slice(0, 200),
    userAgent: req.get?.("user-agent")?.slice(0, 300),
    country: countryOf(req),
    requestId: req.id,
    user: req.user?.id,
  };
}

// Records an event without delaying the request. `req` fills in ip/path/user-agent/user; fields in `data` win.
//   recordEvent(req, { type: "auth.login_failed", severity: "low", email, details })
function recordEvent(req, data) {
  const base = fromRequest(req);
  const event = { ...base, ...data, ip: normalizeIp(data.ip ?? base.ip) || undefined, expiresAt: retentionDate() };
  return track(saveEvent(event));
}

async function saveEvent(event) {
  const doc = await SecurityEvent.create(event);
  if (SEVERITY_RANK[event.severity] >= SEVERITY_RANK.medium) emit(ADMIN_ROOM, "security:event", doc.toAdmin());
  const settings = await getSettings();
  if (settings.alertAdmins && SEVERITY_RANK[event.severity] >= SEVERITY_RANK.high) alertAdmins(doc);
  if (event.ip && SEVERITY_SCORE[event.severity] > 0 && event.type !== "ip.auto_blocked" && event.type !== "ip.blocked_request") {
    const windowMs = settings.windowMinutes * 60000;
    const key = scoreKey(event.ip);
    const score = addScore(key, SEVERITY_SCORE[event.severity], windowMs);
    if (settings.autoBlock && score >= settings.threshold) await autoBlock(event.ip, key, score, settings, event.type);
  }
  return doc;
}

const LABELS = {
  "auth.locked": "Account locked after repeated failed sign-ins",
  "auth.admin_key_invalid": "Admin sign-in tried with a wrong link",
  "auth.otp_locked": "Verification code locked after repeated wrong codes",
  "auth.token_reuse": "Stolen session token reused — session revoked",
  "ip.auto_blocked": "IP blocked automatically",
  "threat.sqli": "SQL injection attempt",
  "threat.nosqli": "NoSQL injection attempt",
  "threat.xss": "Cross-site scripting attempt",
  "threat.traversal": "Path traversal attempt",
  "threat.cmdi": "Command injection attempt",
  "threat.scanner": "Attack tool detected",
};

function alertAdmins(doc) {
  if (!once(`alert:${doc.type}:${doc.ip ?? doc.user}`, 10 * 60000)) return;
  track(
    User.find({ role: "admin", isActive: true, deletedAt: { $exists: false } })
      .select("_id")
      .limit(50)
      .then((admins) =>
        notify(
          admins.map((a) => a._id),
          {
            type: "security",
            title: LABELS[doc.type] ?? `Security alert: ${doc.type}`,
            body: [doc.ip && `IP ${doc.ip}`, doc.email, doc.path].filter(Boolean).join(" · ").slice(0, 200),
            link: doc.ip ? `/admin/security?tab=ip&ip=${encodeURIComponent(doc.ip)}` : "/admin/security?tab=events",
          }
        )
      )
  );
}

// Automatic blocks escalate: 1 hour the first time, 6 hours the second, then the admin's setting (blockHours,
// 0 = permanent) for repeat offenders within 30 days. Short first blocks keep a false positive, or a shopper
// sharing a mobile carrier's IP with an attacker, from losing the shop for a whole day.
const ESCALATION_HOURS = [1, 6];
const STRIKE_WINDOW_MS = 30 * 86400000;

async function autoBlock(ip, key, score, settings, trigger) {
  const { scope } = classifyIp(ip);
  if (scope === "loopback") return; // never lock the server (or local development) out of itself
  if (await findRule("allow", ip)) return;
  if (await findRule("block", ip)) return;
  const strikes = await SecurityEvent.countDocuments({ type: "ip.auto_blocked", "details.target": key, createdAt: { $gt: new Date(Date.now() - STRIKE_WINDOW_MS) } });
  const step = ESCALATION_HOURS[strikes];
  const hours = step !== undefined && (settings.blockHours === 0 || step < settings.blockHours) ? step : settings.blockHours;
  const expiresAt = hours > 0 ? new Date(Date.now() + hours * 3600000) : undefined;
  try {
    await IpRule.create({ kind: "block", target: key, source: "auto", reason: `Threat score ${score} within ${settings.windowMinutes} min (last: ${trigger})`, expiresAt });
  } catch (err) {
    if (err.code !== 11000) throw err;
  }
  await reloadRules();
  scores.delete(key);
  await saveEvent({ type: "ip.auto_blocked", severity: "critical", ip, details: { score, trigger, hours, target: key, strike: strikes + 1 }, expiresAt: retentionDate() });
}

// --- Middleware -------------------------------------------------------------------------------

const hitBuffer = new Map(); // rule id → count not yet written
function countHit(ruleId) {
  hitBuffer.set(ruleId, (hitBuffer.get(ruleId) ?? 0) + 1);
  if (!once(`hit:${ruleId}`, 15000)) return;
  setTimeout(() => {
    const n = hitBuffer.get(ruleId) ?? 0;
    hitBuffer.delete(ruleId);
    if (n) track(IpRule.updateOne({ _id: ruleId }, { $inc: { hits: n }, $set: { lastHitAt: new Date() } }));
  }, 0).unref?.();
}

function refuse(req, res, code, message) {
  res.set("Cache-Control", "no-store");
  return res.status(403).json({ error: { code, message, requestId: req.id } });
}

// Runs first: refuses every request from a blocked IP (health checks excepted).
async function ipGuard(req, res, next) {
  if (req.path === "/health") return next();
  try {
    const ip = normalizeIp(req.ip);
    const rule = await findRule("block", ip);
    if (!rule) return next();
    if (await findRule("allow", ip)) return next();
    countHit(rule.id);
    if (once(`blocked:${ip}`, 60000)) recordEvent(req, { type: "ip.blocked_request", severity: "low", details: { rule: rule.target } });
    return refuse(req, res, "IP_BLOCKED", "Access from your network has been blocked. Contact support if you think this is a mistake.");
  } catch (err) {
    // Fail open: a database hiccup must not take the shop down.
    logger.error({ err: err.message }, "IP guard failed");
    return next();
  }
}

// Attack signatures. Each is checked against the decoded path, query values and body string values, except
// bodies of the admin API (staff legitimately write HTML) and of browser telemetry (error reports carry stack
// traces such as "at eval (…)", which would otherwise read as attacks and block real shoppers).
const NO_BODY_INSPECTION = /^\/api\/(admin\/|client-errors|analytics\/)/;
const SIGNATURES = [
  { type: "threat.sqli", rule: "sqli-union", rx: /\bunion\b[\s/*()]+(all[\s/*()]+)?select\b/i },
  { type: "threat.sqli", rule: "sqli-tautology", rx: /['"`]\s*(or|and|\|\||&&)\s*['"`(]?\s*\w+\s*['"`]?\s*=\s*['"`]?\s*\w+/i },
  { type: "threat.sqli", rule: "sqli-numeric-tautology", rx: /\b(or|and)\s+\d+\s*=\s*\d+\b/i },
  { type: "threat.sqli", rule: "sqli-stacked", rx: /;\s*(drop|truncate|alter|create|insert|update|delete)\s+(table|database|from|into|schema)\b/i },
  { type: "threat.sqli", rule: "sqli-timing", rx: /\b(sleep|benchmark|pg_sleep)\s*\(\s*\d|\bwaitfor\s+delay\b/i },
  { type: "threat.sqli", rule: "sqli-schema", rx: /\binformation_schema\b|\bsys\.(tables|objects)\b|\bxp_cmdshell\b/i },
  { type: "threat.nosqli", rule: "nosqli-operator", rx: /\{\s*["']?\$(ne|gt|gte|lt|lte|regex|where|nin|in|exists|expr)["']?\s*:/i },
  { type: "threat.nosqli", rule: "nosqli-where", rx: /\$where\b|\bthis\.\w+\s*==|\bsleep\(\d+\)\s*\|\|/i },
  { type: "threat.xss", rule: "xss-script", rx: /<\s*\/?\s*script\b/i },
  { type: "threat.xss", rule: "xss-handler", rx: /<[^>]+\bon(error|load|mouseover|focus|click|toggle|animationstart|pointer\w+)\s*=/i },
  { type: "threat.xss", rule: "xss-uri", rx: /(javascript|vbscript)\s*:|data\s*:\s*text\/html/i },
  { type: "threat.xss", rule: "xss-tags", rx: /<\s*(iframe|object|embed|svg|math|base|meta)\b/i },
  { type: "threat.xss", rule: "xss-dom", rx: /document\.(cookie|domain|write)|window\.location\s*=|\balert\s*\(|\beval\s*\(/i },
  { type: "threat.traversal", rule: "traversal-dots", rx: /(^|[/\\])\.\.([/\\]|$)/ },
  { type: "threat.traversal", rule: "traversal-files", rx: /\/etc\/(passwd|shadow|hosts)|\bwin\.ini\b|\bboot\.ini\b|\/proc\/self\//i },
  { type: "threat.cmdi", rule: "cmdi-chain", rx: /([;&|`]|\$\()\s*(cat|ls|wget|curl|nc|ncat|bash|sh|zsh|powershell|whoami|uname|ping|nslookup|python\d?|perl)\b[^\n]{0,60}([;&|`]|$)/i },
  { type: "threat.cmdi", rule: "cmdi-subshell", rx: /\$\(\s*\w+[^)]*\)|`\s*(id|whoami|uname|cat)\b[^`]*`/i },
  { type: "threat.cmdi", rule: "ssti", rx: /\{\{\s*[\w.]*(constructor|__class__|config|self|request)\b|\$\{\s*jndi:/i },
];

const PROBE_PATH = /^\/(wp-(admin|login|content|includes|config)|xmlrpc\.php|phpmyadmin|pma|myadmin|\.env|\.git|\.svn|\.hg|\.aws|\.ssh|\.htaccess|\.htpasswd|\.ds_store|server-status|cgi-bin|vendor\/phpunit|actuator|telescope|_ignition|solr|jenkins|manager\/html|boaform|hnap1|owa|autodiscover|config\.(json|php|yml)|backup|db\.sql|dump\.sql)/i;
const PROBE_EXT = /\.(php\d?|asp|aspx|jsp|cgi|pl|bak|sql|old|swp|ini|log)$/i;
const SCANNER_UA = /\b(sqlmap|nikto|nmap|masscan|zgrab|acunetix|wpscan|gobuster|dirbuster|dirb|nuclei|havij|w3af|openvas|nessus|arachni|feroxbuster|ffuf|whatweb|jaeles|netsparker|appscan|skipfish|hydra|commix|xsstrike|wfuzz)\b/i;

const SKIP_KEYS = /password|token|secret|otp|code|signature/i;
const MAX_VALUE = 4096;
const MAX_VALUES = 300;

function decode(s) {
  let out = String(s);
  for (let i = 0; i < 2; i += 1) {
    try {
      const next = decodeURIComponent(out.replace(/\+/g, " "));
      if (next === out) break;
      out = next;
    } catch {
      break;
    }
  }
  return out;
}

function collect(value, prefix, out, depth = 0) {
  if (out.length >= MAX_VALUES || depth > 8 || value === null || value === undefined) return;
  if (typeof value === "string") out.push([prefix, value.slice(0, MAX_VALUE)]);
  else if (Array.isArray(value)) value.forEach((v, i) => collect(v, `${prefix}[${i}]`, out, depth + 1));
  else if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (SKIP_KEYS.test(k)) continue;
      collect(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
    }
  }
}

// Returns the first matching signature per type: [{ type, severity, rule, field, sample }].
function inspect(req) {
  const findings = [];
  const path = req.path || "";
  const ua = req.get("user-agent") || "";
  if (SCANNER_UA.test(ua)) findings.push({ type: "threat.scanner", severity: "high", rule: "scanner-ua", field: "user-agent", sample: ua.slice(0, 120) });
  if (PROBE_PATH.test(path) || (PROBE_EXT.test(path) && !path.startsWith("/api/"))) findings.push({ type: "threat.probe", severity: "medium", rule: "probe-path", field: "path", sample: path.slice(0, 120) });

  const values = [["path", decode(req.originalUrl.split("?")[0])]];
  collect(req.query, "query", values);
  if (!NO_BODY_INSPECTION.test(req.originalUrl) && req.body && typeof req.body === "object") collect(req.body, "body", values);

  const seen = new Set();
  for (const [field, raw] of values) {
    const text = field === "path" ? raw : decode(raw);
    for (const sig of SIGNATURES) {
      if (seen.has(sig.type) || !sig.rx.test(text)) continue;
      seen.add(sig.type);
      findings.push({ type: sig.type, severity: "high", rule: sig.rule, field, sample: text.slice(0, 160) });
    }
  }
  return findings;
}

// Runs after the body parser: records attack-shaped requests and refuses them (and known attack tools).
async function threatGuard(req, res, next) {
  if (req.method === "OPTIONS" || req.path === "/health") return next();
  let findings;
  try {
    findings = inspect(req);
  } catch (err) {
    logger.error({ err: err.message }, "Threat inspection failed");
    return next();
  }
  if (!findings.length) return next();
  for (const f of findings) {
    const { type, severity, ...details } = f;
    recordEvent(req, { type, severity, details });
  }
  const settings = await getSettings().catch(() => ({ blockScanners: true }));
  const attack = findings.some((f) => f.severity === "high" && f.type !== "threat.scanner");
  const scanner = findings.some((f) => f.type === "threat.scanner");
  if (attack || (scanner && settings.blockScanners)) {
    return refuse(req, res, "REQUEST_BLOCKED", "This request was blocked by our security filter.");
  }
  return next();
}

// Records denied access to the admin API (someone probing staff screens without the right role).
function accessMonitor(req, res, next) {
  if (!req.originalUrl.startsWith("/api/admin")) return next();
  res.on("finish", () => {
    if (res.statusCode !== 401 && res.statusCode !== 403) return;
    const ip = normalizeIp(req.ip);
    if (!once(`denied:${ip}:${req.user?.id ?? "-"}`, 30000)) return;
    recordEvent(req, { type: "access.denied", severity: req.user ? "high" : "medium", status: res.statusCode, details: { role: req.user?.role ?? "anonymous" } });
  });
  return next();
}

// Called by the rate limiter when a client goes over a limit.
function onRateLimited(req, limiter) {
  const ip = normalizeIp(req.ip);
  if (!once(`rate:${ip}:${limiter}`, 60000)) return;
  recordEvent(req, { type: "rate.limited", severity: limiter === "auth" || limiter === "otp" ? "high" : "medium", status: 429, details: { limiter } });
}

// --- Admin queries ----------------------------------------------------------------------------

async function reverseDns(ip) {
  if (classifyIp(ip).scope !== "public") return [];
  try {
    return await Promise.race([dns.reverse(ip), new Promise((resolve) => setTimeout(() => resolve([]), 1500).unref?.())]);
  } catch {
    return [];
  }
}

function resetSecurityState() {
  scores.clear();
  throttled.clear();
  hitBuffer.clear();
  rulesCache = { at: 0, block: [], allow: [] };
  settingsCache = { at: 0, value: null };
}

module.exports = {
  SEVERITY_RANK,
  normalizeIp,
  parseTarget,
  covers,
  classifyIp,
  countryOf,
  getRules,
  reloadRules,
  findRule,
  getSettings,
  updateSettings,
  seedSettingsFromEnv,
  currentScore,
  recordEvent,
  flushSecurity,
  inspect,
  ipGuard,
  threatGuard,
  accessMonitor,
  onRateLimited,
  reverseDns,
  resetSecurityState,
};
