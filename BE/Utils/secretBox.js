const crypto = require("crypto");

// AES-256-GCM for secrets kept in the database (Shiprocket password, webhook token…).
// Stored as "v1:<iv>:<tag>:<ciphertext>" (base64url). The key comes from SETTINGS_ENCRYPTION_KEY,
// or is derived from JWT_ACCESS_SECRET when that isn't set.
const PREFIX = "v1";

function keyFrom(env) {
  const material = env.SETTINGS_ENCRYPTION_KEY || env.JWT_ACCESS_SECRET;
  if (!material) throw new Error("No key material for stored secrets");
  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(material), Buffer.from("manushyam-settings"), Buffer.from("integration-secrets"), 32));
}

// 16-byte GCM tag is the only size we produce or accept; pinning it stops short-tag forgeries.
const AUTH_TAG_LENGTH = 16;

function seal(plain, env) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFrom(env), iv, { authTagLength: AUTH_TAG_LENGTH });
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return [PREFIX, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(":");
}

// Throws if the value was sealed with another key or was tampered with.
function open(sealed, env) {
  const [version, iv, tag, data] = String(sealed).split(":");
  if (version !== PREFIX || !iv || !tag || data === undefined) throw new Error("Unrecognised secret format");
  const tagBuf = Buffer.from(tag, "base64url");
  if (tagBuf.length !== AUTH_TAG_LENGTH) throw new Error("Unrecognised secret format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFrom(env), Buffer.from(iv, "base64url"), { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(tagBuf);
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

module.exports = { seal, open };
