// Create or update an admin account. Safe for production.
//
//   # With env vars (non-interactive, e.g. in deployment scripts):
//   ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='StrongPassw0rd!' ADMIN_NAME='Your Name' \
//     npm run admin:create
//
//   # Interactive (prompts for anything missing; the password is read without echo):
//   npm run admin:create
//
// Re-running updates the account: sets the role to "admin", resets the password to the given value,
// clears any lockout and signs out existing sessions.
/* eslint-disable no-console -- CLI output */
require("dotenv").config();

const readline = require("readline");
const { loadEnv } = require("../Config/env");
const { connectDB, disconnectDB } = require("../Config/db");
const { User } = require("../Models/User");
const { hashPassword } = require("../Services/password");
const { logger } = require("../Utils/logger");

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function prompt(question, { hide = false } = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (!hide) return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
  // Password prompt without echoing. Writes asterisks to confirm typing.
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    const onData = (char) => {
      const s = char.toString("utf8");
      if (s === "\r" || s === "\n" || s === "\u0004") {
        process.stdout.write("\n");
        stdin.removeListener("data", onData);
        rl.close();
        resolve(buffer.trim());
      } else if (s === "\u0003") {
        process.stdout.write("\n");
        process.exit(130);
      } else if (s === "\b" || s === "\x7f") {
        if (buffer.length) { buffer = buffer.slice(0, -1); process.stdout.write("\b \b"); }
      } else {
        buffer += s;
        process.stdout.write("*");
      }
    };
    let buffer = "";
    stdin.on("data", onData);
  });
}

function validatePassword(p) {
  if (!p || p.length < 8) return "Password must be at least 8 characters";
  if (!/[A-Za-z]/.test(p)) return "Password must include at least one letter";
  if (!/[0-9]/.test(p)) return "Password must include at least one number";
  if (p.length > 128) return "Password must be at most 128 characters";
  return null;
}

async function main() {
  const env = loadEnv();

  let email = (process.env.ADMIN_EMAIL || process.argv[2] || "").trim().toLowerCase();
  let password = process.env.ADMIN_PASSWORD || process.argv[3] || "";
  let name = (process.env.ADMIN_NAME || process.argv[4] || "").trim();

  // Prompt for anything missing.
  while (!EMAIL.test(email)) {
    email = (await prompt("Admin email: ")).toLowerCase();
    if (!EMAIL.test(email)) console.error("  → Enter a valid email address.");
  }
  while (!name || name.length < 2) {
    name = await prompt("Admin display name: ");
    if (!name || name.length < 2) console.error("  → Enter a name (2+ characters).");
  }
  let pwError = validatePassword(password);
  while (pwError) {
    password = await prompt("Admin password (hidden): ", { hide: true });
    pwError = validatePassword(password);
    if (pwError) console.error(`  → ${pwError}.`);
  }

  await connectDB(env.MONGODB_URI);

  const existing = await User.findOne({ email }).select("role").lean();
  const user = await User.findOneAndUpdate(
    { email },
    {
      $set: {
        name,
        role: "admin",
        passwordHash: await hashPassword(password),
        isActive: true,
        emailVerifiedAt: new Date(),
        failedLoginCount: 0,
      },
      $unset: { lockUntil: "", deletedAt: "", blockedAt: "", blockedReason: "", blockedBy: "" },
      $inc: { tokenVersion: 1 },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  logger.info(
    { email: user.email, role: user.role, action: existing ? "updated" : "created" },
    `Admin account ${existing ? "updated" : "created"}`
  );

  const url = env.ADMIN_LOGIN_KEY
    ? `${env.APP_URL.replace(/\/$/, "")}/admin-login#${env.ADMIN_LOGIN_KEY}`
    : null;
  console.log("");
  console.log(`  Email:    ${user.email}`);
  console.log(`  Role:     admin`);
  if (url) console.log(`  Sign in:  ${url}`);
  else console.log("  Sign in:  set ADMIN_LOGIN_KEY in the server env, then visit /admin-login#<key>");

  await disconnectDB();
}

main().catch(async (err) => {
  logger.fatal({ err: err.message }, "Admin create failed");
  await disconnectDB().catch(() => {});
  process.exit(1);
});
