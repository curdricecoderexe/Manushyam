import { useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, CircleAlert, Eye, LayoutGrid, Monitor, Smartphone, Tablet } from "lucide-react";
import { ProductGallery } from "../product/ProductGallery";
import { ProductCard } from "../product/ProductCard";
import { LeafList, StockNote } from "../product/ProductInfo";
import { infoSections } from "../product/productSections";
import { Tabs } from "../ui/Tabs";
import { PathIcon } from "../ui/icons";
import { ICONS } from "../ui/icon-paths";
import { buttonVariants } from "../ui/button-variants";
import { AUDIENCE_LABELS } from "../../data/content";
import { cn, formatPaise } from "../../lib/cn";

// The storefront product page, drawn from the editor's current values (same components as /solutions/:slug).
// `wide` mirrors the store's md breakpoint (768px): gallery and details side by side, 55/45.
function PagePreview({ product, wide = false }) {
  const [tab, setTab] = useState("description");
  const sections = infoSections(product);
  return (
    <div className={cn("gap-6", wide ? "grid grid-cols-[55fr_45fr] items-start gap-x-10 gap-y-10" : "flex flex-col")}>
      <ProductGallery key={product.images.map((i) => i.url).join("|")} images={product.images} name={product.name} badge={product.badges[0]} />
      <section aria-label="Purchase" className="flex flex-col gap-4">
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-gold-700">
          {AUDIENCE_LABELS[product.audience]}
          {product.badges[0] ? ` · ${product.badges[0]}` : ""}
        </span>
        <h3 className="text-[30px] leading-[1.12] text-cocoa-900">{product.name}</h3>
        {product.tagline && <p className="-mt-2 text-[15px] italic text-ink-500">{product.tagline}</p>}
        <div className="flex flex-wrap items-baseline gap-3">
          <span className="font-serif text-[30px] font-bold text-brown-700">{formatPaise(product.price)}</span>
          {product.mrp > product.price && <s className="text-ink-500">{formatPaise(product.mrp)}</s>}
          {product.discountPercent > 0 && <span className="rounded-sm bg-leaf-50 px-2 py-0.5 text-[13px] font-semibold text-leaf-800">{product.discountPercent}% off</span>}
          <span className="text-[13px] text-ink-500">Inclusive of all taxes</span>
        </div>
        {product.variants.length > 1 && (
          <ul aria-label="Sizes" className="flex flex-wrap gap-2">
            {product.variants.map((v, i) => (
              <li key={`${v.sku}-${i}`} className={cn("rounded-full border px-3.5 py-1.5 text-sm", v.isDefault ? "border-brown-700 bg-cream-100 font-semibold text-cocoa-900" : "border-sand-400 text-ink-700", v.stock === 0 && "line-through opacity-60")}>
                {v.label} · {formatPaise(v.price)}
              </li>
            ))}
          </ul>
        )}
        {product.description[0] ? <p className="text-[17px]">{product.description[0]}</p> : <p className="text-[15px] italic text-ink-500">The first description paragraph appears here.</p>}
        {product.benefits.length > 0 && <LeafList items={product.benefits} />}
        <div className="h-px bg-sand-400" />
        <StockNote inStock={product.inStock} />
        <div inert className="grid grid-cols-2 gap-3" aria-hidden="true">
          <span className={cn(buttonVariants({ variant: "brown" }), "min-h-12", !product.inStock && "opacity-50")}>
            <PathIcon d={ICONS.bag} size={20} strokeWidth={1.6} /> Add to Cart
          </span>
          <span className={cn(buttonVariants({ variant: "green" }), "min-h-12", !product.inStock && "opacity-50")}>Buy Now</span>
        </div>
      </section>
      <section aria-label="Product details" className={cn("rounded-lg border border-sand-400 bg-cream-50 px-4 pb-6 pt-1", wide && "col-span-2 px-7 pb-8 pt-2")}>
        <Tabs label="Product information" tabs={sections} value={sections.some((s) => s.id === tab) ? tab : "description"} onChange={setTab} />
      </section>
    </div>
  );
}

const VIEWS = [
  { id: "page", label: "Page", icon: Monitor },
  { id: "card", label: "Card", icon: LayoutGrid },
];

export const PHONE_WIDTH = 390;
const DEVICES = [
  { id: "mobile", label: "Mobile", icon: Smartphone, width: PHONE_WIDTH },
  { id: "tablet", label: "Tablet", icon: Tablet, width: 820 },
  { id: "desktop", label: "Desktop", icon: Monitor, width: 1280 },
];

// Renders its children at `deviceWidth` and scales the whole thing down (or up to 1) so it fits
// the available horizontal space. The outer div gets the scaled height so surrounding layout flows
// correctly instead of overlapping the next element.
function ScaledFrame({ deviceWidth, padding = 0, children }) {
  const outerRef = useRef(null);
  const innerRef = useRef(null);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    if (!outerRef.current || !innerRef.current) return undefined;
    const recompute = () => {
      const available = outerRef.current.clientWidth - padding * 2;
      const s = Math.min(1, available / deviceWidth);
      const innerH = innerRef.current.scrollHeight;
      setScale(s);
      setHeight(innerH * s);
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(outerRef.current);
    ro.observe(innerRef.current);
    return () => ro.disconnect();
  }, [deviceWidth, padding]);

  return (
    <div ref={outerRef} className="relative w-full" style={{ height: height + padding * 2, padding }}>
      <div
        ref={innerRef}
        className="origin-top-left bg-cream-50"
        style={{ width: deviceWidth, transform: `scale(${scale})` }}
      >
        {children}
      </div>
    </div>
  );
}

function PreviewBody({ product, view, deviceWidth }) {
  // Phones get a light device outline with a speaker slot; tablet and desktop are a plain page.
  const isPhone = deviceWidth <= 500;
  return (
    <ScaledFrame deviceWidth={deviceWidth} padding={isPhone ? 4 : 0}>
      <div
        className={cn(
          "storefront-preview overflow-hidden bg-cream-50",
          isPhone ? "rounded-[28px] border border-sand-400 shadow-[0_0_0_5px_#fff,0_0_0_6px_rgba(120,95,60,0.18),0_24px_48px_-24px_rgba(60,40,10,0.35)]" : "rounded-lg border border-sand-400 shadow-sm"
        )}
      >
        {isPhone && (
          <div aria-hidden="true" className="flex justify-center pt-2.5 pb-1">
            <span className="h-1.5 w-16 rounded-full bg-sand-400/80" />
          </div>
        )}
        {view === "page" ? (
          <div className={isPhone ? "px-4 pt-2 pb-5" : "p-6"}>
            <PagePreview product={product} wide={deviceWidth >= 768} />
          </div>
        ) : (
          <div inert className="mx-auto max-w-[320px] p-4 sm:p-5">
            <ProductCard product={product} as="div" />
          </div>
        )}
      </div>
    </ScaledFrame>
  );
}

// compact: beside the form, always a real-size phone, filling the height it is given (className) and
// scrolling inside the frame. full: the whole page width, with mobile / tablet / desktop sizes.
export function ProductPreview({ product, slug, className, compact = false }) {
  const [view, setView] = useState("page");
  const [deviceId, setDeviceId] = useState("mobile");
  const device = compact ? DEVICES[0] : (DEVICES.find((d) => d.id === deviceId) ?? DEVICES[0]);
  const width = view === "page" ? device.width : 360;

  return (
    <section aria-label="Live preview" className={cn("admin-card flex min-h-0 flex-col overflow-hidden", className)}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-sand-400 px-4 py-3">
        <h2 className="flex items-center gap-2 text-base text-cocoa-900">
          <Eye className="h-4 w-4 text-gold-700" aria-hidden="true" /> Live preview
        </h2>
        <div className="flex items-center gap-2">
          {!compact && view === "page" && (
            <div role="group" aria-label="Device size" className="flex rounded-full bg-panel-sunken p-1">
              {DEVICES.map(({ id, label, icon: Icon, width: w }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={deviceId === id}
                  onClick={() => setDeviceId(id)}
                  title={`${label} · ${w}px`}
                  className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition-colors", deviceId === id ? "bg-white text-cocoa-900 shadow-sm" : "text-ink-500 hover:text-cocoa-900")}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {label}
                </button>
              ))}
            </div>
          )}
          <div role="group" aria-label="Preview type" className="flex rounded-full bg-panel-sunken p-1">
            {VIEWS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                onClick={() => setView(id)}
                className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition-colors", view === id ? "bg-white text-cocoa-900 shadow-sm" : "text-ink-500 hover:text-cocoa-900")}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="shrink-0 truncate border-b border-sand-400/60 bg-panel-muted px-4 py-1.5 font-mono text-[11px] text-ink-500">
        /solutions/{slug || "…"}
        {view === "page" && <span className="font-sans"> · {device.label} {device.width}px</span>}
      </p>
      <div className={cn("min-h-0 flex-1 bg-gradient-to-b from-cream-100/60 to-cream-50", compact ? "overflow-y-auto px-3 py-4" : "p-4 sm:p-6")}>
        <div className="mx-auto" style={{ maxWidth: width + 8 }}>
          <PreviewBody product={product} view={view} deviceWidth={width} />
        </div>
      </div>
    </section>
  );
}

// "Ready to publish": a compact meter and what is left, with the full list on demand so the live
// preview below keeps most of the column.
export function PublishChecklist({ checklist, publishing }) {
  const { items, percent, missing } = checklist;
  const [open, setOpen] = useState(false);
  const optionalLeft = items.filter((i) => !i.ok && !i.required).length;
  const listId = useId();
  return (
    <section aria-label="Ready to publish" className="admin-card shrink-0 p-4">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="text-base text-cocoa-900">Ready to publish</h2>
        <span className="text-sm font-semibold tabular-nums text-cocoa-900">{percent}% complete</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-panel-sunken" role="progressbar" aria-label="Completeness" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn("h-full rounded-full transition-[width] duration-300", missing.length ? "bg-gold-500" : "bg-leaf-800")} style={{ width: `${percent}%` }} />
      </div>
      <div className="mt-3 flex items-center justify-between gap-3">
        {missing.length > 0 ? (
          <p className={cn("min-w-0 rounded-md px-3 py-2 text-xs", publishing ? "bg-danger-50 text-danger-600" : "bg-panel-muted text-ink-700")}>
            {publishing ? `Fix ${missing.length} required ${missing.length === 1 ? "item" : "items"} to publish — or set the status to Draft to save now.` : `${missing.length} required ${missing.length === 1 ? "item" : "items"} left before this can be published. Drafts can be saved any time.`}
          </p>
        ) : (
          <p className="flex items-center gap-1.5 text-xs font-medium text-leaf-800">
            <Check className="h-4 w-4" aria-hidden="true" /> Everything required is done{optionalLeft ? ` · ${optionalLeft} optional left` : ""}
          </p>
        )}
        <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)} className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold text-gold-700 hover:bg-panel-muted">
          {open ? "Hide" : "Details"}
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <ul id={listId} className="mt-3 flex max-h-[34dvh] flex-col gap-1.5 overflow-y-auto border-t border-sand-400/60 pt-3 text-sm">
          {items.map((i) => (
            <li key={i.id} className="flex items-start gap-2">
              {i.ok ? (
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-leaf-800" aria-label="Done" />
              ) : (
                <CircleAlert className={cn("mt-0.5 h-4 w-4 shrink-0", i.required ? "text-danger-600" : "text-warn-800")} aria-label={i.required ? "Required" : "Recommended"} />
              )}
              <span className={cn(i.ok ? "text-ink-700" : "text-cocoa-900")}>
                {i.label}
                {!i.ok && !i.required && <span className="text-xs text-ink-500"> · optional{i.hint ? ` — ${i.hint}` : ""}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
