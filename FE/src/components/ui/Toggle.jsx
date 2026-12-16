import { cn } from "../../lib/cn";

// On/off switch for the storefront (cookie settings). Same look as the admin Toggle, but animated with a
// CSS transition so the shopper bundle doesn't pull in the animation library.
export function Toggle({ checked, onChange, label, disabled, hideLabel = false }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={hideLabel ? label : undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-[40px] items-center gap-2.5 text-sm text-cocoa-900 disabled:opacity-50"
    >
      <span className={cn("relative flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200", checked ? "bg-leaf-800" : "bg-sand-500")}>
        <span className={cn("h-5 w-5 rounded-full bg-ivory shadow-[0_1px_3px_rgba(0,0,0,0.25)] transition-transform duration-200 ease-out motion-reduce:transition-none", checked && "translate-x-5")} />
      </span>
      {!hideLabel && label}
    </button>
  );
}
