const { z } = require("zod");
const { parseSeries } = require("../Utils/articleNumber");

// Shiprocket and India Post settings. Each can come from the server environment or be saved from
// Admin → Settings → Integrations (a saved value wins); Services/integrations.js validates against this.
const integrationShape = {
  // Shiprocket. Leave empty to quote delivery from the admin PIN rules and ship manually.
  SHIPROCKET_EMAIL: z.string().optional(),
  SHIPROCKET_PASSWORD: z.string().optional(),
  SHIPROCKET_PICKUP_LOCATION: z.string().default("Primary"),
  SHIPROCKET_PICKUP_PIN: z
    .string()
    .regex(/^[1-9][0-9]{5}$/)
    .default("560001"),
  // Sent by Shiprocket as the x-api-key header on tracking webhooks.
  SHIPROCKET_WEBHOOK_TOKEN: z.string().optional(),
  // Optional: the Shiprocket channel to file orders under (Channels → Custom channel id).
  SHIPROCKET_CHANNEL_ID: z
    .string()
    .regex(/^(\d+)?$/, "must be a number")
    .optional(),
  // Optional: always use this courier (courier_company_id). Empty = Shiprocket's recommendation.
  SHIPROCKET_COURIER_ID: z
    .string()
    .regex(/^(\d+)?$/, "must be a number")
    .optional(),
  // Optional: courier for Express orders (courier_company_id). Empty = the fastest air courier Shiprocket offers.
  SHIPROCKET_EXPRESS_COURIER_ID: z
    .string()
    .regex(/^(\d+)?$/, "must be a number")
    .optional(),
  // Request the courier pickup as soon as the AWB is assigned.
  SHIPROCKET_AUTO_PICKUP: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  // India Post (second shipping partner). Enabled alone: article numbers, labels and manual status updates.
  INDIAPOST_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // India Post may collect cash for us (needs a COD agreement with India Post).
  INDIAPOST_COD: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // SP = Speed Post, BP = Business Parcel.
  INDIAPOST_SERVICE: z.enum(["SP", "BP"]).default("SP"),
  // The article number range India Post allotted, e.g. EK10000000-EK10000999. Empty = type/scan each number.
  INDIAPOST_SERIES: z
    .string()
    .refine((v) => !v || parseSeries(v), { message: "must be a range like EK10000000-EK10000999" })
    .optional(),
  INDIAPOST_SENDER_PIN: z
    .string()
    .regex(/^([1-9][0-9]{5})?$/, "must be a 6-digit PIN code")
    .optional(),
  INDIAPOST_SENDER_PHONE: z.string().max(20).optional(),
  // Contract customers: booking upload, tracking and tariff (India Post must whitelist this server's IP).
  INDIAPOST_CUSTOMER_ID: z
    .string()
    .regex(/^(\d{10})?$/, "must be the 10-digit customer ID")
    .optional(),
  INDIAPOST_CONTRACT_NO: z.string().regex(/^[A-Za-z0-9]*$/, "letters and digits only").optional(),
  INDIAPOST_BOOKING_OFFICE_ID: z.string().regex(/^[A-Za-z0-9]*$/, "letters and digits only").optional(),
  INDIAPOST_API_URL: z.string().url().default("https://data.cept.gov.in/customer/api/BulkCustomer"),
  INDIAPOST_TARIFF_URL: z.string().url().default("https://api.cept.gov.in/tariff/api/values/gettariff"),
};

// Rules that span several integration settings. Shared by the boot-time check and the admin settings page.
function integrationIssues(env) {
  const issues = [];
  if (env.SHIPROCKET_EMAIL && !(env.SHIPROCKET_PASSWORD && env.SHIPROCKET_WEBHOOK_TOKEN)) {
    issues.push({ path: "SHIPROCKET_PASSWORD", message: "Shiprocket needs the password and webhook token too" });
  }
  if (env.SHIPROCKET_WEBHOOK_TOKEN && env.SHIPROCKET_WEBHOOK_TOKEN.length < 16) {
    issues.push({ path: "SHIPROCKET_WEBHOOK_TOKEN", message: "must be at least 16 characters" });
  }
  if (env.INDIAPOST_CUSTOMER_ID && !(env.INDIAPOST_CONTRACT_NO && env.INDIAPOST_BOOKING_OFFICE_ID)) {
    issues.push({ path: env.INDIAPOST_CONTRACT_NO ? "INDIAPOST_BOOKING_OFFICE_ID" : "INDIAPOST_CONTRACT_NO", message: "India Post needs the contract number and booking office ID with the customer ID" });
  }
  if (env.NODE_ENV === "production") {
    if (env.INDIAPOST_CUSTOMER_ID && !String(env.INDIAPOST_API_URL).startsWith("https://")) issues.push({ path: "INDIAPOST_API_URL", message: "must be an https URL" });
    if (env.SHIPROCKET_WEBHOOK_TOKEN && PLACEHOLDER.test(env.SHIPROCKET_WEBHOOK_TOKEN)) issues.push({ path: "SHIPROCKET_WEBHOOK_TOKEN", message: "looks like a placeholder — generate a random value" });
  }
  return issues;
}

// Validated once at boot. A bad or missing variable stops the process
// instead of surfacing later as a confusing runtime error.
const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(5000),
    MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),
    CORS_ORIGINS: z.string().default("http://localhost:5173"),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    GLOBAL_RATE_MAX: z.coerce.number().int().positive().default(300),
    AUTH_RATE_MAX: z.coerce.number().int().positive().default(20),
    OTP_RATE_MAX: z.coerce.number().int().positive().default(10),
    // First-party analytics ingest: requests per minute and per day from one IP, and raw-data retention.
    ANALYTICS_RATE_MAX: z.coerce.number().int().positive().default(60),
    ANALYTICS_DAILY_MAX: z.coerce.number().int().positive().default(2000),
    ANALYTICS_RETENTION_DAYS: z.coerce.number().int().min(1).max(730).default(90),
    // Security center: how long security events (sign-ins, attacks, blocks) are kept.
    SECURITY_RETENTION_DAYS: z.coerce.number().int().min(7).max(730).default(180),
    JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
    JWT_REFRESH_SECRET: z.string().min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
    OTP_PEPPER: z.string().min(16, "OTP_PEPPER must be at least 16 characters"),
    APP_URL: z.string().url().regex(/^https?:\/\//, "must be an http(s) URL").default("http://localhost:5173"),
    // Secret part of the admin sign-in URL (APP_URL/admin-login#<key>). When set, staff and admins can only
    // sign in there. Generate: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
    ADMIN_LOGIN_KEY: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().regex(/^[A-Za-z0-9_-]{32,128}$/, "must be 32–128 letters, digits, '-' or '_'").optional()
    ),
    // On start, load the launch catalogue (Data/catalogSeed.js) into a database that has no products yet.
    SEED_ON_EMPTY: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    // Email OTP is always required for staff/admin; this toggles it for customers.
    CUSTOMER_LOGIN_OTP: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    // Outgoing email over SMTP (Gmail by default). Leave SMTP_USER/SMTP_PASS empty in dev to log emails instead.
    SMTP_HOST: z.string().min(1).default("smtp.gmail.com"),
    // 465 = TLS from the start; 587 = STARTTLS.
    SMTP_PORT: z.coerce.number().int().positive().default(465),
    // The Gmail address, and a 16-character App Password (not the account password).
    SMTP_USER: z.string().optional(),
    // Google shows App Passwords in groups of four; the spaces are not part of it.
    SMTP_PASS: z
      .string()
      .optional()
      .transform((v) => v?.replace(/\s+/g, "")),
    // Display name (and optionally address) on outgoing mail. Empty = "Manushyam <SMTP_USER>".
    // Gmail only sends from SMTP_USER or a verified "Send mail as" alias of it.
    MAIL_FROM: z.string().optional(),
    MAIL_FROM_NAME: z.string().default("Manushyam"),
    // Product/CMS image uploads are saved on this server's disk and served at /uploads.
    // Empty = BE/uploads. Point it at a folder outside the code (e.g. /var/lib/manushyam/uploads)
    // so redeploys keep the files, and back it up with the database.
    UPLOAD_DIR: z.string().optional(),
    // Razorpay (prepaid). Leave empty to offer Cash on Delivery only.
    RAZORPAY_KEY_ID: z
      .string()
      .regex(/^(rzp_(live|test)_[A-Za-z0-9]+)?$/, "must look like rzp_live_… or rzp_test_…")
      .optional(),
    RAZORPAY_KEY_SECRET: z.string().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
    // Optional: your Razorpay merchant account id (acc_…). Webhooks for any other account are ignored.
    RAZORPAY_ACCOUNT_ID: z
      .string()
      .regex(/^(acc_[A-Za-z0-9]+)?$/, "must look like acc_…")
      .optional(),
    // Refund a paid online order automatically when it is cancelled (by the customer, an admin or expiry).
    RAZORPAY_AUTO_REFUND_ON_CANCEL: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    // "optimum" = instant refund where the bank supports it (Razorpay charges a fee); "normal" = 5–7 days, free.
    RAZORPAY_REFUND_SPEED: z.enum(["normal", "optimum"]).default("normal"),
    // Production refuses rzp_test_ keys unless this is set (for a staging deployment).
    RAZORPAY_ALLOW_TEST_MODE: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    ...integrationShape,
    // Encrypts Shiprocket / India Post secrets saved from Admin → Settings → Integrations (32+ characters).
    // Empty = derived from JWT_ACCESS_SECRET (rotating that secret then means re-entering those secrets).
    SETTINGS_ENCRYPTION_KEY: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(32, "SETTINGS_ENCRYPTION_KEY must be at least 32 characters").optional()),
    // Render Cron calls /api/cron/* with this in the x-cron-secret header. Empty disables the endpoints.
    CRON_SECRET: z.string().min(24, "CRON_SECRET must be at least 24 characters").optional(),
    // GST invoice details (open item: confirm with the owner before launch).
    INVOICE_LEGAL_NAME: z.string().trim().transform((v) => v || undefined).default("Manushyam Wellness Pvt. Ltd."),
    INVOICE_ADDRESS: z.string().trim().transform((v) => v || undefined).default("Bengaluru, Karnataka, India"),
    INVOICE_GSTIN: z.string().default(""),
    INVOICE_STATE: z.string().default("Karnataka"),
    GST_RATE_PERCENT: z.coerce.number().min(0).max(28).default(18),
    // Contact-form messages are emailed here.
    // Also shown in emails and invoices as the contact address. Empty = SMTP_USER, then care@manushyam.com.
    SUPPORT_EMAIL: z.union([z.string().email(), z.literal("")]).optional(),
    // Cloudflare Turnstile on the contact form. Leave empty to rely on the honeypot + rate limit only.
    TURNSTILE_SECRET_KEY: z.string().optional(),
    // Shared Socket.IO state across API instances. Leave empty for a single instance.
    REDIS_URL: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({ code: "custom", path: ["JWT_REFRESH_SECRET"], message: "must differ from JWT_ACCESS_SECRET" });
    }
    if (env.NODE_ENV === "production") productionChecks(env, ctx);
    if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASS)) {
      ctx.addIssue({ code: "custom", path: [env.SMTP_USER ? "SMTP_PASS" : "SMTP_USER"], message: "SMTP needs both SMTP_USER and SMTP_PASS" });
    }
    if (env.NODE_ENV === "production" && !env.SMTP_USER) {
      ctx.addIssue({ code: "custom", path: ["SMTP_USER"], message: "is required in production (OTP emails)" });
    }
    if (env.RAZORPAY_KEY_ID && !(env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET)) {
      ctx.addIssue({ code: "custom", path: ["RAZORPAY_KEY_SECRET"], message: "Razorpay needs the key secret and webhook secret too" });
    }
    if (env.NODE_ENV === "production" && env.RAZORPAY_KEY_ID?.startsWith("rzp_test_") && !env.RAZORPAY_ALLOW_TEST_MODE) {
      ctx.addIssue({ code: "custom", path: ["RAZORPAY_KEY_ID"], message: "is a test key in production — use the rzp_live_ key (or set RAZORPAY_ALLOW_TEST_MODE=true for staging)" });
    }
    if (env.RAZORPAY_WEBHOOK_SECRET && env.RAZORPAY_WEBHOOK_SECRET === env.RAZORPAY_KEY_SECRET) {
      ctx.addIssue({ code: "custom", path: ["RAZORPAY_WEBHOOK_SECRET"], message: "must differ from RAZORPAY_KEY_SECRET (set your own secret on the webhook)" });
    }
    for (const { path, message } of integrationIssues(env)) ctx.addIssue({ code: "custom", path: [path], message });
  });

// Mistakes that are harmless on a laptop but unsafe on the internet.
const PLACEHOLDER = /(dummy|changeme|change-me|replace|placeholder|example|^x+$)/i;
function productionChecks(env, ctx) {
  const issue = (path, message) => ctx.addIssue({ code: "custom", path: [path], message });
  // Behind Render's load balancer (and any CDN) the client IP is only known if the proxies are trusted;
  // with 0 every visitor shares one rate-limit bucket and the logs show the proxy's address.
  if (env.TRUST_PROXY_HOPS < 1) issue("TRUST_PROXY_HOPS", "must be at least 1 behind a load balancer (1 on Render, 2 with Cloudflare in front)");
  const origins = env.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean);
  if (!origins.length || origins.some((o) => !/^https:\/\/[^/\s]+$/.test(o))) issue("CORS_ORIGINS", "must list only https origins (no paths, no localhost)");
  if (!env.APP_URL.startsWith("https://")) issue("APP_URL", "must be an https URL");
  // The database holds customers' names, phones and addresses: it must require a password.
  if (!/^mongodb(\+srv)?:\/\/[^/@:]+:[^/@]+@/.test(env.MONGODB_URI)) issue("MONGODB_URI", "must include a database user and password (see deploy/README.md)");
  // Bookings carry customers' names, phones and addresses.
  for (const key of ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "OTP_PEPPER", "CRON_SECRET", "RAZORPAY_WEBHOOK_SECRET"]) {
    if (env[key] && PLACEHOLDER.test(env[key])) issue(key, "looks like a placeholder — generate a random value");
  }
  if (!env.ADMIN_LOGIN_KEY) issue("ADMIN_LOGIN_KEY", "is required in production (secret admin sign-in URL)");
  else if (PLACEHOLDER.test(env.ADMIN_LOGIN_KEY)) issue("ADMIN_LOGIN_KEY", "looks like a placeholder — generate a random value");
  if (env.OTP_PEPPER === env.JWT_ACCESS_SECRET || env.OTP_PEPPER === env.JWT_REFRESH_SECRET) issue("OTP_PEPPER", "must differ from the JWT secrets");
  if (env.RAZORPAY_WEBHOOK_SECRET && env.RAZORPAY_WEBHOOK_SECRET.length < 16) issue("RAZORPAY_WEBHOOK_SECRET", "must be at least 16 characters");
}

function loadEnv(source = process.env) {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join("\n")}`);
  }
  const env = parsed.data;
  return Object.freeze({
    ...env,
    isProd: env.NODE_ENV === "production",
    isTest: env.NODE_ENV === "test",
    mailEnabled: Boolean(env.SMTP_USER && env.SMTP_PASS),
    MAIL_FROM: env.MAIL_FROM || `${env.MAIL_FROM_NAME} <${env.SMTP_USER || "no-reply@manushyam.com"}>`,
    INDIAPOST_SENDER_PIN: env.INDIAPOST_SENDER_PIN || env.SHIPROCKET_PICKUP_PIN,
    // Whether the sender PIN was set itself (otherwise it follows the Shiprocket pickup PIN, also when that is changed in Settings).
    indiaPostSenderPinSet: Boolean(env.INDIAPOST_SENDER_PIN),
    SUPPORT_EMAIL: env.SUPPORT_EMAIL || env.SMTP_USER || "care@manushyam.com",
    corsOrigins: env.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean),
  });
}

// Safe to run with, but worth fixing. Logged once at startup.
function configWarnings(env) {
  const warnings = [];
  if (env.isProd && !env.SETTINGS_ENCRYPTION_KEY) {
    warnings.push("SETTINGS_ENCRYPTION_KEY isn't set — secrets saved in Admin → Settings → Integrations are encrypted with a key derived from JWT_ACCESS_SECRET, so rotating that secret means re-entering them");
  }
  return warnings;
}

module.exports = { loadEnv, configWarnings, integrationShape, integrationIssues };
