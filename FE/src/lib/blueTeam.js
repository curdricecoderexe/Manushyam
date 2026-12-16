// Labels for Blue team ops (mirrors BE Models/Incident.js and Services/detections.js).

export const INCIDENT_STATUS_LABEL = { open: "Open", investigating: "Investigating", contained: "Contained", resolved: "Resolved", false_positive: "False positive" };
export const INCIDENT_STATUS_TONE = { open: "red", investigating: "amber", contained: "blue", resolved: "green", false_positive: "grey" };
export const ACTIVE_STATUSES = ["open", "investigating", "contained"];

export const THREAT_LEVELS = {
  severe: { tone: "red", hint: "Critical incident open — act now" },
  high: { tone: "red", hint: "High-severity incident open" },
  elevated: { tone: "amber", hint: "Incidents to review" },
  guarded: { tone: "blue", hint: "Background attack noise only" },
  low: { tone: "green", hint: "All quiet" },
};

export const POSTURE_STATUS = {
  pass: { label: "Pass", tone: "green" },
  warn: { label: "Needs attention", tone: "amber" },
  fail: { label: "Failing", tone: "red" },
  info: { label: "Info", tone: "grey" },
};

export const ACTION_LABEL = {
  block_ips: "Block IPs",
  sign_out_users: "Sign accounts out",
  suspend_users: "Suspend accounts",
};

export const TIMELINE_LABEL = { created: "Detected", activity: "Activity", status: "Status", assign: "Assignment", severity: "Severity", note: "Note", action: "Response" };

export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// "42 min" / "3.5 h" / "2 d" for response-time metrics given in minutes.
export function formatMinutes(min) {
  if (min === null || min === undefined) return "—";
  if (min < 60) return `${Math.max(0, Math.round(min))} min`;
  if (min < 48 * 60) return `${(min / 60).toFixed(min < 600 ? 1 : 0)} h`;
  return `${Math.round(min / 1440)} d`;
}

// Five sequential buckets (0 = no activity) relative to the busiest cell.
export function bucket(value, max) {
  if (!value || !max) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4)));
}
