import { Link } from "react-router";
import { useAppearance } from "../../lib/appearance";
import { Leaf, BadgeCheck, Heart, ChevronDown } from "lucide-react";
import { FOOTER_LINKS } from "../../data/site";
import { NewsletterForm } from "../engagement/NewsletterForm";
import { openCookieSettings } from "../../lib/consent";
import { useQuery } from "../../lib/query";
import { FESTIVE } from "../../lib/season";
import { StringLights } from "../festive/Festive";

// Each logo can be replaced in Admin → Homepage & content → Images.
const PAYMENT_SLOTS = ["paymentVisa", "paymentMastercard", "paymentRupay", "paymentUpi"];

function PaymentLogo({ slot }) {
  const { src, alt } = useAppearance(slot);
  return (
    <li className="flex h-8 w-[52px] items-center justify-center rounded-md border border-sand-400 bg-white px-1.5 shadow-sm">
      <img src={src} alt={alt} className="max-h-[18px] w-full object-contain" loading="lazy" />
    </li>
  );
}
const PROMISES = [
  // Two lines each, so the three labels line up in the narrow column.
  { label: ["100%", "Ayurvedic"], Icon: Leaf },
  { label: ["Made in", "India"], Icon: BadgeCheck },
  { label: ["Cruelty", "Free"], Icon: Heart },
];

// Links come from Admin → Settings → Social media; a network without a link isn't shown.
const SOCIALS = [
  { key: "instagram", label: "Instagram", d: "M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM17.5 6.5h.01" },
  { key: "facebook", label: "Facebook", d: "M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v6h4v-6h3l1-4h-4V8z" },
  { key: "youtube", label: "YouTube", d: "M6 5h12a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V9a4 4 0 0 1 4-4zM10 9l5 3-5 3z" },
  { key: "x", label: "X", d: "M4 4l6.5 8.5L4 20M20 4l-6.5 7.5M9 4H4l11 16h5z" },
  { key: "linkedin", label: "LinkedIn", d: "M4 9h4v11H4zM6 3.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM11 9h4v1.6a4 4 0 0 1 6 3.4v6h-4v-5.5a2 2 0 0 0-4 0V20h-2z" },
  { key: "pinterest", label: "Pinterest", d: "M9 21l2.5-10M10 15c4 1 8-1 8-6a6 6 0 0 0-12 0c0 1.5.5 2.7 1.3 3.4" },
];

export function Footer() {
  const logo = useAppearance("logo").src;
  const links = useQuery("/api/settings").data?.settings?.social ?? {};
  const socials = SOCIALS.filter((s) => /^https:\/\//.test(links[s.key] ?? ""));
  return (
    <footer className="relative border-t border-sand-400 bg-cream-200">
      {FESTIVE && (
        <>
          <StringLights className="absolute inset-x-0 top-0" />
          <p className="pt-10 text-center font-serif text-xl italic text-gold-700 sm:text-2xl">Merry Christmas &amp; a Happy New Year</p>
        </>
      )}
      <div className="container-page grid grid-cols-1 gap-8 pb-10 pt-12 sm:grid-cols-2 sm:gap-10 sm:py-16 lg:grid-cols-[1.3fr_1fr_1fr_1fr_1.5fr]">
        <div className="flex flex-col gap-4">
          <img src={logo} alt="Manushyam" className="h-14 w-auto self-start" />
          <p className="text-sm leading-relaxed text-ink-500">Ayurvedic anti-hairfall therapy for men and women. Rooted in ancient wisdom. Powered by nature.</p>
          {socials.length > 0 && (
          <ul className="flex flex-wrap gap-2.5">
            {socials.map((s) => (
              <li key={s.key}>
                <a href={links[s.key]} target="_blank" rel="noopener noreferrer" aria-label={s.label} className="flex h-10 w-10 items-center justify-center rounded-full bg-brown-700 text-white hover:bg-brown-800 hover:text-white">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={s.d} />
                  </svg>
                </a>
              </li>
            ))}
          </ul>
          )}
        </div>
        {/* Phones: one tap-to-open group per column. */}
        <div className="-my-2 divide-y divide-sand-400 border-y border-sand-400 sm:hidden">
          {FOOTER_LINKS.map((col) => (
            <details key={col.title} className="group">
              <summary className="flex min-h-[54px] cursor-pointer list-none items-center justify-between font-serif text-[17px] text-cocoa-900 [&::-webkit-details-marker]:hidden">
                {col.title}
                <ChevronDown className="h-5 w-5 text-ink-500 transition-transform duration-200 group-open:rotate-180" aria-hidden="true" />
              </summary>
              <nav aria-label={col.title} className="grid grid-cols-2 gap-x-4 pb-4 text-sm">
                {col.links.map((l) => (
                  <Link key={l.label} to={l.to} className="flex min-h-[40px] items-center text-ink-500 hover:text-gold-700">
                    {l.label}
                  </Link>
                ))}
              </nav>
            </details>
          ))}
        </div>
        {FOOTER_LINKS.map((col) => (
          <nav key={col.title} aria-label={col.title} className="hidden flex-col gap-2.5 text-sm sm:flex">
            <h2 className="mb-1 text-[17px]">{col.title}</h2>
            {col.links.map((l) => (
              <Link key={l.label} to={l.to} className="text-ink-500 hover:text-gold-700">
                {l.label}
              </Link>
            ))}
          </nav>
        ))}
        <div className="flex flex-col gap-3">
          <h2 className="text-[17px]">Stay Connected</h2>
          <p className="-mt-1 text-[13px] text-ink-500">Subscribe for offers, tips &amp; updates.</p>
          <NewsletterForm source="footer" stacked />
          <ul aria-label="Our promise" className="grid grid-cols-3 divide-x divide-sand-400 rounded-lg border border-sand-400 bg-cream-100 py-3 text-center text-xs font-medium text-cocoa-900">
            {PROMISES.map(({ label: [top, bottom], Icon }) => (
              <li key={top} className="flex flex-col items-center gap-1.5 px-2">
                <Icon className="h-5 w-5 text-gold-600" strokeWidth={1.5} aria-hidden="true" />
                <span className="flex flex-col leading-tight">
                  <span>{top}</span> <span>{bottom}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="border-t border-sand-400">
        <div className="container-page flex flex-wrap items-center justify-center gap-4 py-5 text-center text-xs text-ink-500 sm:justify-between sm:text-left">
          <span className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            <span>© {new Date().getFullYear()} Manushyam Wellness Pvt. Ltd. All rights reserved.</span>
            <button type="button" onClick={openCookieSettings} className="min-h-[32px] font-semibold text-ink-700 underline underline-offset-4 hover:text-gold-700">
              Cookie settings
            </button>
          </span>
          <ul className="flex items-center gap-2" aria-label="Accepted payments">
            {PAYMENT_SLOTS.map((slot) => (
              <PaymentLogo key={slot} slot={slot} />
            ))}
          </ul>
          <span>
            Secure payments powered by <strong className="italic text-[#0C2451]">Razorpay</strong>
          </span>
        </div>
      </div>
    </footer>
  );
}
