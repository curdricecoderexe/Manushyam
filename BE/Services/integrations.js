const crypto = require("crypto");
const { IntegrationSettings, ProviderToken } = require("../Models/Shipping");
const { integrationShape, integrationIssues } = require("../Config/env");
const { getEnv, getBaseEnv, setOverrides, getOverrides } = require("../Config/runtime");
const { seal, open } = require("../Utils/secretBox");
const { AppError } = require("../Utils/AppError");
const { logger } = require("../Utils/logger");

// Shiprocket and India Post settings, editable from Admin → Settings → Integrations.
// A saved value wins over the server environment; clearing it falls back to the environment again.
// Secrets are sealed with AES-256-GCM and never sent back to the browser.

const FIELDS = [
  // --- Shiprocket ---
  { key: "SHIPROCKET_EMAIL", group: "shiprocket", label: "API user email", type: "email", help: "Shiprocket → Settings → API → Create an API user. Don’t use your own login." },
  { key: "SHIPROCKET_PASSWORD", group: "shiprocket", label: "API user password", type: "password", secret: true },
  { key: "SHIPROCKET_WEBHOOK_TOKEN", group: "shiprocket", label: "Webhook token", type: "password", secret: true, generate: true, help: "Shiprocket → Settings → API → Webhooks: paste the same value as the token (x-api-key). At least 16 characters." },
  { key: "SHIPROCKET_PICKUP_LOCATION", group: "shiprocket", label: "Pickup location name", type: "text", help: "Exactly as named in Shiprocket → Settings → Pickup addresses." },
  { key: "SHIPROCKET_PICKUP_PIN", group: "shiprocket", label: "Pickup PIN code", type: "pincode", help: "Used for serviceability and courier rates." },
  { key: "SHIPROCKET_CHANNEL_ID", group: "shiprocket", label: "Channel ID", type: "number", optional: true, help: "Optional. Channels → Custom channel id." },
  { key: "SHIPROCKET_COURIER_ID", group: "shiprocket", label: "Default courier ID", type: "number", optional: true, help: "Optional. Empty = Shiprocket’s recommended courier." },
  { key: "SHIPROCKET_EXPRESS_COURIER_ID", group: "shiprocket", label: "Express courier ID", type: "number", optional: true, help: "Optional. Empty = the fastest air courier for each Express order." },
  { key: "SHIPROCKET_AUTO_PICKUP", group: "shiprocket", label: "Request pickup automatically", type: "boolean", help: "Schedule the courier pickup as soon as an AWB is assigned." },
  // --- India Post ---
  { key: "INDIAPOST_ENABLED", group: "indiaPost", label: "Use India Post", type: "boolean", help: "Adds India Post to the order panel and serves PIN codes Shiprocket’s couriers don’t reach." },
  { key: "INDIAPOST_COD", group: "indiaPost", label: "India Post collects cash (COD)", type: "boolean", help: "Only with a COD agreement with India Post." },
  { key: "INDIAPOST_SERVICE", group: "indiaPost", label: "Service", type: "select", options: [{ value: "SP", label: "Speed Post" }, { value: "BP", label: "Business Parcel" }] },
  { key: "INDIAPOST_SERIES", group: "indiaPost", label: "Article number series", type: "text", optional: true, help: "The range India Post allotted, e.g. EK10000000-EK10000999. Empty = staff type or scan each number." },
  { key: "INDIAPOST_SENDER_PIN", group: "indiaPost", label: "Sender PIN code", type: "pincode", optional: true, help: "Printed on labels. Empty = the Shiprocket pickup PIN." },
  { key: "INDIAPOST_SENDER_PHONE", group: "indiaPost", label: "Sender phone", type: "text", optional: true },
  { key: "INDIAPOST_CUSTOMER_ID", group: "indiaPost", label: "Customer ID", type: "text", optional: true, help: "10 digits. Contract customers only: enables booking upload, tracking and rates (India Post must whitelist this server’s IP)." },
  { key: "INDIAPOST_CONTRACT_NO", group: "indiaPost", label: "Contract number", type: "text", optional: true },
  { key: "INDIAPOST_BOOKING_OFFICE_ID", group: "indiaPost", label: "Booking office ID", type: "text", optional: true },
  { key: "INDIAPOST_API_URL", group: "indiaPost", label: "Bulk customer API URL", type: "url", advanced: true },
  { key: "INDIAPOST_TARIFF_URL", group: "indiaPost", label: "Tariff API URL", type: "url", advanced: true },
];
const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));
const SHIPROCKET_LOGIN_KEYS = ["SHIPROCKET_EMAIL", "SHIPROCKET_PASSWORD"];
const REFRESH_MS = 60 * 1000;

let loadedVersion = null;
let refreshTimer = null;

// Stored strings → typed values, field by field (a bad one is skipped, never fatal).
function parseField(key, raw) {
  const out = integrationShape[key].safeParse(raw);
  return out.success ? { ok: true, value: out.data } : { ok: false, message: out.error.issues[0]?.message ?? "Invalid value" };
}

function decode(doc, env) {
  const values = {};
  const problems = [];
  for (const [key, raw] of Object.entries(doc?.values ?? {})) {
    if (!BY_KEY.has(key) || BY_KEY.get(key).secret) continue;
    const parsed = parseField(key, raw);
    if (parsed.ok) values[key] = parsed.value;
    else problems.push(`${key}: ${parsed.message}`);
  }
  for (const [key, sealed] of Object.entries(doc?.secrets ?? {})) {
    if (!BY_KEY.get(key)?.secret) continue;
    try {
      values[key] = open(sealed, env);
    } catch {
      problems.push(`${key}: can’t be decrypted (SETTINGS_ENCRYPTION_KEY or JWT_ACCESS_SECRET changed?) — enter it again`);
    }
  }
  return { values, problems };
}

// Reads the saved settings and applies them. Called at boot, every minute (other instances pick up
// a change) and right after an admin saves.
async function loadIntegrationOverrides({ force = false } = {}) {
  const doc = await IntegrationSettings.findById("integrations").lean();
  const version = doc?.updatedAt ? new Date(doc.updatedAt).getTime() : 0;
  if (!force && version === loadedVersion) return getOverrides();
  const before = getOverrides();
  const { values, problems } = decode(doc, getBaseEnv());
  for (const p of problems) logger.warn(`Saved integration setting ignored — ${p}`);
  setOverrides(values);
  loadedVersion = version;
  if (SHIPROCKET_LOGIN_KEYS.some((k) => before[k] !== values[k]) || before.SHIPROCKET_PICKUP_PIN !== values.SHIPROCKET_PICKUP_PIN) {
    // Lazy require: shiprocket.js reads the env through Config/runtime and doesn't depend on this file.
    require("./shiprocket").resetShiprocketCache();
  }
  return values;
}

function startIntegrationSync() {
  if (refreshTimer) return;
  refreshTimer = setInterval(() => {
    loadIntegrationOverrides().catch((err) => logger.warn({ err: err.message }, "Couldn't refresh integration settings"));
  }, REFRESH_MS);
  refreshTimer.unref?.();
}

function stopIntegrationSync() {
  clearInterval(refreshTimer);
  refreshTimer = null;
  loadedVersion = null;
}

const show = (v) => (typeof v === "boolean" ? v : v === undefined || v === null ? "" : String(v));

// What the settings page shows. Secrets only say whether they are set, and where from.
async function integrationView() {
  const doc = await IntegrationSettings.findById("integrations").lean();
  const env = getEnv();
  const base = getBaseEnv();
  const savedKeys = new Set([...Object.keys(doc?.values ?? {}), ...Object.keys(doc?.secrets ?? {})]);
  const fields = FIELDS.map((f) => {
    const saved = savedKeys.has(f.key);
    const fromEnv = Boolean(process.env[f.key]);
    const effective = env[f.key];
    return {
      key: f.key,
      group: f.group,
      label: f.label,
      type: f.type,
      help: f.help ?? null,
      options: f.options ?? null,
      optional: Boolean(f.optional),
      advanced: Boolean(f.advanced),
      secret: Boolean(f.secret),
      generate: Boolean(f.generate),
      source: saved ? "saved" : fromEnv ? "env" : "default",
      isSet: f.secret ? Boolean(effective) : effective !== undefined && effective !== "",
      value: f.secret ? null : show(effective),
      envValue: f.secret ? null : show(base[f.key]),
    };
  });
  const { shiprocketConfigured } = require("./shiprocket");
  const { indiaPostStatus } = require("./indiaPost");
  return {
    fields,
    status: {
      shiprocket: { configured: shiprocketConfigured(env), webhook: Boolean(env.SHIPROCKET_WEBHOOK_TOKEN) },
      indiaPost: indiaPostStatus(env),
    },
    encryption: { dedicatedKey: Boolean(base.SETTINGS_ENCRYPTION_KEY) },
    updatedAt: doc?.updatedAt ?? null,
  };
}

// `changes`: { KEY: value } — a string/boolean saves it, "" or null clears the saved value (back to the env).
// Secrets that aren't in `changes` are kept. Everything is validated, alone and together, before saving.
async function updateIntegrations(changes, { by } = {}) {
  const doc = (await IntegrationSettings.findById("integrations").lean()) ?? { values: {}, secrets: {} };
  const values = { ...(doc.values ?? {}) };
  const secrets = { ...(doc.secrets ?? {}) };
  const errors = [];
  const changed = [];
  const env = getBaseEnv();

  for (const [key, input] of Object.entries(changes)) {
    const field = BY_KEY.get(key);
    if (!field) {
      errors.push({ path: key, message: "Unknown setting" });
      continue;
    }
    const raw = typeof input === "boolean" ? String(input) : input === null || input === undefined ? "" : String(input).trim();
    if (raw === "") {
      if (key in values || key in secrets) changed.push(key);
      delete values[key];
      delete secrets[key];
      continue;
    }
    const parsed = parseField(key, raw);
    if (!parsed.ok) {
      errors.push({ path: key, message: parsed.message });
      continue;
    }
    changed.push(key);
    if (field.secret) secrets[key] = seal(raw, env);
    else values[key] = raw;
  }
  if (errors.length) throw AppError.badRequest("Some settings aren’t valid.", errors);

  // The whole picture (saved values over the environment) has to make sense too.
  const { values: next } = decode({ values, secrets }, env);
  const prospective = { ...env, ...next };
  const issues = integrationIssues(prospective);
  if (issues.length) throw AppError.badRequest(issues[0].message, issues);

  await IntegrationSettings.updateOne({ _id: "integrations" }, { $set: { values, secrets, updatedBy: by } }, { upsert: true });
  if (changed.some((k) => SHIPROCKET_LOGIN_KEYS.includes(k))) await ProviderToken.deleteOne({ _id: "shiprocket" }).catch(() => {});
  await loadIntegrationOverrides({ force: true });
  return { changed };
}

const newWebhookToken = () => crypto.randomBytes(24).toString("base64url");

// Logs in with the current settings and lists the pickup addresses, so a typo shows up now rather
// than when the first order is packed.
async function testShiprocket() {
  const sr = require("./shiprocket");
  const env = getEnv();
  if (!sr.shiprocketConfigured(env)) throw new AppError(409, "NOT_CONFIGURED", "Enter the Shiprocket API user email and password first.");
  sr.resetShiprocketCache();
  await ProviderToken.deleteOne({ _id: "shiprocket" }).catch(() => {});
  const locations = await sr.pickupLocations();
  const names = locations.map((l) => l.name);
  const pickupFound = names.includes(env.SHIPROCKET_PICKUP_LOCATION);
  let serviceability;
  try {
    const check = await sr.checkServiceability({ pincode: env.SHIPROCKET_PICKUP_PIN, weightGrams: 500 });
    serviceability = { ok: true, couriers: check.serviceable };
  } catch (err) {
    serviceability = { ok: false, message: err.message };
  }
  return {
    ok: pickupFound,
    message: pickupFound ? "Connected to Shiprocket." : `Signed in, but there’s no pickup address named “${env.SHIPROCKET_PICKUP_LOCATION}”. Use one of: ${names.join(", ") || "none saved in Shiprocket yet"}.`,
    pickupLocations: names,
    serviceability,
  };
}

async function testIndiaPost() {
  const ip = require("./indiaPost");
  const env = getEnv();
  if (!ip.indiaPostEnabled(env)) throw new AppError(409, "NOT_CONFIGURED", "Turn on “Use India Post” first.");
  if (!ip.indiaPostApiConfigured(env)) {
    return { ok: true, message: "India Post is on without the contract API: staff enter article numbers and update the status by hand.", api: false };
  }
  const quote = await ip.tariff({ pincode: env.INDIAPOST_SENDER_PIN, weightGrams: 500, box: { lengthCm: 20, breadthCm: 15, heightCm: 10 } });
  return { ok: true, message: `Connected to India Post (sample 500 g local tariff ₹${(quote.amount / 100).toFixed(2)}).`, api: true };
}

module.exports = {
  FIELDS,
  loadIntegrationOverrides,
  startIntegrationSync,
  stopIntegrationSync,
  integrationView,
  updateIntegrations,
  testShiprocket,
  testIndiaPost,
  newWebhookToken,
};
