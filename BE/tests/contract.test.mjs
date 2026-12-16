import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { buildSpec } = require("../Scripts/openapi.js");
const spec = buildSpec();
const ops = Object.entries(spec.paths).flatMap(([p, methods]) => Object.entries(methods).map(([method, op]) => ({ path: p, method, op })));

// Routes that are deliberately public (no bearer token). Anything new that is unauthenticated must be added
// here on purpose, so a forgotten requireAuth shows up as a failing test instead of an open endpoint.
const PUBLIC = [
  /^\/api\/auth\//,
  /^\/api\/(products|categories|search|content|site|settings|appearance|faqs|pages|policies|blog|seo|delivery\/check|track-order|newsletter|contact|reviews\/highlights|analytics\/|client-errors)/,
  /^\/api\/products\/\{slug\}\/reviews$/,
  /^\/api\/cart\/validate$/,
  /^\/api\/webhooks\//,
  /^\/api\/cron\//,
];

describe("API contract (docs/openapi.json)", () => {
  it("is up to date with the routes and validators", () => {
    const file = path.resolve(import.meta.dirname, "../../docs/openapi.json");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(JSON.parse(JSON.stringify(spec)));
  });

  it("protects every admin route with a role check", () => {
    const open = ops.filter((o) => o.path.startsWith("/api/admin") && !o.op["x-roles"]?.length);
    expect(open.map((o) => `${o.method.toUpperCase()} ${o.path}`)).toEqual([]);
    // Admin-only areas never let staff in.
    for (const o of ops.filter((x) => /^\/api\/admin\/(users|security|payments|coupons|appearance|audit-logs|analytics)/.test(x.path))) {
      expect(o.op["x-roles"], `${o.method} ${o.path}`).toEqual(["admin"]);
    }
  });

  it("requires a credential on everything that isn't public on purpose", () => {
    const unauthenticated = ops.filter((o) => !o.op.security && !PUBLIC.some((re) => re.test(o.path)));
    expect(unauthenticated.map((o) => `${o.method.toUpperCase()} ${o.path}`)).toEqual([]);
  });

  it("validates every JSON body with a strict schema (no mass assignment)", () => {
    const loose = [];
    const walk = (s, where) => {
      if (!s || typeof s !== "object") return;
      if (s.type === "object" && s.properties && s.additionalProperties !== false) loose.push(where);
      for (const k of ["anyOf", "oneOf", "allOf"]) (s[k] || []).forEach((x, i) => walk(x, `${where}.${k}[${i}]`));
    };
    for (const o of ops) {
      const body = o.op.requestBody?.content?.["application/json"]?.schema;
      if (body) walk(body, `${o.method.toUpperCase()} ${o.path}`);
    }
    expect(loose).toEqual([]);
    // Writes from browsers carry a body schema unless they take no input at all.
    const writes = ops.filter((o) => ["post", "put", "patch"].includes(o.method));
    expect(writes.filter((o) => o.op.requestBody).length).toBeGreaterThan(60);
  });
});
