import { useLayoutEffect, useRef, useState } from "react";
import { Check, CircleAlert, Expand, Eye, LayoutGrid, Monitor, Smartphone, Tablet, X } from "lucide-react";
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
function PagePreview({ product }) {
  const [tab, setTab] = useState("description");
  const sections = infoSections(product);
  return (
    <div className="flex flex-col gap-6">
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
      <section aria-label="Product details" className="rounded-lg border border-sand-400 bg-cream-50 px-4 pb-6 pt-1">
        <Tabs label="Product information" tabs={sections} value={sections.some((s) => s.id === tab) ? tab : "description"} onChange={setTab} />
      </section>
    </div>
  );
}

const VIEWS = [
  { id: "page", label: "Page", icon: Monitor },
  { id: "card", label: "Card", icon: LayoutGrid },
];

const DEVICES = [
  { id: "mobile", label: "Mobile", icon: Smartphone, width: 390 },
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
  // Phone/tablet get a device shell (rounded corners, light shadow); desktop stays flat.
  const isMobile = deviceWidth <= 500;
  return (
    <ScaledFrame deviceWidth={deviceWidth} padding={isMobile ? 16 : 10}>
      <div
        className={cn(
          "storefront-preview overflow-hidden bg-cream-50",
          isMobile ? "rounded-[32px] border-[6px] border-cocoa-900 shadow-[0_18px_40px_-20px_rgba(60,40,10,0.4)]" : "rounded-lg border border-sand-400 shadow-sm"
        )}
      >
        {view === "page" ? (
          <div className="p-4 sm:p-5">
            <PagePreview product={product} />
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

function FullscreenPreview({ product, slug, view, device, onClose }) {
  useLayoutEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-cocoa-950/80 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Live preview (fullscreen)">
      <div className="flex items-center justify-between gap-3 border-b border-sand-400 bg-white px-5 py-3">
        <p className="truncate font-mono text-xs text-ink-500">/solutions/{slug || "…"}</p>
        <div className="flex items-center gap-3">
          <span className="text-xs text-ink-500">{device.label} · {device.width}px</span>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-full bg-panel-sunken text-cocoa-900 hover:bg-panel-muted">
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-auto p-6">
        <div className="mx-auto" style={{ width: Math.min(device.width, 1400) }}>
          <PreviewBody product={product} view={view} deviceWidth={device.width} />
        </div>
      </div>
    </div>
  );
}

export function ProductPreview({ product, slug }) {
  const [view, setView] = useState("page");
  const [deviceId, setDeviceId] = useState("mobile");
  const [fullscreen, setFullscreen] = useState(false);
  const device = DEVICES.find((d) => d.id === deviceId) ?? DEVICES[0];

  return (
    <>
      <section aria-label="Live preview" className="admin-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sand-400 px-4 py-3">
          <h2 className="flex items-center gap-2 text-base text-cocoa-900">
            <Eye className="h-4 w-4 text-gold-700" aria-hidden="true" /> Live preview
          </h2>
          <div className="flex items-center gap-2">
            <div role="group" aria-label="Preview type" className="flex rounded-full bg-panel-sunken p-1">
              {VIEWS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={view === id}
                  onClick={() => setView(id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition-colors",
                    view === id ? "bg-white text-cocoa-900 shadow-sm" : "text-ink-500 hover:text-cocoa-900"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setFullscreen(true)}
              aria-label="Open preview fullscreen"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-panel-sunken text-cocoa-900 hover:bg-panel-muted"
            >
              <Expand className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sand-400/60 bg-panel-muted px-4 py-1.5">
          <p className="truncate font-mono text-[11px] text-ink-500">/solutions/{slug || "…"}</p>
          {view === "page" && (
            <div role="group" aria-label="Device size" className="flex rounded-full bg-white/70 p-0.5">
              {DEVICES.map(({ id, label, icon: Icon, width }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={deviceId === id}
                  onClick={() => setDeviceId(id)}
                  title={`${label} · ${width}px`}
                  className={cn(
                    "inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors",
                    deviceId === id ? "bg-cocoa-900 text-white" : "text-ink-500 hover:text-cocoa-900"
                  )}
                >
                  <Icon className="h-3 w-3" aria-hidden="true" />
                  <span className="sr-only">{label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="bg-gradient-to-b from-cream-100/60 to-cream-50 p-3 sm:p-4">
          <PreviewBody product={product} view={view} deviceWidth={view === "page" ? device.width : 320} />
        </div>
      </section>
      {fullscreen && (
        <FullscreenPreview product={product} slug={slug} view={view} device={device} onClose={() => setFullscreen(false)} />
      )}
    </>
  );
}

// Live "Ready to publish" checklist with a completeness meter.
export function PublishChecklist({ checklist, publishing }) {
  const { items, percent, missing } = checklist;
  return (
    <section aria-label="Ready to publish" className="admin-card p-4">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="text-base text-cocoa-900">Ready to publish</h2>
        <span className="text-sm font-semibold tabular-nums text-cocoa-900">{percent}% complete</span>
      </div>
      <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-panel-sunken" role="progressbar" aria-label="Completeness" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn("h-full rounded-full transition-[width] duration-300", missing.length ? "bg-gold-500" : "bg-leaf-800")} style={{ width: `${percent}%` }} />
      </div>
      <ul className="flex flex-col gap-1.5 text-sm">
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
      {missing.length > 0 && (
        <p className={cn("mt-3 rounded-md px-3 py-2 text-xs", publishing ? "bg-danger-50 text-danger-600" : "bg-panel-muted text-ink-700")}>
          {publishing ? `Fix ${missing.length} required ${missing.length === 1 ? "item" : "items"} to publish — or set the status to Draft to save now.` : `${missing.length} required ${missing.length === 1 ? "item" : "items"} left before this can be published. Drafts can be saved any time.`}
        </p>
      )}
    </section>
  );
}
