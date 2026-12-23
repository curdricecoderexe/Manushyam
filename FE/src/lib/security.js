// Labels and tones for the security center (mirrors BE Models/Security.js).

export const SEVERITIES = ["info", "low", "medium", "high", "critical"];
export const SEVERITY_LABEL = { info: "Info", low: "Low", medium: "Medium", high: "High", critical: "Critical" };
export const SEVERITY_TONE = { info: "grey", low: "blue", medium: "amber", high: "red", critical: "red" };

export const EVENT_LABEL = {
  "auth.login": "Signed in",
  "auth.login_failed": "Failed sign-in",
  "auth.locked": "Account locked",
  "auth.admin_key_invalid": "Wrong admin sign-in link",
  "auth.otp_failed": "Wrong verification code",
  "auth.otp_locked": "Verification code locked",
  "auth.password_reset": "Password reset",
  "auth.token_reuse": "Stolen session token reused",
  "auth.forced_logout": "Signed out by an admin",
  "access.denied": "Denied admin access",
  "rate.limited": "Rate limit hit",
  "threat.sqli": "SQL injection",
  "threat.nosqli": "NoSQL injection",
  "threat.xss": "Cross-site scripting",
  "threat.traversal": "Path traversal",
  "threat.cmdi": "Command injection",
  "threat.probe": "Vulnerability probe",
  "threat.scanner": "Attack tool",
  "ip.blocked_request": "Blocked IP tried again",
  "ip.auto_blocked": "IP auto-blocked",
};
export const EVENT_TYPES = Object.keys(EVENT_LABEL);
export const eventLabel = (type) => EVENT_LABEL[type] ?? type;

export const CATEGORY_OPTIONS = [
  ["", "All events"],
  ["auth", "Sign-ins & accounts"],
  ["threat", "Attacks"],
  ["ip", "IP blocking"],
];

export const RANGE_OPTIONS = [
  ["24", "Last 24 hours"],
  ["168", "Last 7 days"],
  ["720", "Last 30 days"],
];

export const BLOCK_DURATIONS = [
  ["1", "1 hour"],
  ["24", "24 hours"],
  ["168", "7 days"],
  ["720", "30 days"],
  ["0", "Permanently"],
];

const IP_RX = /^[0-9a-fA-F:.]+$/;
export const looksLikeIp = (s) => Boolean(s) && IP_RX.test(s) && (s.includes(".") || s.includes(":"));
export const looksLikeTarget = (s) => /^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(s ?? "") && (s.includes(".") || s.includes(":"));

// Short browser/OS summary for a User-Agent string.
export function describeAgent(ua) {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : /curl|wget|python|go-http|java|okhttp|axios|node/i.test(ua) ? "Script/tool" : "Other";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

// Regional-indicator flag for a two-letter country code.
export function flag(code) {
  if (!code || !/^[A-Z]{2}$/.test(code)) return "";
  return String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

export function timeAgo(value, now = Date.now()) {
  if (!value) return "—";
  const s = Math.max(0, Math.round((now - new Date(value).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function expiryLabel(expiresAt) {
  if (!expiresAt) return "Never";
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return "Expired";
  const h = Math.round(ms / 3600000);
  return h < 1 ? "in < 1 h" : h < 48 ? `in ${h} h` : `in ${Math.round(h / 24)} days`;
}
