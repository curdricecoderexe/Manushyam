import { Link, Outlet } from "react-router";
import { ShieldCheck, Truck, Lock } from "lucide-react";
import { useAppearance } from "../../lib/appearance";
import { FESTIVE } from "../../lib/season";
import { FestiveHang, Snowfall } from "../../components/festive/Festive";

export function AuthLayout() {
  const logoIvory = useAppearance("logoLight").src;
  const panel = useAppearance("authPanel");
  return (
    <div className="flex min-h-screen flex-col bg-cream-100 lg:flex-row">
      {FESTIVE && <Snowfall />}
      <aside className="relative flex min-h-[248px] flex-col justify-between gap-6 overflow-hidden bg-cocoa-950 px-5 pb-14 pt-5 lg:min-h-[300px] lg:w-[46%] lg:px-14 lg:py-10">
        <img src={panel.src} alt="" className="absolute inset-0 h-full w-full object-cover opacity-60 lg:opacity-55" />
        <div className="absolute inset-0 bg-gradient-to-b from-cocoa-950/30 via-cocoa-950/50 to-cocoa-950/95 lg:from-cocoa-950/20 lg:via-transparent lg:to-cocoa-950/90" aria-hidden="true" />
        {FESTIVE && <FestiveHang />}
        <Link to="/" aria-label="Manushyam home" className="relative self-start">
          <img src={logoIvory} alt="Manushyam" className="h-11 w-auto lg:h-14" />
        </Link>
        <div className="relative flex max-w-md flex-col gap-2 text-ivory lg:gap-3">
          <p className="font-display text-[clamp(2rem,8vw,3.25rem)] leading-[1.05]">Rooted in Ritual.</p>
          <p className="hidden text-[#E9DEC9] lg:block">Track orders, save addresses, and get first access to new Ayurvedic launches.</p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-2 text-[13px] text-gold-400">
            <li className="flex items-center gap-1.5"><ShieldCheck className="h-4 w-4" aria-hidden="true" />OTP-secured login</li>
            <li className="flex items-center gap-1.5"><Truck className="h-4 w-4" aria-hidden="true" />Delivery across India</li>
          </ul>
        </div>
      </aside>
      <main id="main" className="relative z-[1] -mt-8 flex flex-1 justify-center rounded-t-[28px] bg-cream-100 px-5 pb-10 pt-7 shadow-[0_-12px_32px_rgba(20,13,7,.18)] lg:mt-0 lg:items-center lg:rounded-none lg:py-12 lg:shadow-none">
        <span className="absolute left-1/2 top-2.5 h-1 w-10 -translate-x-1/2 rounded-full bg-sand-400 lg:hidden" aria-hidden="true" />
        <div className="flex w-full max-w-[440px] flex-col gap-6">
          <Outlet />
          <p className="flex items-center justify-center gap-1.5 text-center text-[13px] text-ink-500">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            Protected by OTP verification &amp; encrypted sessions
          </p>
        </div>
      </main>
    </div>
  );
}
