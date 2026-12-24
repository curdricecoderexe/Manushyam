const crypto = require("crypto");
const { OtpChallenge } = require("../Models/OtpChallenge");
const { getEnv } = require("../Config/runtime");
const { AppError } = require("../Utils/AppError");

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 30 * 1000;
const MAX_SENDS = 5;
// New challenges per email and purpose per hour and per day. Each allows MAX_ATTEMPTS guesses in total
// (resending a code keeps the count), so brute force of the 6-digit code is capped at 50 guesses an hour
// and 100 a day per email.
const MAX_CHALLENGES_PER_HOUR = 10;
const MAX_CHALLENGES_PER_DAY = 20;
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

function generateCode() {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}

function hashCode(code) {
  return crypto.createHash("sha256").update(`${code}:${getEnv().OTP_PEPPER}`).digest("hex");
}

function safeEqualHex(a, b) {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// Creates a challenge and returns { challenge, code }. The caller emails the code.
async function createChallenge({ purpose, email, user, payload }) {
  const [recent, today] = await Promise.all([
    OtpChallenge.countDocuments({ email, purpose, createdAt: { $gt: new Date(Date.now() - HOUR_MS) } }),
    OtpChallenge.countDocuments({ email, purpose, createdAt: { $gt: new Date(Date.now() - DAY_MS) } }),
  ]);
  if (recent >= MAX_CHALLENGES_PER_HOUR) throw new AppError(429, "OTP_SEND_LIMIT", "Too many codes requested. Please try again in an hour.");
  if (today >= MAX_CHALLENGES_PER_DAY) throw new AppError(429, "OTP_SEND_LIMIT", "Too many codes requested today. Please try again tomorrow.");
  // One live challenge per email+purpose: starting again retires the old one (kept, so the hourly
  // cap above can count it; the TTL index purges it later).
  await OtpChallenge.updateMany({ email, purpose, consumedAt: { $exists: false } }, { $set: { consumedAt: new Date(), attempts: MAX_ATTEMPTS } });
  const code = generateCode();
  const now = new Date();
  const challenge = await OtpChallenge.create({
    challengeId: crypto.randomUUID(),
    purpose,
    email,
    user,
    payload,
    codeHash: hashCode(code),
    lastSentAt: now,
    expiresAt: new Date(now.getTime() + OTP_TTL_MS),
  });
  return { challenge, code };
}

// Issues a fresh code for an existing challenge, respecting a cooldown and a send cap.
async function resendChallenge(challengeId) {
  const challenge = await OtpChallenge.findOne({ challengeId, consumedAt: { $exists: false } });
  if (!challenge || challenge.expiresAt < new Date()) throw AppError.badRequest("This code has expired. Please start again.");
  const wait = challenge.lastSentAt.getTime() + RESEND_COOLDOWN_MS - Date.now();
  if (wait > 0) throw new AppError(429, "OTP_COOLDOWN", `Please wait ${Math.ceil(wait / 1000)} seconds before requesting a new code.`);
  if (challenge.sendCount >= MAX_SENDS) throw new AppError(429, "OTP_SEND_LIMIT", "Too many codes requested. Please start again later.");
  // A new code does not reset the guess count: a challenge allows MAX_ATTEMPTS guesses in total.
  if (challenge.attempts >= MAX_ATTEMPTS) throw new AppError(429, "OTP_LOCKED", "Too many incorrect attempts. Please start again.");
  const code = generateCode();
  challenge.codeHash = hashCode(code);
  challenge.lastSentAt = new Date();
  challenge.sendCount += 1;
  challenge.expiresAt = new Date(Date.now() + OTP_TTL_MS);
  await challenge.save();
  return { challenge, code };
}

// Verifies a code. Wrong guesses are counted atomically; after MAX_ATTEMPTS the challenge is dead.
async function verifyChallenge({ challengeId, purpose, email, code }) {
  const filter = { purpose, consumedAt: { $exists: false }, expiresAt: { $gt: new Date() } };
  if (challengeId) filter.challengeId = challengeId;
  else filter.email = email;

  const challenge = await OtpChallenge.findOneAndUpdate(
    { ...filter, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { new: true }
  ).select("+payload");

  const invalid = AppError.badRequest("The code is incorrect or has expired.");
  if (!challenge) throw invalid;

  if (!safeEqualHex(challenge.codeHash, hashCode(String(code)))) {
    if (challenge.attempts >= MAX_ATTEMPTS) {
      throw new AppError(429, "OTP_LOCKED", "Too many incorrect attempts. Please start again.");
    }
    throw invalid;
  }

  // Consume once — a second request with the same code loses this race.
  const consumed = await OtpChallenge.findOneAndUpdate(
    { _id: challenge._id, consumedAt: { $exists: false } },
    { $set: { consumedAt: new Date() } },
    { new: true }
  );
  if (!consumed) throw invalid;
  return challenge;
}

module.exports = { createChallenge, resendChallenge, verifyChallenge, hashCode, OTP_TTL_MS, MAX_ATTEMPTS, RESEND_COOLDOWN_MS, MAX_CHALLENGES_PER_HOUR };
