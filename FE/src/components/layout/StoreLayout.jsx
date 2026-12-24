import { useEffect } from "react";
import { Outlet, ScrollRestoration, useLocation } from "react-router";
import { Header } from "./Header";
import { Footer } from "./Footer";
import { ChatWidget } from "../chat/ChatWidget";
import { MobileTabBar } from "./MobileTabBar";
import { IntroLoader } from "./IntroLoader";
import { MiniCart } from "../cart/MiniCart";
import { AnalyticsTracker, CookieConsent } from "../privacy/CookieConsent";
import { Toaster } from "../../toast/ToastProvider";
import { useToast } from "../../toast/context";
import { signalPrerenderReady } from "../../lib/query";
import { FESTIVE } from "../../lib/season";
import { Snowfall } from "../festive/Festive";

export function StoreLayout() {
  const { toasts, dismiss } = useToast();
  const { pathname } = useLocation();
  // Pages without API data are ready for a prerender snapshot as soon as they render.
  useEffect(() => signalPrerenderReady(), [pathname]);
  // Phones: bottom padding leaves room for the phone tab bar.
  return (
    <div className="flex min-h-screen flex-col bg-cream-100 pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">
      <IntroLoader />
      <Header />
      <main id="main" className="flex-1" tabIndex={-1}>
        <Outlet />
      </main>
      <Footer />
      {FESTIVE && !/^\/(checkout|account)/.test(pathname) && <Snowfall />}
      <ChatWidget />
      <MobileTabBar />
      <MiniCart />
      <CookieConsent />
      <AnalyticsTracker />
      <Toaster toasts={toasts} onDismiss={dismiss} />
      <ScrollRestoration />
    </div>
  );
}
