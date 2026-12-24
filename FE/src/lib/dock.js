import { cn } from "./cn";

// Height of the phone tab bar; the layout, the chat panel and the product buy bar all sit above it.
export const TAB_BAR_OFFSET = "calc(3.5rem + env(safe-area-inset-bottom))";

// One tab of the contact dock on the right edge. Icon only on phones so it covers less content; label added on desktop.
export const dockItem = (tone) =>
  cn(
    "relative flex min-h-12 w-11 flex-col items-center justify-center gap-2 rounded-l-md py-2.5 text-sm font-semibold tracking-wide shadow-lg transition-[width] hover:w-[52px] md:min-h-[140px] md:w-12 md:py-4 md:hover:w-14",
    tone === "whatsapp" ? "bg-whatsapp text-cocoa-900 hover:text-cocoa-900" : "bg-brown-700 text-white",
  );
export const dockLabel = "hidden rotate-180 [writing-mode:vertical-rl] md:block";
