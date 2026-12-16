import { useState } from "react";
import { Check, CircleAlert, Eye, LayoutGrid, Monitor } from "lucide-react";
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
  { id: "page", label: "Product page", icon: Monitor },
  { id: "card", label: "Listing card", icon: LayoutGrid },
];

export function ProductPreview({ product, slug }) {
  const [view, setView] = useState("page");
  return (
    <section aria-label="Live preview" className="admin-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sand-400 px-4 py-3">
        <h2 className="flex items-center gap-2 text-base text-cocoa-900">
          <Eye className="h-4 w-4 text-gold-700" aria-hidden="true" /> Live preview
        </h2>
        <div role="group" aria-label="Preview type" className="flex rounded-full bg-panel-sunken p-1">
          {VIEWS.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)} className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors", view === id ? "bg-white text-cocoa-900 shadow-sm" : "text-ink-500 hover:text-cocoa-900")}>
              <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
      </div>
      <p className="truncate border-b border-sand-400/60 bg-panel-muted px-4 py-1.5 font-mono text-[11px] text-ink-500">/solutions/{slug || "…"}</p>
      <div className="storefront-preview bg-cream-50 p-4 sm:p-5">
        {view === "page" ? (
          <PagePreview product={product} />
        ) : (
          <div inert className="mx-auto max-w-[300px]">
            <ProductCard product={product} as="div" />
          </div>
        )}
      </div>
    </section>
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
