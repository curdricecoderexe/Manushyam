import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createRequire } from "module";
import { buildApp, startDb, stopDb, clearDb, registerUser, registerAs, bearer, refreshCookie, ORIGIN } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { SecurityEvent, IpRule } = require("../Models/Security.js");
const { User } = require("../Models/User.js");
const security = require("../Services/security.js");
const { flushAudit } = require("../Services/audit.js");
const { AuditLog } = require("../Models/AuditLog.js");
const { Notification } = require("../Models/Notification.js");
const { drainMailQueue } = require("../Services/mailQueue.js");

// Behind one proxy hop, so each test can pose as a different client with X-Forwarded-For.
// Requests without the header come from loopback (the admin), which is never auto-blocked.
const app = buildApp({ TRUST_PROXY_HOPS: "1" });
const from = (ip) => ({ "X-Forwarded-For": ip });

async function settle() {
  await security.flushSecurity();
  await flushAudit();
}

let admin;
beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  security.resetSecurityState();
  admin = await registerAs(app, "admin");
  await settle();
});

describe("threat filter", () => {
  it("refuses SQL injection, XSS, traversal and NoSQL payloads and records them", async () => {
    const sqli = await request(app).get("/api/products").query({ q: "1' OR '1'='1" }).set(from("203.0.113.10"));
    expect(sqli.status).toBe(403);
    expect(sqli.body.error.code).toBe("REQUEST_BLOCKED");

    const xss = await request(app).post("/api/contact").set(from("203.0.113.11")).send({ name: "x", email: "x@example.com", message: "<script>alert(1)</script>" });
    expect(xss.status).toBe(403);

    const union = await request(app).get("/api/products?q=1%20UNION%20SELECT%20password%20FROM%20users").set(from("203.0.113.12"));
    expect(union.status).toBe(403);

    const nosql = await request(app).post("/api/auth/login").set(from("203.0.113.13")).send({ email: { $ne: null }, password: "x" });
    expect(nosql.status).toBe(400);

    await settle();
    const types = (await SecurityEvent.find().lean()).map((e) => `${e.type}@${e.ip}`);
    expect(types).toEqual(expect.arrayContaining(["threat.sqli@203.0.113.10", "threat.xss@203.0.113.11", "threat.sqli@203.0.113.12", "threat.nosqli@203.0.113.13"]));
    const event = await SecurityEvent.findOne({ ip: "203.0.113.10" }).lean();
    expect(event).toMatchObject({ severity: "high", method: "GET", path: "/api/products" });
    expect(event.details).toMatchObject({ rule: "sqli-tautology", field: "query.q" });
  });

  it("lets ordinary shoppers through", async () => {
    for (const q of ["cat food", "turmeric & honey", "O'Brien's tea", "100% cotton | organic", "price = 200"]) {
      const res = await request(app).get("/api/products").query({ q }).set(from("198.51.100.5"));
      expect(res.status, q).not.toBe(403);
    }
    await settle();
    expect(await SecurityEvent.countDocuments({ ip: "198.51.100.5" })).toBe(0);
  });

  it("refuses known attack tools and records probes for admin files", async () => {
    const tool = await request(app).get("/api/products").set({ ...from("203.0.113.20"), "User-Agent": "sqlmap/1.7.2#stable" });
    expect(tool.status).toBe(403);
    const probe = await request(app).get("/wp-login.php").set(from("203.0.113.21"));
    expect(probe.status).toBe(404);
    const env = await request(app).get("/.env").set(from("203.0.113.21"));
    expect(env.status).toBe(404);
    await settle();
    expect(await SecurityEvent.exists({ type: "threat.scanner", ip: "203.0.113.20" })).toBeTruthy();
    expect(await SecurityEvent.countDocuments({ type: "threat.probe", ip: "203.0.113.21" })).toBe(2);
  });

  it("doesn't inspect staff-written HTML under the admin API", () => {
    const req = { path: "/api/admin/blog", originalUrl: "/api/admin/blog", query: {}, body: { html: "<iframe src='https://youtube.com/embed/x'></iframe>" }, get: () => "" };
    expect(security.inspect(req)).toEqual([]);
  });
});

describe("sign-in monitoring", () => {
  it("records failed and successful sign-ins with the client IP, and lockouts", async () => {
    const { email, password } = await registerUser(app);
    await request(app).post("/api/auth/login").set(from("192.0.2.50")).send({ email, password: "Wrong12345" });
    await request(app).post("/api/auth/login").set(from("192.0.2.50")).send({ email: "nobody@example.com", password: "Wrong12345" });
    await settle();
    const failed = await SecurityEvent.find({ type: "auth.login_failed", ip: "192.0.2.50" }).lean();
    expect(failed.map((e) => e.details.reason).sort()).toEqual(["bad_password", "unknown_email"]);

    for (let i = 0; i < 7; i += 1) await request(app).post("/api/auth/login").set(from("192.0.2.51")).send({ email, password: "Wrong12345" });
    const locked = await request(app).post("/api/auth/login").set(from("192.0.2.51")).send({ email, password });
    expect(locked.status).toBe(429);
    await settle();
    expect(await SecurityEvent.exists({ type: "auth.locked", email })).toBeTruthy();

    // The admin can unlock it.
    const user = await User.findOne({ email });
    await request(app).post(`/api/admin/security/users/${user._id}/unlock`).set(bearer(admin.accessToken)).expect(200);
    const ok = await request(app).post("/api/auth/login").set(from("192.0.2.52")).send({ email, password });
    expect(ok.status).toBe(200);
  });

  it("records wrong verification codes and stolen refresh tokens", async () => {
    const res = await request(app).post("/api/auth/register").set(from("192.0.2.60")).send({ name: "Test", email: "otp@example.com", password: "Ritual2025" });
    await request(app).post("/api/auth/register/verify").set(from("192.0.2.60")).send({ challengeId: res.body.challengeId, code: "000000" });

    const session = await registerUser(app);
    const first = await request(app).post("/api/auth/refresh").set({ Origin: ORIGIN, Cookie: session.cookie }).expect(200);
    expect(refreshCookie(first)).toBeTruthy();
    await request(app).post("/api/auth/refresh").set({ Origin: ORIGIN, Cookie: session.cookie, ...from("192.0.2.61") }).expect(401);
    await settle();
    expect(await SecurityEvent.exists({ type: "auth.otp_failed", ip: "192.0.2.60" })).toBeTruthy();
    expect(await SecurityEvent.findOne({ type: "auth.token_reuse" }).lean()).toMatchObject({ severity: "critical", ip: "192.0.2.61" });
  });

  it("records customers and staff poking at admin APIs", async () => {
    const staff = await registerAs(app, "staff");
    await request(app).get("/api/admin/security/overview").set({ ...bearer(staff.accessToken), ...from("192.0.2.70") }).expect(403);
    await request(app).get("/api/admin/users").set(from("192.0.2.71")).expect(401);
    await settle();
    expect(await SecurityEvent.findOne({ type: "access.denied", ip: "192.0.2.70" }).lean()).toMatchObject({ severity: "high", status: 403 });
    expect(await SecurityEvent.findOne({ type: "access.denied", ip: "192.0.2.71" }).lean()).toMatchObject({ severity: "medium", status: 401 });
  });
});

describe("IP blocking", () => {
  it("blocks and unblocks a single address and a range", async () => {
    const created = await request(app).post("/api/admin/security/rules").set(bearer(admin.accessToken)).send({ kind: "block", target: "203.0.113.99", reason: "Card testing", hours: 24 }).expect(201);
    expect(created.body.rule).toMatchObject({ kind: "block", target: "203.0.113.99", source: "manual" });

    const blocked = await request(app).get("/api/products").set(from("203.0.113.99"));
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("IP_BLOCKED");
    await request(app).get("/api/products").set(from("203.0.113.98")).expect(200);
    await request(app).get("/health").set(from("203.0.113.99")).expect(200);

    await request(app).post("/api/admin/security/rules").set(bearer(admin.accessToken)).send({ kind: "block", target: "198.51.100.0/24" }).expect(201);
    expect((await request(app).get("/api/products").set(from("198.51.100.77"))).status).toBe(403);

    await request(app).delete(`/api/admin/security/rules/${created.body.rule.id}`).set(bearer(admin.accessToken)).expect(200);
    await request(app).get("/api/products").set(from("203.0.113.99")).expect(200);

    await settle();
    expect(await SecurityEvent.exists({ type: "ip.blocked_request", ip: "203.0.113.99" })).toBeTruthy();
    expect(await AuditLog.exists({ action: "security.block" })).toBeTruthy();
    expect(await AuditLog.exists({ action: "security.unblock" })).toBeTruthy();
  });

  it("refuses to block the admin's own connection or huge ranges", async () => {
    const self = await request(app).post("/api/admin/security/rules").set({ ...bearer(admin.accessToken), ...from("192.0.2.5") }).send({ kind: "block", target: "192.0.2.0/24" });
    expect(self.status).toBe(400);
    const wide = await request(app).post("/api/admin/security/rules").set(bearer(admin.accessToken)).send({ kind: "block", target: "10.0.0.0/4" });
    expect(wide.status).toBe(400);
    const junk = await request(app).post("/api/admin/security/rules").set(bearer(admin.accessToken)).send({ kind: "block", target: "999.1.1.1" });
    expect(junk.status).toBe(400);
  });

  it("blocks an IP automatically once its threat score crosses the threshold, unless allow-listed", async () => {
    await request(app).put("/api/admin/security/settings").set(bearer(admin.accessToken)).send({ threshold: 20, blockHours: 1 }).expect(200);
    await request(app).post("/api/admin/security/rules").set(bearer(admin.accessToken)).send({ kind: "allow", target: "198.51.100.200", reason: "Office" }).expect(201);

    for (const ip of ["203.0.113.66", "198.51.100.200"]) {
      for (let i = 0; i < 2; i += 1) await request(app).get("/api/products").query({ q: "1 UNION SELECT 1" }).set(from(ip));
    }
    await settle();

    const rule = await IpRule.findOne({ kind: "block", target: "203.0.113.66" }).lean();
    expect(rule).toMatchObject({ source: "auto" });
    expect(rule.expiresAt).toBeTruthy();
    expect(await SecurityEvent.exists({ type: "ip.auto_blocked", ip: "203.0.113.66" })).toBeTruthy();
    expect((await request(app).get("/api/products").set(from("203.0.113.66"))).body.error?.code).toBe("IP_BLOCKED");

    expect(await IpRule.exists({ kind: "block", target: "198.51.100.200" })).toBeFalsy();

    // Admins are told (once per IP and event type).
    await drainMailQueue();
    await drainMailQueue();
    const alerts = await Notification.find({ user: admin.user.id, type: "security" }).lean();
    expect(alerts.map((n) => n.title)).toContain("IP blocked automatically");
    expect(alerts.find((n) => n.title === "IP blocked automatically").link).toBe("/admin/security?tab=ip&ip=203.0.113.66");
  });
});

describe("security center API", () => {
  it("is admin-only", async () => {
    const staff = await registerAs(app, "staff");
    for (const path of ["overview", "events", "rules", "settings", "ip?ip=1.2.3.4"]) {
      await request(app).get(`/api/admin/security/${path}`).set(bearer(staff.accessToken)).expect(403);
    }
  });

  it("summarises activity, explains an IP and shows one user's activity", async () => {
    const customer = await registerUser(app);
    await request(app).post("/api/auth/login").set(from("192.0.2.80")).send({ email: customer.email, password: "Wrong12345" });
    await request(app).get("/api/products").query({ q: "<script>x</script>" }).set(from("192.0.2.80"));
    await settle();

    const overview = await request(app).get("/api/admin/security/overview?hours=24").set(bearer(admin.accessToken)).expect(200);
    expect(overview.body.totals).toMatchObject({ failedLogins: 1, threats: 1 });
    expect(overview.body.topIps[0]).toMatchObject({ ip: "192.0.2.80", worst: "high", blocked: false });
    expect(overview.body.timeline.points.length).toBeGreaterThanOrEqual(24);

    const events = await request(app).get("/api/admin/security/events?category=threat").set(bearer(admin.accessToken)).expect(200);
    expect(events.body.events).toHaveLength(1);
    const byIp = await request(app).get("/api/admin/security/events?ip=192.0.2.80&severity=low").set(bearer(admin.accessToken)).expect(200);
    expect(byIp.body.total).toBe(2);

    const ip = await request(app).get("/api/admin/security/ip?ip=192.0.2.80").set(bearer(admin.accessToken)).expect(200);
    expect(ip.body).toMatchObject({ ip: "192.0.2.80", version: "IPv4", scope: "public", totalEvents: 2 });
    expect(ip.body.users.map((u) => u.email)).toContain(customer.email);

    const activity = await request(app).get(`/api/admin/security/users/${customer.user.id}`).set(bearer(admin.accessToken)).expect(200);
    expect(activity.body.user.email).toBe(customer.email);
    expect(activity.body.stats).toMatchObject({ logins: 1, failures: 1, threats: 0 });
    expect(activity.body.ips.map((i) => i.ip)).toContain("192.0.2.80");
    expect(activity.body.sessions.length).toBeGreaterThan(0);

    const csv = await request(app).get("/api/admin/security/events.csv?category=auth").set(bearer(admin.accessToken)).expect(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.text).toContain("auth.login_failed");
  });

  it("signs a user out of every device", async () => {
    const customer = await registerUser(app);
    await request(app).get("/api/me").set(bearer(customer.accessToken)).expect(200);
    await request(app).post(`/api/admin/security/users/${customer.user.id}/logout`).set(bearer(admin.accessToken)).expect(200);
    await request(app).get("/api/me").set(bearer(customer.accessToken)).expect(401);
    await request(app).post("/api/auth/refresh").set({ Origin: ORIGIN, Cookie: customer.cookie }).expect(401);
    await request(app).post(`/api/admin/security/users/${admin.user.id}/logout`).set(bearer(admin.accessToken)).expect(400);
    await settle();
    expect(await AuditLog.exists({ action: "security.force_logout", resourceId: customer.user.id })).toBeTruthy();
  });

  it("saves settings", async () => {
    const res = await request(app).put("/api/admin/security/settings").set(bearer(admin.accessToken)).send({ autoBlock: false, threshold: 50 }).expect(200);
    expect(res.body.settings).toMatchObject({ autoBlock: false, threshold: 50, windowMinutes: 10 });
    await request(app).put("/api/admin/security/settings").set(bearer(admin.accessToken)).send({ threshold: 1 }).expect(400);
  });
});

describe("IP helpers", () => {
  it("parses addresses and ranges", () => {
    expect(security.parseTarget("::ffff:1.2.3.4")).toMatchObject({ target: "1.2.3.4", prefix: null });
    expect(security.parseTarget("10.0.0.0/8")).toMatchObject({ target: "10.0.0.0/8", prefix: 8 });
    expect(security.parseTarget("2001:DB8::/32")).toMatchObject({ target: "2001:db8::/32", type: "ipv6" });
    expect(security.parseTarget("1.2.3.4/32").target).toBe("1.2.3.4");
    expect(security.parseTarget("1.2.3.4/33")).toBeNull();
    expect(security.parseTarget("nope")).toBeNull();
    expect(security.classifyIp("192.168.1.4").scope).toBe("private");
    expect(security.classifyIp("127.0.0.1").scope).toBe("loopback");
    expect(security.classifyIp("8.8.8.8").scope).toBe("public");
  });
});
