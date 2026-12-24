const { User } = require("../Models/User");
const otp = require("./otp");
const { sendOtpEmail } = require("./mailer");
const { AppError } = require("../Utils/AppError");

function maskEmail(email) {
  const [name, domain] = String(email).split("@");
  return `${name.slice(0, 2)}${"•".repeat(Math.max(1, name.length - 2))}@${domain}`;
}

// Risky admin actions (deleting accounts or orders) are confirmed with a 6-digit code emailed to the
// signed-in admin. The payload pins the code to one target, so it can't be reused for another.
async function sendAdminCode(req, purpose, payload, label = "code") {
  const admin = await User.findById(req.user.id).select("email");
  if (!admin?.email) throw new AppError(409, "NO_ADMIN_EMAIL", `This admin account has no email set, so a ${label} can’t be sent.`);
  const { challenge, code } = await otp.createChallenge({ purpose, email: admin.email, user: admin._id, payload });
  await sendOtpEmail({ to: admin.email, code, purpose });
  return { challengeId: challenge.challengeId, email: maskEmail(admin.email), expiresIn: otp.OTP_TTL_MS / 1000 };
}

// Checks the code and that it was issued for exactly this payload. Throws on any mismatch.
async function checkAdminCode(req, purpose, { challengeId, code }, expected, again = "Please start again.") {
  if (!challengeId || !code) throw AppError.badRequest(`A confirmation code is required. ${again}`);
  const admin = await User.findById(req.user.id).select("email");
  const challenge = await otp.verifyChallenge({ challengeId, purpose, email: admin?.email, code });
  // A code only works for the admin it was emailed to.
  if (challenge.email !== admin?.email) throw new AppError(400, "OTP_MISMATCH", `This code was issued to a different admin. ${again}`);
  const payload = challenge.payload ?? {};
  for (const [k, v] of Object.entries(expected)) {
    if (payload[k] !== v) throw new AppError(400, "OTP_MISMATCH", `This code was issued for a different request. ${again}`);
  }
  return challenge;
}

module.exports = { sendAdminCode, checkAdminCode, maskEmail };
