import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { ShoppingBag, MapPin, ShieldCheck, Bell, Lock, LogOut, ChevronDown, X } from "lucide-react";
import { useAuth } from "../../auth/context";
import { cn } from "../../lib/cn";
import { Seo } from "../../components/Seo";

const TABS = [
  // /account itself shows the orders list too.
  { to: "/account/orders", label: "My orders", icon: ShoppingBag, alsoActiveAt: "/account" },
  { to: "/account/addresses", label: "Addresses", icon: MapPin },
  { to: "/account/profile", label: "Profile & security", icon: ShieldCheck },
  { to: "/account/notifications", label: "Notifications", icon: Bell },
  { to: "/account/privacy", label: "Privacy & data", icon: Lock },
];

function matchTab(pathname) {
  return TABS.find((t) => pathname === t.to || pathname.startsWith(`${t.to}/`) || t.alsoActiveAt === pathname) ?? TABS[0];
}

export function AccountLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const initials = user.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const [sheetOpen, setSheetOpen] = useState(false);
  const current = matchTab(pathname);
  const CurrentIcon = current.icon;
  // Close the sheet whenever the route changes (the chosen tab navigates).
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current !== pathname) {
      lastPath.current = pathname;
      setSheetOpen(false);
    }
  }, [pathname]);

  async function signOut() {
    setSheetOpen(false);
    await logout();
    navigate("/", { replace: true });
  }

  return (
    <div className="container-page py-9">
      <Seo title="My account" noindex />
      <div className="mb-7 flex flex-wrap items-center gap-4">
        <span className="flex h-[60px] w-[60px] items-center justify-center rounded-full bg-[#EAD3C0] font-serif text-[22px] text-cocoa-900" aria-hidden="true">
          {initials}
        </span>
        <div>
          <h1 className="text-[clamp(1.75rem,3vw,2.375rem)] leading-tight">Namaste, {user.name.split(" ")[0]}</h1>
          <p className="text-sm text-ink-500">{user.email}</p>
        </div>
      </div>
      <div className="flex flex-col gap-7 md:flex-row md:items-start">
        {/* Mobile: a single "Section: <current> ▾" button that opens a bottom sheet.
            Desktop (md+): the classic vertical sidebar. */}
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          aria-haspopup="menu"
          aria-expanded={sheetOpen}
          className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-sand-400 bg-cream-50 px-4 font-serif text-cocoa-900 md:hidden"
        >
          <span className="flex items-center gap-3">
            <CurrentIcon className="h-[18px] w-[18px] shrink-0 text-brown-700" strokeWidth={1.6} aria-hidden="true" />
            <span className="truncate">{current.label}</span>
          </span>
          <ChevronDown className="h-4 w-4 text-ink-500" aria-hidden="true" />
        </button>

        <nav aria-label="Account" className="hidden shrink-0 flex-col gap-0.5 rounded-lg border border-sand-400 bg-cream-50 p-2.5 md:flex md:w-[250px]">
          {TABS.map(({ to, label, icon: Icon, end, alsoActiveAt }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              aria-current={alsoActiveAt === pathname ? "page" : undefined}
              className={({ isActive }) =>
                cn(
                  "flex min-h-12 items-center gap-3 rounded-lg px-3.5 font-serif",
                  isActive || alsoActiveAt === pathname ? "bg-cream-300 text-cocoa-900" : "text-ink-700 hover:bg-cream-200 hover:text-cocoa-900"
                )
              }
            >
              <Icon className="h-[18px] w-[18px] text-brown-700" strokeWidth={1.6} aria-hidden="true" />
              {label}
            </NavLink>
          ))}
          <button type="button" onClick={signOut} className="mt-1.5 flex min-h-12 items-center gap-3 rounded-lg border-t border-sand-400 px-3.5 font-serif text-danger-600 hover:bg-danger-50">
            <LogOut className="h-[18px] w-[18px]" strokeWidth={1.6} aria-hidden="true" />
            Log out
          </button>
        </nav>

        {/* Mobile bottom sheet. Dim backdrop + rounded panel that slides up from the bottom. */}
        {sheetOpen && (
          <div role="dialog" aria-modal="true" aria-label="Account sections" className="fixed inset-0 z-50 md:hidden">
            <button type="button" aria-label="Close menu" onClick={() => setSheetOpen(false)} className="absolute inset-0 bg-cocoa-950/50" />
            <div className="absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-sand-400 bg-cream-50 p-3 pb-6 shadow-[0_-12px_32px_rgba(20,13,7,.18)]">
              <div className="mb-2 flex items-center justify-between px-2">
                <span className="font-serif text-sm text-ink-500">Go to</span>
                <button type="button" onClick={() => setSheetOpen(false)} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-full text-ink-700 hover:bg-cream-200">
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <nav aria-label="Account sections" className="flex flex-col gap-0.5">
                {TABS.map(({ to, label, icon: Icon, end, alsoActiveAt }) => (
                  <NavLink
                    key={to}
                    to={to}
                    end={end}
                    aria-current={alsoActiveAt === pathname ? "page" : undefined}
                    className={({ isActive }) =>
                      cn(
                        "flex min-h-12 items-center gap-3 rounded-lg px-3.5 font-serif",
                        isActive || alsoActiveAt === pathname ? "bg-cream-300 text-cocoa-900" : "text-ink-700 hover:bg-cream-200 hover:text-cocoa-900"
                      )
                    }
                  >
                    <Icon className="h-[18px] w-[18px] text-brown-700" strokeWidth={1.6} aria-hidden="true" />
                    {label}
                  </NavLink>
                ))}
                <button type="button" onClick={signOut} className="mt-2 flex min-h-12 items-center gap-3 rounded-lg border-t border-sand-400 px-3.5 pt-3 font-serif text-danger-600 hover:bg-danger-50">
                  <LogOut className="h-[18px] w-[18px]" strokeWidth={1.6} aria-hidden="true" />
                  Log out
                </button>
              </nav>
            </div>
          </div>
        )}
        <section className="min-w-0 flex-1">
          <Outlet />
        </section>
      </div>
    </div>
  );
}
