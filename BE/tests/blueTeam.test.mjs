import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import request from "supertest";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerUser, registerAs, bearer } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { SecurityEvent, IpRule } = require("../Models/Security.js");
const { Incident, DetectionRun } = require("../Models/Incident.js");
const { User } = require("../Models/User.js");
const { Notification } = require("../Models/Notification.js");
const security = require("../Services/security.js");
const detections = require("../Services/detections.js");
const { flushAudit } = require("../Services/audit.js");
const { drainMailQueue } = require("../Services/mailQueue.js");

const CRON_SECRET = "cron-secret-for-tests-0123456789";
// One proxy hop so requests can pose as other clients; header-less requests are loopback (the admin).
const app = buildApp({ TRUST_PROXY_HOPS: "1", CRON_SECRET });
const from = (ip) => ({ "X-Forwarded-For": ip });

let admin;
let h;
beforeAll(async () => {
  await startDb();
  await Promise.all([Incident, SecurityEvent, IpRule].map((m) => m.syncIndexes()));
});
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  security.resetSecurityState();
  admin = await registerAs(app, "admin");
  h = bearer(admin.accessToken);
  await settle();
});

async function settle() {
  await security.flushSecurity();
  await flushAudit();
  await drainMailQueue();
}

// A raw security event `minutesAgo` in the past.
function ev(type, fields = {}, minutesAgo = 1) {
  return SecurityEvent.create({ type, severity: "medium", expiresAt: new Date(Date.now() + 86400000), ...fields, createdAt: new Date(Date.now() - minutesAgo * 60000) });
}
const many = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const detect = () => request(app).post("/api/cron/security-detect").set("x-cron-secret", CRON_SECRET);
const get = (path) => request(app).get(`/api/admin/security${path}`).set(h);
const send = (method, path, body) => request(app)[method](`/api/admin/security${path}`).set(h).send(body);

describe("detections → incidents", () => {
  it("turns real failed sign-ins across many accounts into one credential-stuffing incident and updates it", async () => {
    for (let i = 0; i < 6; i += 1) {
      await request(app).post("/api/auth/login").set(from("203.0.113.50")).send({ email: `victim${i}@example.com`, password: "Wrong-pass-1" });
    }
    await settle();
    expect((await request(app).post("/api/cron/security-detect")).status).toBe(401);
    const run = await detect();
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ created: 1 });

    const inc = await Incident.findOne({ detection: "credential-stuffing" });
    expect(inc).toMatchObject({ severity: "high", status: "open", eventCount: 6, techniques: ["T1110.004"], tactics: ["TA0006"] });
    expect(inc.number).toMatch(/^INC-\d{6}$/);
    expect(inc.entities.ips).toEqual(["203.0.113.50"]);
    expect(inc.entities.emails).toHaveLength(6);
    await settle();
    expect(await Notification.countDocuments({ user: admin.user.id, type: "security", title: new RegExp(inc.number) })).toBe(1);

    // Nothing new → nothing changes; more failures → the same incident grows.
    expect((await detect()).body).toMatchObject({ created: 0, updated: 0 });
    await request(app).post("/api/auth/login").set(from("203.0.113.50")).send({ email: "victim9@example.com", password: "Wrong-pass-1" });
    await settle();
    expect((await detect()).body).toMatchObject({ created: 0, updated: 1 });
    expect(await Incident.countDocuments({ detection: "credential-stuffing" })).toBe(1);
    expect((await Incident.findById(inc._id)).eventCount).toBe(7);
    expect(await DetectionRun.countDocuments()).toBe(3);
  });

  it("covers brute force (distributed = critical), takeover, session hijack and OTP guessing", async () => {
    await many(12, (i) => ev("auth.login_failed", { email: "ceo@example.com", ip: `198.51.100.${i + 1}` }));
    await many(6, () => ev("auth.login_failed", { email: "ana@example.com", ip: "203.0.113.7" }, 5));
    const ana = await User.findOne({ email: admin.email });
    await ev("auth.login", { email: "ana@example.com", ip: "203.0.113.7", user: ana._id, severity: "info" }, 2);
    await ev("auth.token_reuse", { user: ana._id, ip: "203.0.113.9", severity: "critical" });
    await ev("auth.otp_locked", { email: "otp@example.com", ip: "203.0.113.11", severity: "high" });
    await detect();

    const brute = await Incident.findOne({ detection: "brute-force", dedupeKey: "brute-force:email:ceo@example.com" });
    expect(brute).toMatchObject({ severity: "critical", title: "Distributed brute force on ceo@example.com" });
    expect(brute.techniques).toEqual(expect.arrayContaining(["T1110.001", "T1110.003"]));
    expect(await Incident.findOne({ detection: "account-takeover" })).toMatchObject({ severity: "critical", title: "Possible account takeover: ana@example.com" });
    expect(await Incident.findOne({ detection: "session-hijack" })).toMatchObject({ severity: "critical", techniques: ["T1539"] });
    expect(await Incident.findOne({ detection: "otp-abuse" })).toMatchObject({ severity: "medium" });
  });

  it("covers web attacks, campaigns, recon, admin probing, floods and privileged sign-ins from new IPs", async () => {
    await ev("threat.sqli", { ip: "203.0.113.20", path: "/api/products", details: { rule: "sqli-union" } });
    await ev("threat.xss", { ip: "203.0.113.20", path: "/api/products", details: { rule: "xss-script" } });
    await ev("threat.cmdi", { ip: "203.0.113.20", path: "/api/search", details: { rule: "cmdi-chain" } });
    await many(5, (i) => ev("threat.sqli", { ip: `192.0.2.${i + 1}`, path: "/api/login", details: { rule: "sqli-tautology" } }));
    await ev("threat.scanner", { ip: "203.0.113.30", path: "/" });
    const customer = await registerUser(app);
    await many(3, () => ev("access.denied", { user: customer.user.id, ip: "203.0.113.40", path: "/api/admin/users", severity: "high" }));
    await many(5, () => ev("rate.limited", { ip: "203.0.113.60", path: "/api/products" }));
    const staff = await registerAs(app, "staff");
    await ev("auth.login", { user: staff.user.id, ip: "203.0.113.70", severity: "info" }, 3 * 24 * 60);
    await ev("auth.login", { user: staff.user.id, ip: "203.0.113.71", severity: "info", country: "RU" });
    await settle();
    await detect();

    const web = await Incident.findOne({ detection: "web-exploitation", "entities.ips": "203.0.113.20" });
    expect(web.severity).toBe("critical");
    expect(web.techniques).toEqual(expect.arrayContaining(["T1190", "T1059"]));
    expect(web.entities.paths).toEqual(expect.arrayContaining(["/api/products", "/api/search"]));
    expect((await Incident.findOne({ detection: "distributed-attack" })).entities.ips).toHaveLength(5);
    expect(await Incident.findOne({ detection: "recon-scan" })).toMatchObject({ title: "Vulnerability scanner from 203.0.113.30" });
    expect(await Incident.findOne({ detection: "privilege-probe" })).toMatchObject({ severity: "high" });
    expect(await Incident.findOne({ detection: "request-flood" })).toMatchObject({ severity: "medium" });
    const fresh = await Incident.findOne({ detection: "privileged-new-ip" });
    expect(fresh.entities.ips).toEqual(["203.0.113.71"]);
    expect(fresh.summary).toMatch(/RU/);
  });

  it("respects disabled detections and threshold overrides", async () => {
    await many(6, (i) => ev("auth.login_failed", { email: `u${i}@example.com`, ip: "203.0.113.80" }));
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    expect((await request(app).patch("/api/admin/security/detections/credential-stuffing").set(staff).send({ enabled: false })).status).toBe(403);
    expect((await send("patch", "/detections/credential-stuffing", { enabled: false })).body.detection).toMatchObject({ enabled: false, threshold: 5 });
    expect((await send("patch", "/detections/nope", { enabled: false })).status).toBe(404);
    await detect();
    expect(await Incident.countDocuments()).toBe(0);

    await send("patch", "/detections/credential-stuffing", { enabled: true, threshold: 10 });
    await detect();
    expect(await Incident.countDocuments()).toBe(0);
    await send("patch", "/detections/credential-stuffing", { threshold: 6 });
    const run = await send("post", "/detections/run");
    expect(run.body.result.created).toBe(1);

    const list = await get("/detections");
    const cs = list.body.detections.find((d) => d.id === "credential-stuffing");
    expect(cs).toMatchObject({ enabled: true, threshold: 6, defaultThreshold: 5, stats: { total: 1, active: 1 } });
    expect(cs.techniques[0]).toEqual({ id: "T1110.004", name: "Brute Force: Credential Stuffing" });
    expect(list.body.runs.length).toBeGreaterThan(0);
  });
});

describe("incident handling", () => {
  async function stuffingIncident(ip = "203.0.113.90") {
    await many(5, (i) => ev("auth.login_failed", { email: `t${i}@example.com`, ip }));
    await detections.runDetections();
    return Incident.findOne({ "entities.ips": ip });
  }

  it("triages, assigns, annotates and closes; a false positive suppresses re-detection", async () => {
    const inc = await stuffingIncident();
    const list = await get("/incidents?status=active");
    expect(list.body.incidents.map((i) => i.number)).toEqual([inc.number]);
    expect(list.body.analysts.map((a) => a.email)).toContain(admin.email);

    const triaged = await send("patch", `/incidents/${inc._id}`, { status: "investigating", assignee: admin.user.id });
    expect(triaged.body.incident).toMatchObject({ status: "investigating", assignee: admin.user.id });
    expect(triaged.body.incident.acknowledgedAt).toBeTruthy();
    const customer = await registerUser(app);
    expect((await send("patch", `/incidents/${inc._id}`, { assignee: customer.user.id })).status).toBe(400);
    await send("post", `/incidents/${inc._id}/notes`, { text: "Same ASN as last week's spam." });

    expect((await send("patch", `/incidents/${inc._id}`, { status: "false_positive" })).status).toBe(400);
    const closed = await send("patch", `/incidents/${inc._id}`, { status: "false_positive", resolution: "Our own load test." });
    expect(closed.body.incident).toMatchObject({ status: "false_positive", resolution: "Our own load test." });
    expect(closed.body.incident.timeline.map((t) => t.kind)).toEqual(["created", "status", "assign", "note", "status"]);

    const detail = await get(`/incidents/${inc._id}`);
    expect(detail.body.incident.detectionInfo.title).toBe("Credential stuffing");
    expect(detail.body.incident.techniqueInfo[0]).toMatchObject({ id: "T1110.004", tactic: "Credential Access" });
    expect(detail.body.incident.events).toHaveLength(5);
    expect(detail.body.incident.ips[0]).toMatchObject({ ip: "203.0.113.90", blocked: false, scope: "public" });

    // Suppressed for 7 days after a false-positive verdict.
    await ev("auth.login_failed", { email: "t9@example.com", ip: "203.0.113.90" });
    await detections.runDetections();
    expect(await Incident.countDocuments()).toBe(1);
    await settle();
  });

  it("opens a new incident (marked as a recurrence) after a real one is resolved", async () => {
    const inc = await stuffingIncident();
    await send("patch", `/incidents/${inc._id}`, { status: "resolved", resolution: "Blocked at Cloudflare." });
    await many(5, (i) => ev("auth.login_failed", { email: `r${i}@example.com`, ip: "203.0.113.90" }, 0));
    await detections.runDetections();
    const next = await Incident.findOne({ _id: { $ne: inc._id } });
    expect(next.summary).toMatch(new RegExp(`Recurrence of ${inc.number}`));
    // The old one can't be re-opened while the new one is active.
    expect((await send("patch", `/incidents/${inc._id}`, { status: "open" })).status).toBe(409);
  });

  it("blocks the incident's IPs (containing it), and re-opens if the activity continues", async () => {
    const inc = await stuffingIncident("203.0.113.91");
    const res = await send("post", `/incidents/${inc._id}/actions`, { action: "block_ips", hours: 24 });
    expect(res.status).toBe(200);
    expect(res.body.result.done).toEqual(["203.0.113.91"]);
    expect(res.body.incident).toMatchObject({ status: "contained" });
    expect(res.body.incident.containedAt).toBeTruthy();
    expect(res.body.incident.ips[0].blocked).toBe(true);
    const rule = await IpRule.findOne({ target: "203.0.113.91" });
    expect(rule.reason).toMatch(inc.number);
    expect(rule.expiresAt).toBeInstanceOf(Date);
    expect((await request(app).get("/api/products").set(from("203.0.113.91"))).status).toBe(403);
    expect((await send("post", `/incidents/${inc._id}/actions`, { action: "sign_out_users" })).status).toBe(409);

    // New evidence after containment (e.g. via another route) puts it back under investigation.
    await ev("auth.login_failed", { email: "late@example.com", ip: "203.0.113.91" }, 0);
    await detections.runDetections();
    const again = await Incident.findById(inc._id);
    expect(again.status).toBe("investigating");
    expect(again.timeline.at(-1).text).toMatch(/Activity continued after containment/);
    await settle();
  });

  it("signs out and suspends linked accounts, never the acting admin", async () => {
    const victim = await registerUser(app);
    await ev("auth.token_reuse", { user: victim.user.id, ip: "203.0.113.92", severity: "critical" });
    await detections.runDetections();
    const inc = await Incident.findOne({ detection: "session-hijack" });

    const out = await send("post", `/incidents/${inc._id}/actions`, { action: "sign_out_users" });
    expect(out.body.result.done).toEqual([victim.email]);
    expect((await request(app).get("/api/me").set(bearer(victim.accessToken))).status).toBe(401);

    const suspended = await send("post", `/incidents/${inc._id}/actions`, { action: "suspend_users" });
    expect(suspended.body.result.done).toEqual([victim.email]);
    expect(suspended.body.incident.users[0].status).toBe("blocked");
    expect((await request(app).post("/api/auth/login").send({ email: victim.email, password: victim.password })).status).toBe(403);

    // An analyst-raised case about the admin themself: the action skips them.
    const manual = await send("post", "/incidents", { title: "Phishing report", severity: "medium", emails: [admin.email], ips: ["203.0.113.93"] });
    expect(manual.status).toBe(201);
    expect(manual.body.incident).toMatchObject({ detection: "manual", status: "investigating", assignee: admin.user.id });
    const self = await send("post", `/incidents/${manual.body.incident.id}/actions`, { action: "suspend_users" });
    expect(self.body.result).toEqual({ done: [], skipped: ["you"] });
    expect((await send("post", "/incidents", { title: "x", severity: "low", ips: ["10.0.0.0/8"] })).status).toBe(400);
    await settle();
  });
});

describe("SOC overview, posture and threat intel", () => {
  it("is admin-only", async () => {
    const staff = bearer((await registerAs(app, "staff")).accessToken);
    for (const path of ["/soc", "/incidents", "/detections", "/posture", "/iocs"]) {
      expect((await request(app).get(`/api/admin/security${path}`).set(staff)).status).toBe(403);
    }
  });

  it("reports threat level, ATT&CK coverage, heatmap, endpoints and response times", async () => {
    await ev("threat.sqli", { ip: "203.0.113.20", path: "/api/products", details: { rule: "sqli-union" }, country: "CN" });
    await ev("threat.xss", { ip: "203.0.113.20", path: "/api/products", details: { rule: "xss-script" }, country: "CN" });
    await ev("threat.cmdi", { ip: "203.0.113.20", path: "/api/search", details: { rule: "cmdi-chain" }, country: "CN" });
    await many(3, () => ev("auth.login_failed", { email: "x@example.com", ip: "203.0.113.21" }));
    await detections.runDetections();
    const inc = await Incident.findOne();
    vi.useFakeTimers({ now: Date.now() + 10 * 60000, toFake: ["Date"] });
    await send("patch", `/incidents/${inc._id}`, { status: "investigating" });
    vi.useRealTimers();

    const res = await get("/soc?hours=24");
    expect(res.status).toBe(200);
    expect(res.body.threat).toMatchObject({ level: "severe" });
    expect(res.body.incidents).toMatchObject({ openTotal: 1, createdInRange: 1 });
    expect(res.body.incidents.mttaMinutes).toBeGreaterThanOrEqual(9);
    expect(res.body.totals).toMatchObject({ threats: 3, failedLogins: 3 });
    const initial = res.body.attack.find((t) => t.id === "TA0001");
    expect(initial.techniques.find((t) => t.id === "T1190")).toMatchObject({ events: 3, incidents: 1 });
    expect(initial.techniques.find((t) => t.id === "T1190").detections).toContain("web-exploitation");
    expect(res.body.heatmap).toHaveLength(7);
    expect(res.body.heatmap.flat().reduce((a, b) => a + b, 0)).toBe(6);
    expect(res.body.endpoints[0]).toMatchObject({ path: "/api/products", events: 2, ips: 1 });
    expect(res.body.countries[0]).toMatchObject({ country: "CN", events: 3 });
    expect(res.body.auth).toMatchObject({ failed: 3, attackingIps: 1 });
    expect(res.body.pipeline.lastRunAt).toBeTruthy();
    expect((await get("/soc?hours=5")).status).toBe(400);
  });

  it("scores the security posture from live settings", async () => {
    let res = await get("/posture");
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.checks.map((c) => [c.id, c]));
    expect(byId.pipeline.status).toBe("fail");
    expect(byId.autoblock.status).toBe("pass");
    expect(byId.env.status).toBe("info");
    const before = res.body.score;

    await detections.runDetections();
    await request(app).put("/api/admin/security/settings").set(h).send({ autoBlock: false });
    await send("patch", "/detections/recon-scan", { enabled: false });
    res = await get("/posture");
    const after = Object.fromEntries(res.body.checks.map((c) => [c.id, c]));
    expect(after.pipeline.status).toBe("pass");
    expect(after.autoblock.status).toBe("fail");
    expect(after.detections).toMatchObject({ status: "warn" });
    expect(after.detections.detail).toMatch(/Reconnaissance scan/);
    expect(res.body.grade).toMatch(/^[A-F]$/);
    expect(res.body.score).not.toBe(before);
  });

  it("exports attacker IPs (never private or allow-listed) as JSON, CSV and a plain blocklist", async () => {
    await ev("threat.sqli", { ip: "203.0.113.20", severity: "high", details: { rule: "sqli-union" } });
    await ev("threat.sqli", { ip: "10.1.2.3", severity: "high", details: { rule: "sqli-union" } });
    await ev("threat.sqli", { ip: "198.51.100.77", severity: "high", details: { rule: "sqli-union" } });
    await IpRule.create({ kind: "allow", target: "198.51.100.77" });
    await IpRule.create({ kind: "block", target: "192.0.2.200", source: "auto" });
    await security.reloadRules();

    const json = await get("/iocs?days=7");
    expect(json.body.indicators.map((i) => i.ip).sort()).toEqual(["192.0.2.200", "203.0.113.20"]);
    expect(json.body.indicators.find((i) => i.ip === "192.0.2.200").sources).toEqual(["auto-block"]);
    const txt = await get("/iocs?format=txt");
    expect(txt.headers["content-type"]).toMatch(/text\/plain/);
    expect(txt.text.split("\n").filter((l) => l && !l.startsWith("#")).sort()).toEqual(["192.0.2.200", "203.0.113.20"]);
    const csv = await get("/iocs?format=csv");
    expect(csv.text.replace(/^\uFEFF/, "").split(/\r?\n/)[0]).toBe("indicator,type,sources,events,first_seen,last_seen,country,event_types,incidents,mitre");
  });
});
