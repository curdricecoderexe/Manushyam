// Shared by the Users list, the user drawer and the full profile page.
export const ROLE_TONE = { admin: "purple", staff: "blue", customer: "grey" };
export const ROLE_LABEL = { admin: "Admin", staff: "Staff", customer: "Customer" };

export function statusOf(u) {
  if (u.deletedAt) return { label: "Deleted", tone: "red" };
  if (u.blockedAt) return { label: "Blocked", tone: "red" };
  return u.isActive ? { label: "Active", tone: "green" } : { label: "Inactive", tone: "amber" };
}

