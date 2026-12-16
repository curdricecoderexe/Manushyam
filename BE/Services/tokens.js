const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { RefreshToken } = require("../Models/RefreshToken");
const { getEnv } = require("../Config/runtime");
const { AppError } = require("../Utils/AppError");

const ACCESS_TTL = "15m";
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REFRESH_COOKIE = "mm_rt";
const JWT_OPTS = { issuer: "manushyam-api", audience: "manushyam-web", algorithm: "HS256" };

function signAccessToken(user) {
  return jwt.sign({ sub: user._id.toString(), role: user.role, tv: user.tokenVersion }, getEnv().JWT_ACCESS_SECRET, {
    ...JWT_OPTS,
    expiresIn: ACCESS_TTL,
  });
}

function verifyAccessToken(token) {
  // Pinning the algorithm rejects alg:none and algorithm-confusion tokens.
  return jwt.verify(token, getEnv().JWT_ACCESS_SECRET, { ...JWT_OPTS, algorithms: ["HS256"] });
}

function hashToken(token) {
  return crypto.createHmac("sha256", getEnv().JWT_REFRESH_SECRET).update(token).digest("hex");
}

async function issueRefreshToken(user, { familyId, req }) {
  const token = crypto.randomBytes(48).toString("base64url");
  await RefreshToken.create({
    user: user._id,
    familyId: familyId ?? crypto.randomUUID(),
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    userAgent: req?.get?.("user-agent")?.slice(0, 300),
    ip: req?.ip,
  });
  return token;
}

// A browser that reloads or navigates while a refresh is in flight never receives the rotated cookie
// and presents the old one again. Within this window, from the same IP and browser, that is not
// treated as theft: the family gets another token instead of being revoked.
const REUSE_GRACE_MS = 30 * 1000;

function withinReuseGrace(doc, req) {
  if (!doc.rotatedAt || doc.revokedAt || Date.now() - doc.rotatedAt.getTime() > REUSE_GRACE_MS) return false;
  const ua = req?.get?.("user-agent")?.slice(0, 300) || "";
  return Boolean(req?.ip) && doc.ip === req.ip && (doc.userAgent || "") === ua;
}

// Rotates a refresh token. Reuse of an already-rotated token revokes the whole session family
// (except a same-browser retry within REUSE_GRACE_MS).
async function rotateRefreshToken(token, req) {
  if (!token) throw AppError.unauthorized("Session expired. Please sign in again.");
  const doc = await RefreshToken.findOne({ tokenHash: hashToken(token) });
  if (!doc || doc.expiresAt < new Date()) throw AppError.unauthorized("Session expired. Please sign in again.");

  if (withinReuseGrace(doc, req)) return doc;
  if (doc.rotatedAt || doc.revokedAt) {
    await RefreshToken.updateMany({ familyId: doc.familyId, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date() } });
    req?.log?.warn({ userId: doc.user.toString(), familyId: doc.familyId }, "Refresh token reuse detected — session revoked");
    require("./security").recordEvent(req, { type: "auth.token_reuse", severity: "critical", user: doc.user, details: { familyId: doc.familyId } });
    throw AppError.unauthorized("Session expired. Please sign in again.");
  }

  // Atomic claim so two concurrent refreshes can't both succeed with the same token.
  const claimed = await RefreshToken.findOneAndUpdate({ _id: doc._id, rotatedAt: { $exists: false } }, { $set: { rotatedAt: new Date() } });
  if (!claimed) {
    // Lost a race with a concurrent refresh from the same browser (two tabs loading at once).
    const now = await RefreshToken.findById(doc._id);
    if (now && withinReuseGrace(now, req)) return now;
    throw AppError.unauthorized("Session expired. Please sign in again.");
  }
  return doc;
}

async function revokeFamilyByToken(token) {
  if (!token) return;
  const doc = await RefreshToken.findOne({ tokenHash: hashToken(token) });
  if (doc) await RefreshToken.updateMany({ familyId: doc.familyId }, { $set: { revokedAt: new Date() } });
}

async function revokeAllForUser(userId) {
  await RefreshToken.updateMany({ user: userId, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date() } });
}

function refreshCookieOptions() {
  const env = getEnv();
  return {
    httpOnly: true,
    secure: env.isProd,
    sameSite: "strict",
    path: "/api/auth",
    maxAge: REFRESH_TTL_MS,
  };
}

module.exports = {
  REUSE_GRACE_MS,
  signAccessToken,
  verifyAccessToken,
  issueRefreshToken,
  rotateRefreshToken,
  revokeFamilyByToken,
  revokeAllForUser,
  refreshCookieOptions,
  REFRESH_COOKIE,
};
