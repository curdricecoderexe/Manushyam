import { describe, it, expect } from "vitest";
import { screen, within, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderRoute } from "../../test/renderRoute";
import { installFakeApi, signedInAs, customer, admin } from "../../test/fakeApi";
import { lastSocket } from "../../test/fakeSocket";
import { describeAgent, flag, looksLikeIp } from "../../lib/security";

const staff = { ...customer, id: "s1", email: "staff@example.com", role: "staff" };
const SETTINGS = { autoBlock: true, threshold: 30, windowMinutes: 10, blockHours: 24, blockScanners: true, alertAdmins: true, customerLoginOtp: true };
const now = new Date().toISOString();
const event = (o = {}) => ({ id: "e1", type: "threat.sqli", severity: "high", ip: "203.0.113.10", country: "IN", method: "GET", path: "/api/products", status: 403, userAgent: "curl/8.0", details: { rule: "sqli-union", field: "query.q", sample: "1 UNION SELECT" }, createdAt: now, user: null, account: null, ...o });

const OVERVIEW = {
  hours: 24,
  totals: { events: 12, highRisk: 3, failedLogins: 4, logins: 5, threats: 2, rateLimited: 1, autoBlocked: 1, blockedRequests: 2, activeBlocks: 2, activeUsers: 3, loginIps: 4 },
  severity: { info: 5, low: 4, medium: 0, high: 2, critical: 1 },
  byType: [{ type: "auth.login", count: 5 }, { type: "auth.login_failed", count: 4 }, { type: "threat.sqli", count: 2 }],
  topIps: [{ ip: "203.0.113.10", events: 6, lastSeen: now, worst: "critical", types: ["threat.sqli"], country: "IN", blocked: false, score: 20 }],
  timeline: { bucket: "hour", points: Array.from({ length: 24 }, (_, i) => ({ at: new Date(Date.now() - (23 - i) * 3600000).toISOString(), events: i % 5, threats: 0 })) },
  recent: [event()],
  settings: SETTINGS,
};

function base(user, handlers = {}) {
  return {
    ...signedInAs(user),
    "GET /api/cart": () => [200, { cart: { items: [], lines: [], count: 0, subtotal: 0, discount: 0, shipping: 0, total: 0, coupon: null, issues: [], canCheckout: false } }],
    "GET /api/wishlist": () => [200, { products: [] }],
    "GET /api/notifications": () => [200, { notifications: [], unreadCount: 0 }],
    "GET /api/admin/security/overview": () => [200, OVERVIEW],
    "GET /api/admin/security/settings": () => [200, { settings: SETTINGS }],
    ...handlers,
  };
}

describe("security center", () => {
  it("is closed to staff", async () => {
    installFakeApi(base(staff));
    renderRoute("/admin/security");
    expect(await screen.findByRole("heading", { name: "You don’t have access to this page" })).toBeInTheDocument();
  });

  it("shows the overview and blocks a suspicious IP from it", async () => {
    const user = userEvent.setup();
    const fake = installFakeApi(
      base(admin, {
        "POST /api/admin/security/rules": (body) => [201, { rule: { id: "r1", ...body, source: "manual", hits: 0 } }],
      })
    );
    renderRoute("/admin/security");
    expect(await screen.findByRole("heading", { name: "Security center" })).toBeInTheDocument();
    expect(await screen.findByText("Attacks blocked")).toBeInTheDocument();
    expect(screen.getByText(/Auto-block on — 30 points in 10 min/)).toBeInTheDocument();

    const table = screen.getByRole("table", { name: "Most suspicious IP addresses" });
    await user.click(within(table).getByRole("button", { name: "Block" }));
    const dialog = await screen.findByRole("dialog", { name: "Block IP address" });
    expect(within(dialog).getByLabelText(/IP address or CIDR range/)).toHaveValue("203.0.113.10");
    await user.type(within(dialog).getByLabelText(/Reason/), "SQL injection");
    await user.click(within(dialog).getByRole("button", { name: "Block" }));
    await waitFor(() => expect(fake.calls.find((c) => c.method === "POST" && c.path === "/api/admin/security/rules")?.body).toEqual({ kind: "block", target: "203.0.113.10", reason: "SQL injection", hours: 24 }));
  });

  it("filters the event log and expands an event", async () => {
    const user = userEvent.setup();
    const fake = installFakeApi(base(admin, { "GET /api/admin/security/events": () => [200, { events: [event()], total: 1, page: 1, pages: 1 }] }));
    renderRoute("/admin/security?tab=events");
    const table = await screen.findByRole("table", { name: "Security events" });
    await user.click(within(table).getByRole("button", { name: "SQL injection" }));
    expect(within(table).getByText("sqli-union")).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Category"), "threat");
    await waitFor(() => expect(fake.calls.filter((c) => c.path === "/api/admin/security/events").at(-1).query).toMatchObject({ category: "threat" }));
  });

  it("investigates an IP and shows who used it", async () => {
    const user = userEvent.setup();
    installFakeApi(
      base(admin, {
        "GET /api/admin/security/events": () => [200, { events: [event()], total: 1, page: 1, pages: 1 }],
        "GET /api/admin/security/ip": (_, req) => [
          200,
          {
            ip: req.query.ip, version: "IPv4", scope: "public", hostnames: ["scanner.example.net"], countries: ["IN"], firstSeen: now, lastSeen: now, totalEvents: 6,
            userAgents: ["sqlmap/1.7"], byType: [{ type: "threat.sqli", count: 6 }], score: 20, threshold: 30, blockedBy: null, allowedBy: null, isYou: false, rules: [],
            users: [{ id: "u2", email: "kavya@example.com", role: "customer", sources: ["events"], last: now }], events: [event()],
          },
        ],
      })
    );
    renderRoute("/admin/security?tab=events");
    const table = await screen.findByRole("table", { name: "Security events" });
    await user.click(within(table).getByRole("button", { name: /Investigate 203.0.113.10/ }));
    expect(await screen.findByText("scanner.example.net")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "kavya@example.com" })).toBeInTheDocument();
    expect(screen.getByText("20 / 30")).toBeInTheDocument();
  });

  it("shows a user's activity and signs them out everywhere", async () => {
    const user = userEvent.setup();
    const fake = installFakeApi(
      base(admin, {
        "GET /api/admin/security/users/u2": () => [
          200,
          {
            user: { id: "u2", name: "Kavya Iyer", email: "kavya@example.com", role: "customer", status: "active", createdAt: now, lastLoginAt: now, lockedUntil: now, failedLoginCount: 8 },
            stats: { logins: 3, failures: 8, threats: 0, orders: 1 },
            sessions: [{ id: "t1", startedAt: now, expiresAt: now, ip: "198.51.100.4", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1" }],
            ips: [{ ip: "198.51.100.4", events: 11, failures: 8, firstSeen: now, lastSeen: now, country: null, blocked: false }],
            events: [event({ type: "auth.locked", severity: "high", ip: "198.51.100.4", email: "kavya@example.com" })],
            audit: [],
            orders: [],
          },
        ],
        "POST /api/admin/security/users/u2/logout": () => [200, { ok: true }],
        "POST /api/admin/security/users/u2/unlock": () => [200, { ok: true }],
      })
    );
    renderRoute("/admin/security?tab=users&user=u2");
    expect(await screen.findByRole("heading", { name: "Kavya Iyer" })).toBeInTheDocument();
    expect(screen.getByText("Safari on iOS")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Unlock sign-in" }));
    await user.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    await waitFor(() => expect(fake.calls.some((c) => c.method === "POST" && c.path === "/api/admin/security/users/u2/logout")).toBe(true));
    expect(fake.calls.some((c) => c.path === "/api/admin/security/users/u2/unlock")).toBe(true);
  });

  it("lists IP rules, removes one and saves settings", async () => {
    const user = userEvent.setup();
    let rules = [{ id: "r1", kind: "block", target: "203.0.113.0/24", reason: "Botnet", source: "manual", createdByEmail: "admin@manushyam.com", hits: 42, lastHitAt: now, expiresAt: null }];
    const fake = installFakeApi(
      base(admin, {
        "GET /api/admin/security/rules": () => [200, { rules, yourIp: "192.0.2.1" }],
        "DELETE /api/admin/security/rules/r1": () => {
          rules = [];
          return [200, { deleted: true }];
        },
        "PUT /api/admin/security/settings": (body) => [200, { settings: { ...SETTINGS, ...body } }],
      })
    );
    renderRoute("/admin/security?tab=rules");
    const table = await screen.findByRole("table", { name: "IP rules" });
    expect(within(table).getByText("Botnet")).toBeInTheDocument();
    await user.click(within(table).getByRole("button", { name: "Remove rule for 203.0.113.0/24" }));
    expect(await screen.findByText("No rules yet.")).toBeInTheDocument();

    await user.click(await screen.findByRole("switch", { name: /Block attacking IPs automatically/ }));
    await waitFor(() => expect(fake.calls.find((c) => c.method === "PUT")?.body).toEqual({ autoBlock: false }));
  });

  it("refreshes when a live high-risk event arrives", async () => {
    const fake = installFakeApi(base(admin));
    renderRoute("/admin/security");
    await screen.findByText("Attacks blocked");
    const before = fake.calls.filter((c) => c.path === "/api/admin/security/overview").length;
    await waitFor(() => expect(lastSocket()).toBeTruthy());
    act(() => lastSocket().serverEmit("security:event", event({ severity: "critical", type: "ip.auto_blocked" })));
    expect(await screen.findByText(/IP auto-blocked from 203.0.113.10/)).toBeInTheDocument();
    await waitFor(() => expect(fake.calls.filter((c) => c.path === "/api/admin/security/overview").length).toBeGreaterThan(before), { timeout: 6000 });
  });
});

describe("security helpers", () => {
  it("describe devices, flags and addresses", () => {
    expect(describeAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537")).toBe("Chrome on Windows");
    expect(describeAgent("python-requests/2.31")).toBe("Script/tool");
    expect(flag("IN")).toBe("🇮🇳");
    expect(looksLikeIp("2001:db8::1")).toBe(true);
    expect(looksLikeIp("hello")).toBe(false);
  });
});
