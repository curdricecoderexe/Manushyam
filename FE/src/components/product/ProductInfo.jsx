import { PathIcon } from "../ui/icons";
import { ICONS } from "../ui/icon-paths";
import { cn } from "../../lib/cn";
import { FREE_FROM_LABELS } from "../../data/content";

// Presentational pieces of the product page, shared by the storefront and the admin live preview.

export function LeafList({ items, className }) {
  return (
    <ul className={cn("flex flex-col gap-2.5 text-[15px]", className)}>
      {items.map((b) => (
        <li key={b} className="flex items-center gap-3">
          <PathIcon d={ICONS.leafSprig} size={18} strokeWidth={1.5} className="text-gold-600" />
          {b}
        </li>
      ))}
    </ul>
  );
}

export function FreeFromGrid({ flags }) {
  if (!flags.length) return null;
  return (
    <ul className="grid grid-cols-2 content-start gap-x-2.5 gap-y-[18px] rounded-lg border border-sand-400 bg-cream-100 p-5 sm:grid-cols-3" aria-label="Free from">
      {flags.map((f) => (
        <li key={f} className="flex items-center gap-2.5 text-[13px] leading-tight text-cocoa-900">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-sand-500 bg-cream-50 text-leaf-800">
            <PathIcon d={ICONS.leafSprig} size={20} strokeWidth={1.5} />
          </span>
          {FREE_FROM_LABELS[f]}
        </li>
      ))}
    </ul>
  );
}

export function StockNote({ inStock }) {
  return inStock ? (
    <span className="flex items-center gap-1.5 text-[13px] text-leaf-800">
      <span className="h-2 w-2 rounded-full bg-leaf-800" aria-hidden="true" />
      In stock — ships in 24 hours
    </span>
  ) : (
    <span className="text-[13px] font-medium text-danger-600">Out of stock</span>
  );
}
