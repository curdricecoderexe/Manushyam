// Creates (or resets) local test accounts: `npm run seed:dev-users`. Development only — refuses to
// run in production. Re-running resets each account's password, role and any lockout.
//
// Accounts: admin@example.com, staff@example.com, customer@example.com. No password is stored in the
// code: set DEV_SEED_PASSWORD in your local BE/.env to choose one, otherwise a random password is made
// on each run and printed in this terminal. Sign-in codes are printed in the API log while SMTP_USER is empty.
require("dotenv").config();
const crypto = require("crypto");

const { loadEnv } = require("../Config/env");
const { connectDB, disconnectDB } = require("../Config/db");
const { User } = require("../Models/User");
const { Address } = require("../Models/Address");
const { hashPassword } = require("../Services/password");
const { logger } = require("../Utils/logger");

const ACCOUNTS = [
  { role: "admin", name: "Asha Admin", email: "admin@example.com", phone: "9876500001" },
  { role: "staff", name: "Sunil Staff", email: "staff@example.com", phone: "9876500002" },
  { role: "customer", name: "Chitra Customer", email: "customer@example.com", phone: "9876500003" },
];

async function main() {
  const env = loadEnv();
  if (env.isProd) throw new Error("seed:dev-users is for local development only");
  // Test accounts belong on a developer's own machine: refuse any database that isn't local.
  const host = (() => {
    try {
      return new URL(env.MONGODB_URI.replace(/^mongodb(\+srv)?:/, "http:")).hostname;
    } catch {
      return "";
    }
  })();
  if (!["localhost", "127.0.0.1", "::1", "mongo"].includes(host)) throw new Error(`seed:dev-users only runs against a local database (got ${host || "an unparseable URI"})`);
  // A chosen password must still pass the password rules (8+ characters with a letter and a number).
  const password = process.env.DEV_SEED_PASSWORD || `Dev-${crypto.randomBytes(9).toString("base64url")}1a`;
  await connectDB(env.MONGODB_URI);

  for (const a of ACCOUNTS) {
    const user = await User.findOneAndUpdate(
      { email: a.email },
      {
        $set: { name: a.name, role: a.role, phone: a.phone, passwordHash: await hashPassword(password), isActive: true, emailVerifiedAt: new Date(), failedLoginCount: 0 },
        $unset: { lockUntil: "", deletedAt: "" },
        // Bumping the token version signs out any old sessions for this account.
        $inc: { tokenVersion: 1 },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    // Give the customer a saved address so checkout works straight away.
    if (a.role === "customer" && !(await Address.exists({ user: user._id }))) {
      await Address.create({ user: user._id, label: "Home", fullName: a.name, phone: a.phone, line1: "12 MG Road", line2: "Ashok Nagar", city: "Bengaluru", state: "Karnataka", pincode: "560001", isDefault: true });
    }
    logger.info({ role: a.role, email: a.email }, "Dev account ready");
  }
  await disconnectDB();
  // Printed straight to this terminal (never to the log) so it can be copied to sign in.
  process.stdout.write(`\nDev accounts ready. Password for all three: ${password}\n${process.env.DEV_SEED_PASSWORD ? "(from DEV_SEED_PASSWORD)" : "(random; set DEV_SEED_PASSWORD in BE/.env to keep one)"}\n`);
}

main().catch(async (err) => {
  logger.fatal({ err: err.message }, "Dev user seed failed");
  await disconnectDB().catch(() => {});
  process.exit(1);
});
