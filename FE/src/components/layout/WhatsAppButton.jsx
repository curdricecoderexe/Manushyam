import { CONTACT } from "../../data/site";

const WA_GLYPH = "M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3zm4.4 12.4c-.2.5-1.1 1-1.6 1-.4.1-.9.1-1.5-.1-.3-.1-.8-.3-1.4-.5-2.4-1-4-3.5-4.1-3.6-.1-.2-1-1.3-1-2.5s.6-1.8.9-2c.2-.3.5-.3.6-.3h.5c.2 0 .4 0 .5.4l.7 1.7c.1.1.1.3 0 .4l-.3.4-.3.3c-.1.1-.2.3-.1.5.1.2.6 1 1.3 1.6.9.8 1.6 1 1.8 1.1.2.1.4.1.5-.1l.7-.8c.2-.2.3-.2.5-.1l1.6.8c.2.1.4.2.4.3.1.1.1.6-.1 1.1z";

// Rectangular tab attached to the right edge, halfway down. Icon only on phones so it covers less content.
export function WhatsAppButton() {
  return (
    <a
      href={`https://wa.me/${CONTACT.whatsapp}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Chat with us on WhatsApp"
      className="fixed right-0 top-1/2 z-40 flex min-h-12 w-11 -translate-y-1/2 flex-col items-center justify-center gap-2 rounded-l-md bg-whatsapp py-2.5 text-cocoa-900 shadow-lg transition-[width] hover:w-[52px] hover:text-cocoa-900 md:w-12 md:py-4 md:hover:w-14"
    >
      <svg width="26" height="26" viewBox="0 0 24 24" fill="#fff" aria-hidden="true">
        <path d={WA_GLYPH} />
      </svg>
      <span className="hidden rotate-180 text-sm font-semibold tracking-wide [writing-mode:vertical-rl] md:block">WhatsApp</span>
    </a>
  );
}
