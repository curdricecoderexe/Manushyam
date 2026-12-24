import { Link } from "react-router";
import { cn } from "../../lib/cn";

// Segmented control: the active side is a raised pill.
export function AuthTabs({ active }) {
  const tab = (key, to, label) => (
    <Link
      to={to}
      aria-current={active === key ? "page" : undefined}
      className={cn(
        "relative flex min-h-[44px] items-center justify-center rounded-full text-center font-serif text-[17px] transition-colors duration-200",
        active === key ? "bg-cream-50 text-cocoa-900 shadow-[0_2px_10px_rgba(74,44,12,.14)]" : "text-ink-500 hover:text-cocoa-900"
      )}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Account" className="grid grid-cols-2 gap-1 rounded-full border border-sand-400 bg-cream-200 p-1">
      {tab("login", "/login", "Sign in")}
      {tab("register", "/register", "Create account")}
    </nav>
  );
}
