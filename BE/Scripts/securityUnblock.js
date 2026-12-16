// Emergency unblock from the server shell, e.g. when an admin blocked their own office network:
//   npm run security:unblock -- 203.0.113.7
// Removes every block rule whose address or range covers the IP (or equals the given CIDR).
require("dotenv").config({ quiet: true });
const { loadEnv } = require("../Config/env");
const { connectDB, disconnectDB } = require("../Config/db");
const { IpRule } = require("../Models/Security");
const { parseTarget, covers } = require("../Services/security");

/* eslint-disable no-console -- CLI output */
(async () => {
  const input = process.argv[2];
  const parsed = parseTarget(input);
  if (!parsed) throw new Error("Usage: npm run security:unblock -- <ip or cidr>");
  const env = loadEnv();
  await connectDB(env.MONGODB_URI);
  const rules = await IpRule.find({ kind: "block" }).lean();
  const hits = rules.filter((r) => r.target === parsed.target || (parsed.prefix === null && parseTarget(r.target) && covers(parseTarget(r.target), parsed.target)));
  if (hits.length) await IpRule.deleteMany({ _id: { $in: hits.map((r) => r._id) } });
  console.log(hits.length ? `Removed ${hits.length} rule(s): ${hits.map((r) => r.target).join(", ")}` : `No block rule covers ${parsed.target}`);
  console.log("Running servers pick this up within 30 seconds.");
  await disconnectDB();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
