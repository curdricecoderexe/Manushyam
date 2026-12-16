import { describe, it, expect } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderRoute } from "../../test/renderRoute";
import { installFakeApi, signedInAs, admin, customer } from "../../test/fakeApi";
import { bucket, formatMinutes } from "../../lib/blueTeam";

const staff = { ...customer, id: "s1", email: "staff@example.com", role: "staff" };
const EMPTY_CART = { items: [], lines: [], count: 0, subtotal: 0, discount: 0, shipping: 0, total: 0, coupon: null, issues: [], canCheckout: false };
const now = new Date().toISOString();

const incident = (o = {}) => ({
  id: "i1",
  number: "INC-000007",
  title: "Credential stuffing from 203.0.113.50",
  summary: "6 failed sign-ins against 6 accounts",
  detection: "credential-stuffing",
  severity: "high",
  status: "open",
  tactics: ["TA0006"],
  techniques: ["T1110.004"],
  entities: { ips: ["203.0.113.50"], users: ["u5"], emails: ["victim@example.com"], paths: ["/api/auth/login"] },
  eventCount: 6,
  firstSeen: now,
  lastSeen: now,
  assignee: null,
  acknowledgedAt: null,
  containedAt: null,
  resolvedAt: null,
  createdAt: now,
  updatedAt: now,
  ...o,
});

const detail = (o = {}) => ({
  ...incident(o),
  resolution: null,
  timeline: [{ at: now, kind: "created", text: "Detected by “Credential stuffing”", by: null }],
  detectionInfo: { id: "credential-stuffing", title: "Credential stuffing", description: "One IP fails to sign in to many accounts." },
  techniqueInfo: [{ id: "T1110.004", name: "Brute Force: Credential Stuffing", tactic: "Credential Access" }],
  ips: [{ ip: "203.0.113.50", version: "IPv4", scope: "public", blocked: false, allowed: false, score: 6 }],
  users: [{ id: "u5", email: "victim@example.com", name: "Victim", role: "customer", status: "active", lastLoginAt: null }],
  events: [{ id: "e1", type: "auth.login_failed", severity: "low", ip: "203.0.113.50", email: "victim@example.com", method: "POST", path: "/api/auth/login", createdAt: now, details: { reason: "bad_password" } }],
  related: [],
  ...o,
});

const heatmap = Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => (d === 2 && h === 14 ? 12 : d === 2 && h === 15 ? 3 : 0)));
const SOC = {
  hours: 168,
  threat: { level: "high", label: "High", reason: "1 high-severity incident open" },
  totals: { events: 40, threats: 18, failedLogins: 12, blockedRequests: 3, autoBlocked: 1, activeBlocks: 4 },
  incidents: { open: { info: 0, low: 0, medium: 0, high: 1, critical: 0 }, openByStatus: { open: 1, investigating: 0, contained: 0 }, openTotal: 1, createdInRange: 3, resolvedInRange: 2, falsePositiveRate: 50, mttaMinutes: 42, mttcMinutes: 95, mttrMinutes: 1500, recent: [incident()] },
  attack: [
    { id: "TA0043", name: "Reconnaissance", techniques: [{ id: "T1595.002", name: "Active Scanning: Vulnerability Scanning", events: 4, incidents: 0, detections: ["recon-scan"] }] },
    { id: "TA0006", name: "Credential Access", techniques: [{ id: "T1110.004", name: "Brute Force: Credential Stuffing", events: 12, incidents: 1, detections: ["credential-stuffing"] }, { id: "T1083", name: "File and Directory Discovery", events: 0, incidents: 0, detections: [] }] },
  ],
  heatmap,
  endpoints: [{ path: "/api/auth/login", events: 12, ips: 2, types: ["auth.login_failed"] }],
  countries: [{ country: "CN", events: 9, ips: 3 }],
  auth: { logins: 30, failed: 12, locked: 1, otpFailed: 0, tokenReuse: 0, failureRate: 29, attackingIps: 2 },
  pipeline: { lastRunAt: now, durationMs: 40, hits: 1, created: 1, stale: false },
};
const DETECTIONS = {
  detections: [
    { id: "credential-stuffing", title: "Credential stuffing", description: "One IP fails to sign in to many accounts.", severity: "high", techniques: [{ id: "T1110.004", name: "Brute Force: Credential Stuffing" }], windowMinutes: 15, defaultThreshold: 5, unit: "distinct accounts from one IP", enabled: true, threshold: 5, stats: { total: 3, week: 1, active: 1, falsePositives: 1, lastFiredAt: now } },
    { id: "recon-scan", title: "Reconnaissance scan", description: "Probing.", severity: "medium", techniques: [{ id: "T1595.003", name: "Active Scanning: Wordlist Scanning" }], windowMinutes: 30, defaultThreshold: 5, unit: "probes", enabled: true, threshold: 5, stats: { total: 0, week: 0, active: 0, falsePositives: 0, lastFiredAt: null } },
  ],
  runs: [{ at: now, durationMs: 40, hits: 1, created: 1, updated: 0, errors: [] }],
};

function setup(user, extra = {}) {
  return installFakeApi({
    ...signedInAs(user),
    "GET /api/cart": () => [200, { cart: EMPTY_CART }],
    "GET /api/wishlist": () => [200, { products: [] }],
    "GET /api/notifications": () => [200, { notifications: [], unreadCount: 0 }],
    "GET /api/admin/security/soc": () => [200, SOC],
    "GET /api/admin/security/detections": () => [200, DETECTIONS],
    ...extra,
  });
}

describe("blue team ops", () => {
  it("is closed to staff", async () => {
    setup(staff);
    renderRoute("/admin/blue-team");
    expect(await screen.findByRole("heading", { name: "You don’t have access to this page" })).toBeInTheDocument();
  });

  it("shows the SOC overview: threat level, response times, ATT&CK coverage and the attack heatmap", async () => {
    const user = userEvent.setup();
    const fake = setup(admin, { "POST /api/admin/security/detections/run": () => [200, { result: { created: 2, updated: 1, hits: 3 } }] });
    renderRoute("/admin/blue-team");
    expect(await screen.findByRole("heading", { name: "Blue team ops" })).toBeInTheDocument();
    const level = await screen.findByRole("region", { name: "Threat level" });
    expect(within(level).getByText("1 high-severity incident open")).toBeInTheDocument();
    expect(screen.getByText("42 min")).toBeInTheDocument();
    expect(screen.getByText("25 h")).toBeInTheDocument();
    expect(screen.getByText("50% false positives")).toBeInTheDocument();

    const cred = screen.getByRole("list", { name: "Credential Access techniques" });
    expect(within(cred).getByText("1 incident")).toBeInTheDocument();
    expect(within(cred).getByText("Logged only — no detection")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Most targeted endpoints" })).getByText("/api/auth/login")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Show as table" }));
    const table = screen.getByRole("table", { name: "When attacks happen" });
    expect(within(table).getAllByRole("row")[1]).toHaveTextContent(/Tue\s*14:00\s*12/);

    await user.click(screen.getByRole("button", { name: /Run detections now/ }));
    expect(await screen.findByText("Detections ran: 2 new incidents, 1 updated.")).toBeInTheDocument();
    expect(fake.calls.some((c) => c.method === "POST" && c.path === "/api/admin/security/detections/run")).toBe(true);
  });

  it("triages an incident, runs a containment playbook and adds a note", async () => {
    const user = userEvent.setup();
    let current = detail();
    const fake = setup(admin, {
      "GET /api/admin/security/incidents": () => [200, { incidents: [incident()], total: 1, page: 1, pages: 1, counts: { open: 1 }, analysts: [{ id: "u9", email: admin.email }], detections: [{ id: "credential-stuffing", title: "Credential stuffing" }] }],
      "GET /api/admin/security/incidents/i1": () => [200, { incident: current, analysts: [{ id: "u9", email: admin.email }] }],
      "PATCH /api/admin/security/incidents/i1": (body) => {
        current = detail({ ...current, ...body, acknowledgedAt: now, timeline: [...current.timeline, { at: now, kind: "status", text: "Investigating", byEmail: admin.email }] });
        return [200, { incident: current }];
      },
      "POST /api/admin/security/incidents/i1/actions": () => {
        current = detail({ ...current, status: "contained", ips: [{ ...current.ips[0], blocked: true }], timeline: [...current.timeline, { at: now, kind: "action", text: "Blocked 203.0.113.50 for 24 h", byEmail: admin.email }] });
        return [200, { incident: current, result: { done: ["203.0.113.50"], skipped: [] } }];
      },
      "POST /api/admin/security/incidents/i1/notes": (body) => {
        current = detail({ ...current, timeline: [...current.timeline, { at: now, kind: "note", text: body.text, byEmail: admin.email }] });
        return [201, { incident: current }];
      },
    });
    renderRoute("/admin/blue-team?tab=incidents");
    const table = await screen.findByRole("table", { name: "Incidents" });
    expect(fake.calls.find((c) => c.path === "/api/admin/security/incidents").query).toMatchObject({ status: "active" });
    await user.click(within(table).getByRole("button", { name: /Credential stuffing from 203.0.113.50/ }));

    const panel = await screen.findByRole("dialog", { name: "INC-000007 · Credential stuffing from 203.0.113.50" });
    expect(within(panel).getByRole("link", { name: /T1110.004/ })).toHaveAttribute("href", "https://attack.mitre.org/techniques/T1110/004/");
    expect(within(panel).getByRole("link", { name: "203.0.113.50" })).toHaveAttribute("href", "/admin/security?tab=ip&ip=203.0.113.50");

    // Closing needs a resolution.
    const triage = within(panel).getByRole("form", { name: "Triage" });
    await user.selectOptions(within(triage).getByLabelText("Status"), "resolved");
    expect(within(triage).getByRole("button", { name: "Save" })).toBeDisabled();
    await user.selectOptions(within(triage).getByLabelText("Status"), "investigating");
    await user.selectOptions(within(triage).getByLabelText("Owner"), "u9");
    await user.click(within(triage).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fake.calls.find((c) => c.method === "PATCH")?.body).toEqual({ status: "investigating", assignee: "u9" }));

    // Two-step confirm, no browser dialog.
    const playbook = await within(panel).findByRole("region", { name: "Response playbook" });
    await user.click(within(playbook).getByRole("button", { name: /Block 1 IP/ }));
    await user.click(within(playbook).getByRole("button", { name: "Confirm block ips" }));
    await waitFor(() => expect(fake.calls.find((c) => c.path.endsWith("/actions"))?.body).toEqual({ action: "block_ips", hours: 24 }));
    expect(await within(panel).findByText("Blocked 203.0.113.50 for 24 h")).toBeInTheDocument();
    expect(within(panel).getByText("Blocked")).toBeInTheDocument();

    await user.type(within(panel).getByLabelText("Add a note"), "ASN belongs to a known proxy provider.");
    await user.click(within(panel).getByRole("button", { name: "Add note" }));
    expect(await within(panel).findByText("ASN belongs to a known proxy provider.")).toBeInTheDocument();
  });

  it("tunes detections: turns one off and changes a threshold", async () => {
    const user = userEvent.setup();
    const fake = setup(admin, { "PATCH /api/admin/security/detections/recon-scan": (body) => [200, { detection: { id: "recon-scan", enabled: true, threshold: 5, ...body } }], "PATCH /api/admin/security/detections/credential-stuffing": (body) => [200, { detection: { id: "credential-stuffing", enabled: true, threshold: 5, ...body } }] });
    renderRoute("/admin/blue-team?tab=detections");
    const table = await screen.findByRole("table", { name: "Detection rules" });
    expect(within(table).getByText("1 active")).toBeInTheDocument();
    await user.click(within(table).getByRole("switch", { name: "Reconnaissance scan enabled" }));
    await waitFor(() => expect(fake.calls.find((c) => c.path.endsWith("/recon-scan"))?.body).toEqual({ enabled: false }));

    const input = within(table).getByLabelText("Threshold for Credential stuffing");
    await user.clear(input);
    await user.type(input, "8");
    await user.click(within(table).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fake.calls.find((c) => c.path.endsWith("/credential-stuffing"))?.body).toEqual({ threshold: 8 }));
  });

  it("shows the posture score with failing checks first, and the IOC list", async () => {
    setup(admin, {
      "GET /api/admin/security/posture": () => [
        200,
        {
          score: 62,
          grade: "C",
          counts: { pass: 1, warn: 0, fail: 1 },
          checkedAt: now,
          checks: [
            { id: "alerts", area: "Detection & response", title: "Admin alerting", status: "pass", impact: "high", detail: "On." },
            { id: "pipeline", area: "Detection & response", title: "Detection pipeline running", status: "fail", impact: "critical", detail: "Detections have never run.", fix: "Schedule POST /api/cron/security-detect every 5 minutes." },
          ],
        },
      ],
      "GET /api/admin/security/iocs": () => [200, { generatedAt: now, days: 7, count: 1, indicators: [{ ip: "203.0.113.50", sources: ["incident", "blocklist"], events: 9, firstSeen: now, lastSeen: now, country: "CN", types: ["threat.sqli"], incidents: ["INC-000007"], techniques: ["T1190"] }] }],
    });
    renderRoute("/admin/blue-team?tab=posture");
    expect(await screen.findByText("62")).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "Security posture score" })).toHaveAttribute("aria-valuenow", "62");
    const checks = within(screen.getByRole("list", { name: "Detection & response" })).getAllByRole("listitem");
    expect(checks[0]).toHaveTextContent("Detection pipeline running");
    expect(checks[0]).toHaveTextContent("→ Schedule POST /api/cron/security-detect");

    await userEvent.setup().click(screen.getByRole("tab", { name: "Threat intel" }));
    const iocs = await screen.findByRole("table", { name: "Indicators of compromise" });
    expect(within(iocs).getByText("INC-000007")).toBeInTheDocument();
    expect(within(iocs).getByText("incident, blocklist")).toBeInTheDocument();
  });

  it("formats durations and buckets heat values", () => {
    expect(formatMinutes(null)).toBe("—");
    expect(formatMinutes(42)).toBe("42 min");
    expect(formatMinutes(90)).toBe("1.5 h");
    expect(formatMinutes(4 * 1440)).toBe("4 d");
    expect(bucket(0, 10)).toBe(0);
    expect(bucket(1, 100)).toBe(1);
    expect(bucket(100, 100)).toBe(4);
  });
});
