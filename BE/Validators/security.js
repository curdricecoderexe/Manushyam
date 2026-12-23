const { z } = require("zod");
const { EVENT_TYPES, SEVERITIES } = require("../Models/Security");
const { INCIDENT_STATUSES } = require("../Models/Incident");

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");
const page = z.coerce.number().int().min(1).max(1000).default(1);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
// Address or CIDR characters only; parseTarget() does the real validation.
const ipish = z.string().trim().max(64).regex(/^[0-9a-fA-F:.]+(\/\d{1,3})?$/, "Enter an IP address or CIDR range");

const eventQuery = z
  .object({
    type: z.enum(EVENT_TYPES).optional(),
    category: z.enum(["auth", "threat", "ip"]).optional(),
    severity: z.enum(SEVERITIES).optional(),
    ip: ipish.optional(),
    user: objectId.optional(),
    email: z.string().trim().toLowerCase().max(254).optional(),
    from: day.optional(),
    to: day.optional(),
    page,
  })
  .strict();

const ruleId = z.string().regex(/^[a-z0-9-]{2,40}$/, "Unknown detection");
const text = (max) => z.string().trim().min(1, "Required").max(max);

const blueTeam = {
  socQuery: z.object({ hours: z.coerce.number().int().refine((h) => [24, 168, 720].includes(h), "Use 24, 168 or 720").default(168) }).strict(),
  incidentQuery: z
    .object({
      status: z.enum([...INCIDENT_STATUSES, "active", "closed"]).optional(),
      severity: z.enum(SEVERITIES).optional(),
      detection: z.string().regex(/^[a-z0-9-]{2,40}$/).optional(),
      q: z.string().trim().max(120).optional(),
      page,
    })
    .strict(),
  incidentUpdate: z
    .object({
      status: z.enum(INCIDENT_STATUSES).optional(),
      severity: z.enum(SEVERITIES).optional(),
      assignee: objectId.nullable().optional(),
      resolution: z.string().trim().max(1000).optional(),
    })
    .strict()
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to change" }),
  incidentNote: z.object({ text: text(1000) }).strict(),
  incidentCreate: z
    .object({
      title: text(200),
      severity: z.enum(SEVERITIES),
      summary: z.string().trim().max(500).optional(),
      ips: z.array(ipish).max(20).optional(),
      emails: z.array(z.string().trim().toLowerCase().email().max(254)).max(20).optional(),
    })
    .strict(),
  incidentAction: z
    .object({
      action: z.enum(["block_ips", "sign_out_users", "suspend_users"]),
      // block_ips only: omit (or 0) for a permanent block.
      hours: z.number().int().min(0).max(8760).optional(),
    })
    .strict(),
  ruleParam: z.object({ rule: ruleId }).strict(),
  detectionUpdate: z
    .object({ enabled: z.boolean().optional(), threshold: z.number().int().min(1).max(10000).optional() })
    .strict()
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to change" }),
  iocQuery: z.object({ days: z.coerce.number().int().min(1).max(90).default(7), format: z.enum(["json", "csv", "txt"]).default("json") }).strict(),
};

const schemas = {
  ...blueTeam,
  idParam: z.object({ id: objectId }).strict(),
  overviewQuery: z.object({ hours: z.coerce.number().int().refine((h) => [24, 168, 720].includes(h), "Use 24, 168 or 720").default(24) }).strict(),
  eventQuery,
  exportQuery: eventQuery.omit({ page: true }),
  ipQuery: z.object({ ip: ipish }).strict(),
  rulesQuery: z.object({ kind: z.enum(["block", "allow"]).optional(), q: z.string().trim().max(64).regex(/^[0-9a-fA-F:./]*$/).optional() }).strict(),
  ruleCreate: z
    .object({
      kind: z.enum(["block", "allow"]),
      target: ipish,
      reason: z.string().trim().max(300).optional(),
      // Omit (or 0) for a permanent rule.
      hours: z.number().int().min(0).max(8760).optional(),
    })
    .strict(),
  settingsUpdate: z
    .object({
      autoBlock: z.boolean(),
      threshold: z.number().int().min(5).max(1000),
      windowMinutes: z.number().int().min(1).max(1440),
      blockHours: z.number().int().min(0).max(8760),
      blockScanners: z.boolean(),
      alertAdmins: z.boolean(),
      customerLoginOtp: z.boolean(),
    })
    .partial()
    .strict(),
};

module.exports = { schemas };
