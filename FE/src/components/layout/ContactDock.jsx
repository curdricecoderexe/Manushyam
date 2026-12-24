import { CONTACT } from "../../data/site";
import { dockItem, dockLabel } from "../../lib/dock";

const WA_GLYPH = "M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3zm4.4 12.4c-.2.5-1.1 1-1.6 1-.4.1-.9.1-1.5-.1-.3-.1-.8-.3-1.4-.5-2.4-1-4-3.5-4.1-3.6-.1-.2-1-1.3-1-2.5s.6-1.8.9-2c.2-.3.5-.3.6-.3h.5c.2 0 .4 0 .5.4l.7 1.7c.1.1.1.3 0 .4l-.3.4-.3.3c-.1.1-.2.3-.1.5.1.2.6 1 1.3 1.6.9.8 1.6 1 1.8 1.1.2.1.4.1.5-.1l.7-.8c.2-.2.3-.2.5-.1l1.6.8c.2.1.4.2.4.3.1.1.1.6-.1 1.1z";

// The contact dock: chat (when given) and WhatsApp, as tabs stacked on the right edge, near the bottom
// (above the phone tab bar, and above a page's sticky buy bar via --dock-bottom).
export function ContactDock({ children }) {
  return (
    <div role="group" aria-label="Contact us" className="fixed bottom-[var(--dock-bottom)] right-0 z-40 flex flex-col items-end gap-2 md:bottom-8">
      {children}
      <a href={`https://wa.me/${CONTACT.whatsapp}`} target="_blank" rel="noopener noreferrer" aria-label="Chat with us on WhatsApp" className={dockItem("whatsapp")}>
        <svg width="26" height="26" viewBox="0 0 24 24" fill="#fff" aria-hidden="true">
          <path d={WA_GLYPH} />
        </svg>
        <span className={dockLabel}>WhatsApp</span>
      </a>
    </div>
  );
}
