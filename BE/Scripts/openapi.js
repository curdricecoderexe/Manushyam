/* eslint-disable no-console -- CLI output */
// Builds an OpenAPI 3.1 description of the API from the live Express route table and the Zod
// schemas each route validates with (Middleware/validate.js keeps them on the middleware).
//
//   npm run openapi            → writes docs/openapi.json (repo root)
//   npm run openapi -- --check → exits 1 if docs/openapi.json is out of date (CI drift check)
//
// Nothing is listened on and no database is needed: the app is only built, never started.
const fs = require("fs");
const path = require("path");
const Router = require("router");
const { z } = require("zod");

const OUT = path.resolve(__dirname, "../../docs/openapi.json");

// Record every mount and route as routers are built (Express 5 can't recover mount paths later).
const origUse = Router.prototype.use;
const origRoute = Router.prototype.route;
Router.prototype.use = function use(...args) {
  let mount = "/";
  let fns = args;
  if (typeof args[0] === "string") {
    mount = args[0];
    fns = args.slice(1);
  }
  (this.__mounts ||= []).push({ mount, fns: fns.flat(Infinity) });
  return origUse.apply(this, args);
};
Router.prototype.route = function route(p) {
  const r = origRoute.call(this, p);
  (this.__routes ||= []).push({ path: p, route: r });
  return r;
};

function buildSpecApp() {
  const { loadEnv } = require("../Config/env");
  const { createApp } = require("../app");
  const env = loadEnv({
    NODE_ENV: "test",
    MONGODB_URI: "mongodb://localhost/openapi",
    JWT_ACCESS_SECRET: "openapi-access-secret-openapi-access-secret",
    JWT_REFRESH_SECRET: "openapi-refresh-secret-openapi-refresh-secret",
    OTP_PEPPER: "openapi-otp-pepper-0001",
  });
  return createApp(env);
}

const join = (a, b) => `${a.replace(/\/$/, "")}/${b.replace(/^\//, "")}`.replace(/\/$/, "") || "/";

function collect(router, prefix, out) {
  for (const { path: p, route } of router.__routes || []) {
    const handlers = route.stack.map((l) => l.handle);
    for (const layer of route.stack) {
      if (!layer.method) continue;
      out.push({ method: layer.method, path: join(prefix, p), handlers, routeHandlers: route.stack.filter((l) => l.method === layer.method).map((l) => l.handle) });
    }
  }
  for (const { mount, fns } of router.__mounts || []) {
    for (const fn of fns) if (fn && (fn.__routes || fn.__mounts)) collect(fn, join(prefix, mount), out);
  }
  return out;
}

function toJsonSchema(schema) {
  try {
    return z.toJSONSchema(schema, { io: "input", unrepresentable: "any", target: "draft-2020-12" });
  } catch {
    return {};
  }
}

const AUTH_NAMES = new Set(["requireAuth"]);
function describe(handlers) {
  const names = handlers.map((h) => h.name);
  const schemas = Object.assign({}, ...handlers.filter((h) => h.schemas).map((h) => h.schemas));
  const roles = handlers.filter((h) => h.roles).flatMap((h) => h.roles);
  const auth = names.some((n) => AUTH_NAMES.has(n)) || roles.length > 0;
  return { schemas, auth, roles };
}

function operation({ method, path: p, routeHandlers }) {
  const { schemas, auth, roles } = describe(routeHandlers);
  const segments = p.split("/").filter(Boolean);
  const tag = segments[1] === "admin" ? `admin/${segments[2] ?? ""}` : (segments[1] ?? "root");
  const op = { tags: [tag], operationId: `${method}_${p.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "")}`, responses: {} };
  const params = [];
  const pathParams = [...p.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  const pSchema = schemas.params ? toJsonSchema(schemas.params) : null;
  for (const name of pathParams) params.push({ name, in: "path", required: true, schema: pSchema?.properties?.[name] ?? { type: "string" } });
  if (schemas.query) {
    const q = toJsonSchema(schemas.query);
    for (const [name, s] of Object.entries(q.properties || {})) params.push({ name, in: "query", required: (q.required || []).includes(name), schema: s });
  }
  if (params.length) op.parameters = params;
  if (schemas.body) op.requestBody = { required: true, content: { "application/json": { schema: toJsonSchema(schemas.body) } } };
  const machine = p.startsWith("/api/webhooks/razorpay") ? "razorpaySignature" : p.startsWith("/api/webhooks/shipping") ? "shiprocketToken" : p.startsWith("/api/cron/") ? "cronSecret" : null;
  if (machine) {
    op.security = [{ [machine]: [] }];
    op.responses["401"] = { $ref: "#/components/responses/Error" };
  }
  if (auth) {
    op.security = [{ bearerAuth: [] }];
    if (roles.length) op["x-roles"] = [...new Set(roles)];
    op.responses["401"] = { $ref: "#/components/responses/Error" };
    if (roles.length) op.responses["403"] = { $ref: "#/components/responses/Error" };
  }
  if (schemas.body || schemas.query || schemas.params) op.responses["400"] = { $ref: "#/components/responses/Error" };
  op.responses["2XX"] = { description: "Success" };
  op.responses["429"] = { $ref: "#/components/responses/Error" };
  return op;
}

function buildSpec() {
  const app = buildSpecApp();
  const routes = collect(app.router, "/", []).filter((r) => r.path.startsWith("/api"));
  const paths = {};
  for (const r of routes) {
    const key = r.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    paths[key] ||= {};
    paths[key][r.method] = operation(r);
  }
  const sorted = Object.fromEntries(Object.keys(paths).sort().map((k) => [k, Object.fromEntries(Object.keys(paths[k]).sort().map((m) => [m, paths[k][m]]))]));
  return {
    openapi: "3.1.0",
    info: { title: "ManushyaM API", version: require("../package.json").version, description: "Generated by `npm run openapi` from the Express routes and their Zod validators. Do not edit by hand." },
    servers: [{ url: "http://localhost:5001" }],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "15-minute access token from /api/auth/login, /verify or /refresh" },
        razorpaySignature: { type: "apiKey", in: "header", name: "X-Razorpay-Signature", description: "HMAC-SHA256 of the raw body with RAZORPAY_WEBHOOK_SECRET" },
        shiprocketToken: { type: "apiKey", in: "header", name: "x-api-key", description: "SHIPROCKET_WEBHOOK_TOKEN" },
        cronSecret: { type: "apiKey", in: "header", name: "x-cron-secret", description: "CRON_SECRET" },
      },
      responses: {
        Error: {
          description: "Error",
          content: { "application/json": { schema: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, requestId: { type: "string" } }, required: ["code", "message"] } } } } },
        },
      },
    },
    paths: sorted,
  };
}

if (require.main === module) {
  const spec = `${JSON.stringify(buildSpec(), null, 2)}\n`;
  if (process.argv.includes("--check")) {
    const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8") : "";
    if (current !== spec) {
      console.error("docs/openapi.json is out of date — run `npm run openapi` in BE/ and commit the result.");
      process.exit(1);
    }
    console.log("docs/openapi.json is up to date");
  } else {
    fs.writeFileSync(OUT, spec);
    console.log(`Wrote ${OUT} (${Object.keys(JSON.parse(spec).paths).length} paths)`);
  }
  process.exit(0);
}

module.exports = { buildSpec };
