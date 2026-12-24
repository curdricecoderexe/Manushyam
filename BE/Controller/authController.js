const crypto = require("crypto");
const { User } = require("../Models/User");
const { OtpChallenge } = require("../Models/OtpChallenge");
const { hashPassword, verifyPassword } = require("../Services/password");
const otp = require("../Services/otp");
const tokens = require("../Services/tokens");
const mailer = require("../Services/mailer");
const { enqueue } = require("../Services/mailQueue");
const { invalidateUser } = require("../Services/userCache");
const { AppError } = require("../Utils/AppError");
const { recordEvent, getSettings: getSecuritySettings } = require("../Services/security");

const MAX_FAILED_LOGINS = 8;
const LOCK_MS = 15 * 60 * 1000;

function maskEmail(email) {
  const [local, domain] = email.split("@");
  return `${local.slice(0, 2)}${"•".repeat(Math.max(1, local.length - 2))}@${domain}`;
}

// Wrong or locked verification codes are security events; the original error is rethrown.
async function verifyOrRecord(req, args) {
  try {
    return await otp.verifyChallenge(args);
  } catch (err) {
    if (err instanceof AppError) {
      const locked = err.code === "OTP_LOCKED";
      recordEvent(req, { type: locked ? "auth.otp_locked" : "auth.otp_failed", severity: locked ? "high" : "medium", email: args.email, details: { purpose: args.purpose } });
    }
    throw err;
  }
}

async function startSession(res, user, req, familyId) {
  const accessToken = tokens.signAccessToken(user);
  const refreshToken = await tokens.issueRefreshToken(user, { familyId, req });
  res.cookie(tokens.REFRESH_COOKIE, refreshToken, tokens.refreshCookieOptions());
  return { user: user.toPublic(), accessToken };
}

// --- Registration: details → emailed code → account created ---------------------------------

async function registerStart(req, res) {
  const { name, email, password } = req.body;
  const existing = await User.exists({ email });
  // Hashed in both branches and emails are queued, so neither the answer nor its timing reveals registered emails.
  const passwordHash = await hashPassword(password);
  if (existing) {
    enqueue("account-exists", () => mailer.sendAccountExistsEmail({ to: email }));
    return res.status(202).json({ challengeId: crypto.randomUUID(), email: maskEmail(email), expiresIn: otp.OTP_TTL_MS / 1000 });
  }
  const { challenge, code } = await otp.createChallenge({ purpose: "register", email, payload: { name, passwordHash } });
  enqueue("otp-register", () => mailer.sendOtpEmail({ to: email, code, purpose: "register" }));
  return res.status(202).json({ challengeId: challenge.challengeId, email: maskEmail(email), expiresIn: otp.OTP_TTL_MS / 1000 });
}

async function registerVerify(req, res) {
  const challenge = await verifyOrRecord(req, { ...req.body, purpose: "register" });
  const { name, passwordHash } = challenge.payload || {};
  let user;
  try {
    user = await User.create({ name, email: challenge.email, passwordHash, emailVerifiedAt: new Date(), lastLoginAt: new Date() });
  } catch (err) {
    if (err.code === 11000) throw AppError.conflict("An account with this email already exists. Please sign in.");
    throw err;
  }
  recordEvent(req, { type: "auth.login", severity: "info", user: user._id, email: user.email, details: { method: "register" } });
  return res.status(201).json(await startSession(res, user, req));
}

// --- Login: password → (emailed code) → session ----------------------------------------------

// Staff and admins sign in only at the secret admin URL (ADMIN_LOGIN_KEY); the shopper page refuses them.
// Without the key (local dev, tests) everyone signs in on the shopper page and the admin endpoint is closed.
function adminKeyMatches(env, key) {
  if (!env.ADMIN_LOGIN_KEY || typeof key !== "string") return false;
  const digest = (v) => crypto.createHash("sha256").update(v).digest();
  return crypto.timingSafeEqual(digest(key), digest(env.ADMIN_LOGIN_KEY));
}

async function login(req, res) {
  return passwordLogin(req, res, "store");
}

async function adminLogin(req, res) {
  const { key, ...credentials } = req.body;
  if (!adminKeyMatches(req.app.locals.env, key)) {
    recordEvent(req, { type: "auth.admin_key_invalid", severity: "medium", email: credentials.email });
    throw AppError.notFound(`Route ${req.method} ${req.path} not found`);
  }
  req.body = credentials;
  return passwordLogin(req, res, "admin");
}

async function passwordLogin(req, res, entry) {
  const { email, password } = req.body;
  const user = await User.findOne({ email }).select("+passwordHash +failedLoginCount +lockUntil");
  const invalidCredentials = () => new AppError(401, "INVALID_CREDENTIALS", "Email or password is incorrect.");

  // The password is always checked first, so every answer below takes the same time.
  const ok = await verifyPassword(password, user?.passwordHash);

  // Wrong door: team accounts don't exist on the shopper page (once ADMIN_LOGIN_KEY is set) and customers don't
  // exist on the admin page. Answered like an unknown email, before any failure counting or lock check, so the
  // public page can neither lock a team account nor reveal one.
  const isTeam = Boolean(user) && user.role !== "customer";
  const wrongDoor = Boolean(user) && (entry === "admin" ? !isTeam : isTeam && Boolean(req.app.locals.env.ADMIN_LOGIN_KEY));
  if (wrongDoor) {
    const reason = entry === "admin" ? "customer_on_admin_login" : "team_on_store_login";
    recordEvent(req, { type: "auth.login_failed", severity: "medium", user: user._id, email, details: { reason } });
    throw invalidCredentials();
  }

  // Locked accounts get the same answer as a wrong password (no account discovery); the owner was emailed when
  // the lock started.
  if (user?.lockUntil && user.lockUntil > new Date()) {
    recordEvent(req, { type: "auth.login_failed", severity: "medium", user: user._id, email, details: { reason: "locked" } });
    throw invalidCredentials();
  }

  if (user && ok && user.blockedAt && !user.deletedAt) {
    recordEvent(req, { type: "auth.login_failed", severity: "medium", user: user._id, email, details: { reason: "blocked" } });
    throw new AppError(403, "ACCOUNT_BLOCKED", "This account has been blocked. Contact support.");
  }
  if (!user || !ok || !user.isActive || user.deletedAt) {
    if (user && !ok) {
      const failed = (user.failedLoginCount || 0) + 1;
      const update = failed >= MAX_FAILED_LOGINS ? { failedLoginCount: 0, lockUntil: new Date(Date.now() + LOCK_MS) } : { failedLoginCount: failed };
      await User.updateOne({ _id: user._id }, { $set: update });
      if (update.lockUntil) {
        recordEvent(req, { type: "auth.locked", severity: "high", user: user._id, email, details: { attempts: MAX_FAILED_LOGINS } });
        enqueue("account-locked", () => mailer.sendAccountLockedEmail({ to: user.email, minutes: LOCK_MS / 60000 }));
      }
    }
    recordEvent(req, { type: "auth.login_failed", severity: "low", user: user?._id, email, details: { reason: !user ? "unknown_email" : !ok ? "bad_password" : "inactive" } });
    throw invalidCredentials();
  }

  if (user.failedLoginCount || user.lockUntil) {
    await User.updateOne({ _id: user._id }, { $set: { failedLoginCount: 0 }, $unset: { lockUntil: 1 } });
  }

  // Staff and admins always confirm with an emailed code (second factor). Customers do when the admin has it on in
  // Admin → Security → Blocklist & settings (default: on).
  const securitySettings = await getSecuritySettings().catch(() => ({ customerLoginOtp: true }));
  const needsOtp = isTeam || securitySettings.customerLoginOtp;
  if (needsOtp) {
    const { challenge, code } = await otp.createChallenge({ purpose: "login", email: user.email, user: user._id });
    enqueue("otp-login", () => mailer.sendOtpEmail({ to: user.email, code, purpose: "login" }));
    return res.json({ otpRequired: true, challengeId: challenge.challengeId, email: maskEmail(user.email), expiresIn: otp.OTP_TTL_MS / 1000 });
  }

  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  recordEvent(req, { type: "auth.login", severity: "info", user: user._id, email: user.email, details: { method: "password" } });
  return res.json({ otpRequired: false, ...(await startSession(res, user, req)) });
}

async function loginVerify(req, res) {
  const challenge = await verifyOrRecord(req, { ...req.body, purpose: "login" });
  const user = await User.findById(challenge.user);
  if (!user || !user.isActive || user.deletedAt) throw new AppError(401, "INVALID_CREDENTIALS", "This account is not available.");
  user.lastLoginAt = new Date();
  await user.save();
  recordEvent(req, { type: "auth.login", severity: "info", user: user._id, email: user.email, details: { method: "otp" } });
  return res.json(await startSession(res, user, req));
}

async function resendCode(req, res) {
  const { challenge, code } = await otp.resendChallenge(req.body.challengeId);
  enqueue("otp-resend", () => mailer.sendOtpEmail({ to: challenge.email, code, purpose: challenge.purpose }));
  return res.json({ ok: true, expiresIn: otp.OTP_TTL_MS / 1000 });
}

// --- Session ------------------------------------------------------------------------------------

async function refresh(req, res) {
  const old = await tokens.rotateRefreshToken(req.cookies?.[tokens.REFRESH_COOKIE], req);
  const user = await User.findById(old.user);
  if (!user || !user.isActive || user.deletedAt) {
    res.clearCookie(tokens.REFRESH_COOKIE, { ...tokens.refreshCookieOptions(), maxAge: undefined });
    throw AppError.unauthorized("Session expired. Please sign in again.");
  }
  return res.json(await startSession(res, user, req, old.familyId));
}

async function logout(req, res) {
  await tokens.revokeFamilyByToken(req.cookies?.[tokens.REFRESH_COOKIE]);
  res.clearCookie(tokens.REFRESH_COOKIE, { ...tokens.refreshCookieOptions(), maxAge: undefined });
  return res.status(204).end();
}

// --- Password reset ----------------------------------------------------------------------------

const RESET_RESPONSE = { message: "If an account exists for this email, we’ve sent a 6-digit reset code." };

async function forgotPassword(req, res) {
  const { email } = req.body;
  const user = await User.findOne({ email, isActive: true, deletedAt: { $exists: false } });
  if (user) {
    const recent = await OtpChallenge.exists({ email, purpose: "reset", consumedAt: { $exists: false }, lastSentAt: { $gt: new Date(Date.now() - otp.RESEND_COOLDOWN_MS) } });
    if (!recent) {
      try {
        const { code } = await otp.createChallenge({ purpose: "reset", email, user: user._id });
        // Queued: awaiting SMTP only for real accounts would let response time reveal them.
        enqueue("otp-reset", () => mailer.sendOtpEmail({ to: email, code, purpose: "reset" }));
      } catch (err) {
        // Over the hourly cap: answer exactly as for an unknown email, so the limit can't reveal accounts.
        if (err.code !== "OTP_SEND_LIMIT") throw err;
      }
    }
  }
  return res.status(202).json(RESET_RESPONSE);
}

async function resetPassword(req, res) {
  const { email, code, password } = req.body;
  const challenge = await verifyOrRecord(req, { purpose: "reset", email, code });
  const passwordHash = await hashPassword(password);
  await User.updateOne(
    { _id: challenge.user },
    { $set: { passwordHash, failedLoginCount: 0 }, $unset: { lockUntil: 1 }, $inc: { tokenVersion: 1 } }
  );
  await tokens.revokeAllForUser(challenge.user);
  invalidateUser(challenge.user);
  recordEvent(req, { type: "auth.password_reset", severity: "info", user: challenge.user, email });
  enqueue("password-changed", () => mailer.sendPasswordChangedEmail({ to: email }));
  return res.json({ message: "Your password has been reset. Please sign in." });
}

module.exports = { registerStart, registerVerify, login, adminLogin, loginVerify, resendCode, refresh, logout, forgotPassword, resetPassword, startSession };
