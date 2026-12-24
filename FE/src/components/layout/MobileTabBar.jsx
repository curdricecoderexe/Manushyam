import { NavLink } from "react-router";
import { Home, Heart, ShoppingBag, Package, User } from "lucide-react";
import { useAuth } from "../../auth/context";
import { useCart } from "../../cart/context";
import { cn } from "../../lib/cn";

// Phones: app-style tab bar fixed to the bottom of every store page.
// The cart badge is decorative: the header cart link already announces the count.
export function MobileTabBar() {
  const { status, user } = useAuth();
  const { count } = useCart();
  const signedIn = status === "authenticated";
  const staff = signedIn && user.role !== "customer";
  const tabs = [
    { to: "/", label: "Home", Icon: Home, end: true },
    { to: "/wishlist", label: "Wishlist", Icon: Heart },
    { to: "/cart", label: "Cart", Icon: ShoppingBag, badge: count },
    { to: staff ? "/admin/orders" : "/account/orders", label: "Orders", Icon: Package },
    { to: staff ? "/admin" : signedIn ? "/account" : "/login", label: signedIn ? "Account" : "Sign in", Icon: User, end: true },
  ];
  return (
    <nav aria-label="App" className="fixed inset-x-0 bottom-0 z-40 border-t border-sand-400 bg-cream-50 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_rgba(74,44,12,.08)] md:hidden">
      <ul className="grid grid-cols-5">
        {tabs.map(({ to, label, Icon, end, badge }) => (
          <li key={label}>
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) => cn("flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold", isActive ? "text-brown-700" : "text-ink-500 hover:text-cocoa-900")}
            >
              {({ isActive }) => (
                <>
                  <span className="relative">
                    <Icon className="h-[22px] w-[22px]" strokeWidth={isActive ? 2.2 : 1.7} aria-hidden="true" />
                    {badge > 0 && (
                      <span className="absolute -right-2.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-brown-700 px-1 text-[10px] font-semibold text-white ring-2 ring-cream-50" aria-hidden="true">
                        {badge > 99 ? "99+" : badge}
                      </span>
                    )}
                  </span>
                  {label}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
