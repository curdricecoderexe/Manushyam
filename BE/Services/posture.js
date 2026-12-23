const { User } = require("../Models/User");
const { IpRule } = require("../Models/Security");
const { Incident, DetectionRun } = require("../Models/Incident");
const { WebhookEvent } = require("../Models/Order");
const security = require("./security");
const { DETECTIONS, detectionConfig, effective } = require("./detections");
const { getEnv } = require("../Config/runtime");

// Security posture: live configuration and hygiene checks with a weighted score. Each check is
// { id, area, title, status: pass|warn|fail|info, detail, fix?, weight }. "info" checks don't count.
const WEIGHT = { critical: 5, high: 3, medium: 2, low: 1 };
const POINTS = { pass: 1, warn: 0.5, fail: 0 };

async function postureReport(now = new Date()) {
  const env = getEnv();
  const prod = Boolean(env.isProd);
  const checks = [];
  const add = (c) => checks.push({ weight: WEIGHT[c.impact ?? "medium"], ...c });

  // --- Platform -----------------------------------------------------------------------------
  add({ id: "env", area: "Platform", title: "Production mode", impact: "high", status: prod ? "pass" : "info", detail: prod ? "NODE_ENV=production: HSTS, strict env validation and secure cookies are on." : `Running as ${env.NODE_ENV} — production-only checks are skipped.` });
  if (prod) {
    const plain = (env.corsOrigins ?? []).filter((o) => !o.startsWith("https://"));
    add({ id: "https", area: "Platform", title: "HTTPS-only origins", impact: "critical", status: plain.length ? "fail" : "pass", detail: plain.length ? `Non-HTTPS origins allowed: ${plain.join(", ")}` : "Every allowed origin and the storefront URL use HTTPS.", fix: "Set CORS_ORIGINS and APP_URL to https:// URLs." });
    add({ id: "proxy", area: "Platform", title: "Client IPs resolved behind the proxy", impact: "high", status: env.TRUST_PROXY_HOPS >= 1 ? "pass" : "fail", detail: `TRUST_PROXY_HOPS=${env.TRUST_PROXY_HOPS}. Without it every visitor looks like the load balancer and IP blocking can't work.`, fix: "Set TRUST_PROXY_HOPS=1 on Render (2 with Cloudflare in front)." });
  }
  add({ id: "retention", area: "Platform", title: "Security log retention", impact: "medium", status: env.SECURITY_RETENTION_DAYS >= 90 ? "pass" : "warn", detail: `Security events are kept for ${env.SECURITY_RETENTION_DAYS} days.`, fix: "Keep at least 90 days (SECURITY_RETENTION_DAYS) so incidents can be investigated after the fact." });

  // --- Detection & response ---------------------------------------------------------------
  const settings = await security.getSettings();
  add({ id: "autoblock", area: "Detection & response", title: "Automatic IP blocking", impact: "high", status: settings.autoBlock ? (settings.threshold <= 50 ? "pass" : "warn") : "fail", detail: settings.autoBlock ? `On — ${settings.threshold} points in ${settings.windowMinutes} min blocks for ${settings.blockHours ? `${settings.blockHours} h` : "good"}.` : "Off: attackers are only recorded, never stopped automatically.", fix: settings.autoBlock ? "Lower the threshold to 50 or less." : "Turn on auto-block in Security center → Blocklist & settings." });
  add({ id: "scanners", area: "Detection & response", title: "Attack tools refused", impact: "medium", status: settings.blockScanners ? "pass" : "warn", detail: settings.blockScanners ? "Requests from sqlmap, nikto, nuclei and similar are refused." : "Attack-tool user agents are only recorded.", fix: "Turn on “Block attack tools”." });
  add({ id: "alerts", area: "Detection & response", title: "Admin alerting", impact: "high", status: settings.alertAdmins ? "pass" : "fail", detail: settings.alertAdmins ? "High and critical events notify every admin." : "Admins aren't notified of high-risk events.", fix: "Turn on “Alert admins”." });

  const config = await detectionConfig();
  const disabled = DETECTIONS.filter((d) => !effective(d, config).enabled);
  add({ id: "detections", area: "Detection & response", title: "Detection coverage", impact: "high", status: disabled.length === 0 ? "pass" : disabled.length <= 2 ? "warn" : "fail", detail: disabled.length ? `${disabled.length} of ${DETECTIONS.length} detections are off: ${disabled.map((d) => d.title).join(", ")}.` : `All ${DETECTIONS.length} detections are on.`, fix: "Turn detections back on in Blue team ops → Detections." });

  const lastRun = await DetectionRun.findOne().sort({ at: -1 }).lean();
  const stale = !lastRun || now - lastRun.at > 15 * 60000;
  add({ id: "pipeline", area: "Detection & response", title: "Detection pipeline running", impact: "critical", status: stale ? (env.CRON_SECRET ? "fail" : "warn") : "pass", detail: lastRun ? `Last run ${Math.round((now - lastRun.at) / 60000)} min ago (${lastRun.durationMs} ms).` : "Detections have never run.", fix: env.CRON_SECRET ? "Schedule POST /api/cron/security-detect every 5 minutes (header x-cron-secret)." : "Set CRON_SECRET and schedule POST /api/cron/security-detect every 5 minutes." });

  const untriaged = await Incident.countDocuments({ status: "open", severity: { $in: ["high", "critical"] }, createdAt: { $lt: new Date(now - 3600000) } });
  add({ id: "triage", area: "Detection & response", title: "High-severity incidents triaged within an hour", impact: "critical", status: untriaged ? "fail" : "pass", detail: untriaged ? `${untriaged} high/critical incident${untriaged === 1 ? " has" : "s have"} been open and unacknowledged for over an hour.` : "No high-severity incident is waiting for triage.", fix: "Open Blue team ops → Incidents and move them to Investigating." });

  // --- Identity & access ------------------------------------------------------------------
  const privileged = await User.find({ role: { $in: ["admin", "staff"] }, isActive: true, deletedAt: { $exists: false } }).select("email role lastLoginAt").lean();
  const adminCount = privileged.filter((u) => u.role === "admin").length;
  add({ id: "admins", area: "Identity & access", title: "Few admin accounts", impact: "high", status: adminCount === 0 ? "fail" : adminCount <= 3 ? "pass" : "warn", detail: `${adminCount} active admin${adminCount === 1 ? "" : "s"}, ${privileged.length - adminCount} staff.`, fix: "Keep admin rights to 3 people or fewer; give everyone else the staff role." });
  const dormant = privileged.filter((u) => !u.lastLoginAt || now - u.lastLoginAt > 90 * 86400000);
  add({ id: "dormant", area: "Identity & access", title: "No dormant privileged accounts", impact: "medium", status: dormant.length ? "warn" : "pass", detail: dormant.length ? `Not signed in for 90+ days: ${dormant.slice(0, 5).map((u) => u.email).join(", ")}${dormant.length > 5 ? "…" : ""}` : "Every staff/admin account has been used in the last 90 days.", fix: "Deactivate or demote accounts nobody uses." });
  const securitySettings = await security.getSettings().catch(() => ({ customerLoginOtp: env.CUSTOMER_LOGIN_OTP }));
  add({ id: "otp", area: "Identity & access", title: "Customer sign-in codes", impact: "low", status: "info", detail: securitySettings.customerLoginOtp ? "Customers confirm sign-in with an emailed code." : "Customers sign in with a password only.", fix: "Toggle in Admin → Security → Blocklist & settings." });

  const wide = await IpRule.countDocuments({ kind: "allow", target: { $regex: /\/(\d|1[0-5])$/ } });
  add({ id: "allowlist", area: "Identity & access", title: "Narrow allow-list", impact: "medium", status: wide ? "warn" : "pass", detail: wide ? `${wide} allow rule${wide === 1 ? " covers" : "s cover"} a /15 or wider range — those addresses can never be auto-blocked.` : "No very wide ranges are exempt from blocking.", fix: "Allow-list single addresses or small office ranges only." });

  // --- Integrations -----------------------------------------------------------------------
  if (env.RAZORPAY_KEY_ID) {
    add({ id: "rzp-account", area: "Integrations", title: "Razorpay webhooks pinned to your account", impact: "medium", status: env.RAZORPAY_ACCOUNT_ID ? "pass" : "warn", detail: env.RAZORPAY_ACCOUNT_ID ? "Webhooks for other Razorpay accounts are ignored." : "RAZORPAY_ACCOUNT_ID isn't set.", fix: "Set RAZORPAY_ACCOUNT_ID (acc_…)." });
  }
  const failing = await WebhookEvent.countDocuments({ status: "failed" });
  add({ id: "webhooks", area: "Integrations", title: "Webhooks applied", impact: "medium", status: failing ? "warn" : "pass", detail: failing ? `${failing} webhook event${failing === 1 ? " is" : "s are"} failing.` : "No failing webhook events.", fix: "Check Admin → Payments & webhooks." });

  const scored = checks.filter((c) => c.status !== "info");
  const total = scored.reduce((s, c) => s + c.weight, 0);
  const got = scored.reduce((s, c) => s + c.weight * POINTS[c.status], 0);
  const score = total ? Math.round((got / total) * 100) : 100;
  return {
    score,
    grade: score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 40 ? "D" : "F",
    counts: { pass: checks.filter((c) => c.status === "pass").length, warn: checks.filter((c) => c.status === "warn").length, fail: checks.filter((c) => c.status === "fail").length },
    checks: checks.map(({ weight, impact, ...c }) => ({ ...c, impact: impact ?? "medium" })),
    checkedAt: now,
  };
}

module.exports = { postureReport };
