import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowLeft, Plus, Trash2, Upload, ArrowUp, Eye, PenLine, PackagePlus, Columns2 } from "lucide-react";
import { AdminPage, Panel } from "../../components/admin/AdminPage";
import { ProductPreview, PublishChecklist } from "../../components/admin/ProductPreview";
import { AdjustStockDialog, StockHistory, StockLevelPill } from "../../components/admin/StockPanel";
import { Field, Skeleton } from "../../components/ui/primitives";
import { Button } from "../../components/ui/button";
import { useAuth } from "../../auth/context";
import { useToast } from "../../toast/context";
import { api } from "../../lib/api";
import { AUDIENCE_LABELS, TYPE_LABELS, CONCERN_LABELS, FREE_FROM_LABELS } from "../../data/content";
import { EMPTY, EMPTY_VARIANT, SKU_RX, SLUG_RX, fromProduct, inventorySummary, previewProduct, publishChecklist, slugify, toPayload, validGtin, validateProduct } from "../../lib/productForm";
import { cn } from "../../lib/cn";

const MAX_UPLOAD = 5 * 1024 * 1024;
const CHECK_DELAY_MS = 400;

function Checks({ legend, options, value, onChange }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium text-cocoa-900">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {Object.entries(options).map(([id, label]) => (
          <label key={id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-brown-700" checked={value.includes(id)} onChange={(e) => onChange(e.target.checked ? [...value, id] : value.filter((x) => x !== id))} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// Asks the server (debounced) whether the slug, SKUs and barcodes are already used by another product.
// `key` is "slug|SKU1,SKU2|EAN1,EAN2" so the effect only re-runs when those values change.
function useAvailability(key, exclude) {
  const [check, setCheck] = useState(null);
  useEffect(() => {
    const [rawSlug, rawSkus, rawCodes] = key.split("|");
    const slug = SLUG_RX.test(rawSlug) ? rawSlug : "";
    const skus = rawSkus.split(",").filter((s) => SKU_RX.test(s));
    const barcodes = rawCodes.split(",").filter(validGtin);
    if (!slug && !skus.length && !barcodes.length) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({ ...(slug ? { slug } : {}), ...(skus.length ? { skus: skus.join(",") } : {}), ...(barcodes.length ? { barcodes: barcodes.join(",") } : {}), ...(exclude ? { exclude } : {}) });
      api(`/api/admin/products/check?${qs}`)
        .then((d) => !cancelled && setCheck(d))
        .catch(() => {}); // advisory only: the server still enforces uniqueness on save
    }, CHECK_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, exclude]);
  return check;
}

// Availability problems are shown straight away; other errors once the field has been left or after a save attempt.
const isLiveError = (msg) => /taken|used by/.test(msg ?? "");

const SECTIONS = [
  ["basics", "Basics"],
  ["variants", "Variants & stock"],
  ["images", "Images"],
  ["content", "Page content"],
  ["seo", "SEO"],
  ["history", "Stock history", { existing: true }],
  ["internal", "Internal", { admin: true }],
];
const SECTION_CLASS = "scroll-mt-[calc(var(--admin-topbar)+72px)]";

// Jump links to each panel; scrolls horizontally on small screens.
function SectionNav({ isNew, isAdmin, issues }) {
  const go = (e, id) => {
    e.preventDefault();
    document.getElementById(`section-${id}`)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };
  return (
    <nav aria-label="Form sections" className="sticky top-[var(--admin-topbar)] z-20 -mx-4 border-b border-sand-400 bg-cream-50/95 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-lg sm:border">
      <ul className="flex gap-1 overflow-x-auto [scrollbar-width:none]">
        {SECTIONS.filter(([, , o]) => (!o?.existing || !isNew) && (!o?.admin || isAdmin)).map(([id, label]) => (
          <li key={id} className="shrink-0">
            <a href={`#section-${id}`} onClick={(e) => go(e, id)} className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm font-medium text-ink-700 hover:bg-panel-sunken hover:text-cocoa-900">
              {label}
              {issues[id] > 0 && (
                <span className="rounded-full bg-danger-50 px-1.5 text-xs font-semibold text-danger-600" aria-label={`${issues[id]} to fix`}>
                  {issues[id]}
                </span>
              )}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const sectionOf = (path) => {
  const head = path.split(".")[0];
  if (head === "variants") return "variants";
  if (head === "images") return "images";
  if (["seoTitle", "seoDescription"].includes(head)) return "seo";
  if (["costPrice", "supplier", "notes"].includes(head)) return "internal";
  if (["name", "slug", "tagline", "summary", "description", "hsn", "sortOrder"].includes(head)) return "basics";
  return "content";
};

function discountHint(v) {
  const price = Number(v.price);
  const mrp = Number(v.mrp);
  if (v.mrp === "" || !(mrp > price) || !(price > 0)) return "Optional · shown struck through";
  return `${Math.round(((mrp - price) / mrp) * 100)}% off · saves ₹${(mrp - price).toLocaleString("en-IN")}`;
}

function Editor({ id, initial, isAdmin }) {
  const isNew = !id;
  const { toast } = useToast();
  const navigate = useNavigate();
  const [form, setForm] = useState(initial);
  const [slugTouched, setSlugTouched] = useState(!isNew);
  const [serverErrors, setServerErrors] = useState([]);
  const [touched, setTouched] = useState(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  // edit: form only · split: form + real-size phone preview (wide screens; acts as edit below xl) ·
  // preview: the full-width preview with device sizes.
  const [view, setView] = useState("split");
  const [adjusting, setAdjusting] = useState(null); // saved variant whose stock is being adjusted
  const [ledgerVersion, setLedgerVersion] = useState(0);

  const skuKey = form.variants.map((v) => v.sku.trim().toUpperCase()).filter(Boolean).join(",");
  const codeKey = form.variants.map((v) => v.barcode.trim()).filter(Boolean).join(",");
  const check = useAvailability(`${form.slug.trim()}|${skuKey}|${codeKey}`, id);
  const fieldErrors = useMemo(() => validateProduct(form, check), [form, check]);
  const checklist = useMemo(() => publishChecklist(form, fieldErrors, check), [form, fieldErrors, check]);
  const preview = useMemo(() => previewProduct(form), [form]);
  const publishing = form.status === "published";
  const blocked = publishing && checklist.missing.length > 0;
  const errorCount = Object.keys(fieldErrors).length;
  const stockSummary = useMemo(() => inventorySummary(form.variants), [form.variants]);
  const sectionIssues = useMemo(() => {
    const out = {};
    if (!submitted) return out;
    for (const k of Object.keys(fieldErrors)) out[sectionOf(k)] = (out[sectionOf(k)] ?? 0) + 1;
    return out;
  }, [fieldErrors, submitted]);

  const touch = useCallback((path) => setTouched((t) => (t.has(path) ? t : new Set(t).add(path))), []);
  const err = (path) => {
    const msg = fieldErrors[path];
    return msg && (submitted || touched.has(path) || isLiveError(msg)) ? msg : undefined;
  };
  const at = (path) => ({ error: err(path), onBlur: () => touch(path) });

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const bind = (k) => ({ value: form[k], onChange: (e) => set({ [k]: e.target.value }), ...at(k) });
  const setVariant = (i, patch) => set({ variants: form.variants.map((v, j) => (j === i ? { ...v, ...patch } : patch.isDefault ? { ...v, isDefault: false } : v)) });

  async function save(e) {
    e.preventDefault();
    setSubmitted(true);
    setServerErrors([]);
    if (errorCount) {
      setServerErrors([`Fix the ${errorCount === 1 ? "highlighted field" : `${errorCount} highlighted fields`} first.`]);
      window.scrollTo?.({ top: 0, behavior: "smooth" });
      return;
    }
    if (blocked) return;
    setBusy(true);
    try {
      const body = toPayload(form, { isAdmin, isUpdate: !isNew });
      const { product } = isNew ? await api("/api/admin/products", { method: "POST", body }) : await api(`/api/admin/products/${id}`, { method: "PATCH", body });
      toast({ message: isNew ? "Product created." : "Changes saved." });
      if (isNew) navigate(`/admin/products/${product.id}`, { replace: true });
      else {
        setForm(fromProduct(product));
        setSubmitted(false);
        setLedgerVersion((n) => n + 1);
      }
    } catch (err2) {
      setServerErrors(err2.details?.length ? err2.details.map((d) => `${d.path ? `${d.path}: ` : ""}${d.message}`) : [err2.message]);
      window.scrollTo?.({ top: 0, behavior: "smooth" });
    } finally {
      setBusy(false);
    }
  }

  async function upload(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_UPLOAD) return setServerErrors(["Images must be 5 MB or smaller."]);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("folder", "products");
      fd.append("file", file);
      const { image } = await api("/api/admin/uploads", { method: "POST", body: fd });
      set({ images: [...form.images, { url: image.url, alt: form.name }] });
    } catch (err2) {
      setServerErrors([err2.message]);
    } finally {
      setUploading(false);
    }
    return undefined;
  }

  // Only the stock numbers are refreshed, so other unsaved edits in the form are kept.
  function adjusted(product, change) {
    const live = new Map(product.variants.map((v) => [v.sku, v.stock]));
    setForm((f) => ({ ...f, variants: f.variants.map((v) => (v.saved && live.has(v.sku) ? { ...v, stock: String(live.get(v.sku)) } : v)) }));
    toast({ message: `${adjusting.sku}: ${change >= 0 ? "+" : "−"}${Math.abs(change)} · now ${live.get(adjusting.sku)} on hand.` });
    setAdjusting(null);
    setLedgerVersion((n) => n + 1);
  }

  async function archive() {
    try {
      await api(`/api/admin/products/${id}`, { method: "DELETE" });
      toast({ message: "Product archived." });
      navigate("/admin/products");
    } catch (err2) {
      setServerErrors([err2.message]);
    }
  }

  const slugHint = (() => {
    const slug = form.slug.trim();
    if (!slug) return "/solutions/…";
    if (check?.slug?.value === slug && check.slug.available) return `/solutions/${slug} · available`;
    return `/solutions/${slug}`;
  })();

  return (
    <AdminPage
      title={isNew ? "New product" : form.name || "Product"}
      subtitle="Everything you type shows up in the live preview exactly as customers will see it."
      actions={
        <Link to="/admin/products" className="inline-flex items-center gap-1.5 text-sm font-semibold text-gold-700">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Inventory
        </Link>
      }
    >
      <div role="group" aria-label="Editor view" className="flex self-start rounded-full bg-panel-sunken p-1">
        {[
          ["edit", "Edit", PenLine],
          ["split", "Split", Columns2],
          ["preview", "Preview", Eye],
        ].map(([v, label, Icon]) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            className={cn("inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold", v === "split" && "max-xl:hidden", view === v ? "bg-white text-cocoa-900 shadow-sm" : "text-ink-500", v === "edit" && view === "split" && "max-xl:bg-white max-xl:text-cocoa-900 max-xl:shadow-sm")}
          >
            <Icon className="h-4 w-4" aria-hidden="true" /> {label}
          </button>
        ))}
      </div>

      <div className={cn("grid gap-6", view === "split" && "xl:grid-cols-[minmax(0,1fr)_448px] xl:items-start")}>
        <form onSubmit={save} noValidate className={cn("flex min-w-0 flex-col gap-6", view === "preview" && "hidden")} aria-label="Product details">
          {serverErrors.length > 0 && (
            <div role="alert" className="rounded-md border border-danger-600/30 bg-danger-50 px-4 py-3 text-sm text-danger-600">
              <p className="font-semibold">Please fix the following:</p>
              <ul className="list-disc pl-5">
                {serverErrors.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          <PublishChecklist checklist={checklist} publishing={publishing} />

          <SectionNav isNew={isNew} isAdmin={isAdmin} issues={sectionIssues} />

          <Panel title="Basics" id="section-basics" className={SECTION_CLASS}>
            <div className="grid gap-4 p-4 sm:grid-cols-2 sm:p-5">
              <Field label="Name" required value={form.name} onChange={(e) => set({ name: e.target.value, ...(slugTouched ? {} : { slug: slugify(e.target.value) }) })} {...at("name")} />
              <Field
                label="URL slug"
                required
                value={form.slug}
                hint={slugHint}
                onChange={(e) => {
                  setSlugTouched(true);
                  set({ slug: e.target.value });
                }}
                {...at("slug")}
              />
              <Field label="Tagline" maxLength={120} hint={`${form.tagline.length}/120 · under the name`} {...bind("tagline")} />
              <Field label="Summary (cards)" maxLength={240} hint={`${form.summary.length}/240 · shown on listing cards`} {...bind("summary")} />
              <Field as="select" label="For" {...bind("audience")}>
                {Object.entries(AUDIENCE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Field>
              <Field as="select" label="Type" {...bind("type")}>
                {Object.entries(TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Field>
              <Field as="select" label="Status" {...bind("status")} hint="Only published products appear in the store">
                <option value="draft">Draft</option>
                <option value="published">Published</option>
                <option value="archived">Archived</option>
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Sort order" type="number" inputMode="numeric" {...bind("sortOrder")} hint="Lower shows first" />
                <Field label="HSN code" inputMode="numeric" maxLength={8} placeholder="33059011" hint="GST · on invoices" {...bind("hsn")} />
              </div>
              <Field as="textarea" label="Description" required={publishing} className="sm:col-span-2" hint="Separate paragraphs with a blank line · the first one shows beside the price" {...bind("description")} />
            </div>
          </Panel>

          <Panel title="Variants, prices & stock" id="section-variants" className={SECTION_CLASS} actions={<span className="text-xs text-ink-500">Prices in ₹, GST inclusive</span>}>
            <dl className="grid grid-cols-2 gap-px border-b border-sand-400 bg-sand-400 sm:grid-cols-4">
              {[
                ["Units on hand", stockSummary.units],
                ["In stock", stockSummary.healthy],
                ["Low / critical", stockSummary.low + stockSummary.critical],
                ["Out of stock", stockSummary.out],
              ].map(([label, value]) => (
                <div key={label} className="bg-panel-muted px-4 py-3">
                  <dt className="text-xs text-ink-500">{label}</dt>
                  <dd className="text-lg tabular-nums text-cocoa-900">{value.toLocaleString("en-IN")}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-col gap-4 p-4 sm:p-5">
              {fieldErrors.variants && (
                <p role="alert" className="text-sm text-danger-600">
                  {fieldErrors.variants}
                </p>
              )}
              {form.variants.map((v, i) => {
                const p = `variants.${i}`;
                return (
                  <fieldset key={i} className="min-w-0 rounded-lg border border-sand-400 bg-white/70">
                    <legend className="sr-only">Variant {i + 1}</legend>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-sand-400 px-4 py-2.5">
                      <span className="min-w-0 truncate text-sm font-semibold text-cocoa-900">
                        Variant {i + 1}
                        {v.label.trim() && <span className="font-normal text-ink-500"> · {v.label.trim()}</span>}
                      </span>
                      <StockLevelPill stock={v.stock} lowStockThreshold={v.lowStockThreshold} />
                      <div className="ml-auto flex items-center gap-1">
                        <label className="flex min-h-[40px] items-center gap-1.5 px-2 text-xs font-medium text-ink-700">
                          <input type="radio" name="default-variant" className="h-4 w-4 accent-brown-700" checked={v.isDefault} onChange={() => setVariant(i, { isDefault: true })} />
                          Default
                        </label>
                        {form.variants.length > 1 && (
                          <button type="button" aria-label={`Remove variant ${i + 1}`} onClick={() => set({ variants: form.variants.filter((_, j) => j !== i) })} className="flex h-10 w-10 items-center justify-center rounded-md text-danger-600 hover:bg-danger-50">
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-2 2xl:grid-cols-4">
                      <h3 className="col-span-full text-xs font-semibold uppercase tracking-[0.08em] text-ink-500">Identity & price</h3>
                      <Field
                        label="SKU"
                        required
                        value={v.sku}
                        readOnly={v.saved}
                        inputClassName={cn("font-mono uppercase", v.saved && "bg-panel-sunken text-ink-700")}
                        hint={v.saved ? "Fixed once saved · orders refer to it" : "e.g. MM-NEEM-100"}
                        onChange={(e) => setVariant(i, { sku: e.target.value.toUpperCase() })}
                        {...at(`${p}.sku`)}
                      />
                      <Field label="Label" required value={v.label} placeholder="e.g. 200 ml" onChange={(e) => setVariant(i, { label: e.target.value })} {...at(`${p}.label`)} />
                      <Field label="Price ₹" required type="number" inputMode="decimal" min="0" step="0.01" value={v.price} onChange={(e) => setVariant(i, { price: e.target.value })} {...at(`${p}.price`)} />
                      <Field label="MRP ₹" type="number" inputMode="decimal" min="0" step="0.01" value={v.mrp} hint={discountHint(v)} onChange={(e) => setVariant(i, { mrp: e.target.value })} {...at(`${p}.mrp`)} />

                      <h3 className="col-span-full mt-1 border-t border-sand-400 pt-4 text-xs font-semibold uppercase tracking-[0.08em] text-ink-500">Inventory</h3>
                      {v.saved ? (
                        <div className="flex flex-col gap-2">
                          <span className="text-sm font-medium text-cocoa-900">On hand</span>
                          <div className="flex h-[52px] items-center justify-between gap-2 rounded-md border border-sand-400 bg-panel-sunken pl-4 pr-1.5">
                            <span className="text-lg tabular-nums text-cocoa-900" data-testid={`on-hand-${v.sku}`}>
                              {Number(v.stock).toLocaleString("en-IN")}
                              <span className="sr-only"> units on hand</span>
                            </span>
                            <Button size="sm" variant="outline" className="bg-white" onClick={() => setAdjusting({ sku: v.sku, stock: v.stock })} aria-label={`Adjust stock for ${v.sku}`}>
                              <PackagePlus className="h-4 w-4" aria-hidden="true" /> Adjust
                            </Button>
                          </div>
                          <span className="text-xs text-ink-500">Changes are logged in the stock history</span>
                        </div>
                      ) : (
                        <Field label="Opening stock" required type="number" inputMode="numeric" min="0" step="1" value={v.stock} hint="Units you have now" onChange={(e) => setVariant(i, { stock: e.target.value })} {...at(`${p}.stock`)} />
                      )}
                      <Field label="Low-stock alert at" type="number" inputMode="numeric" min="0" step="1" placeholder="20" value={v.lowStockThreshold} hint="Flag at or below · blank = 20" onChange={(e) => setVariant(i, { lowStockThreshold: e.target.value })} {...at(`${p}.lowStockThreshold`)} />
                      <Field label="Barcode (EAN / UPC)" inputMode="numeric" maxLength={14} placeholder="8901234567890" value={v.barcode} inputClassName="font-mono" hint="Optional · scan or type" onChange={(e) => setVariant(i, { barcode: e.target.value.replace(/\s/g, "") })} {...at(`${p}.barcode`)} />
                      <Field label="Weight g" type="number" inputMode="numeric" min="0" value={v.weightGrams} hint="Packed weight · for shipping" onChange={(e) => setVariant(i, { weightGrams: e.target.value })} {...at(`${p}.weightGrams`)} />
                    </div>
                  </fieldset>
                );
              })}
              <Button variant="outline" size="sm" className="self-start" onClick={() => set({ variants: [...form.variants, { ...EMPTY_VARIANT }] })} disabled={form.variants.length >= 20}>
                <Plus className="h-4 w-4" aria-hidden="true" /> Add variant
              </Button>
            </div>
          </Panel>

          <Panel title="Images" id="section-images" className={SECTION_CLASS} actions={<span className="text-xs text-ink-500">JPEG, PNG, WebP or AVIF · up to 5 MB · first image is the main one</span>}>
            <div className="flex flex-col gap-3 p-4 sm:p-5">
              {fieldErrors.images && <p className="text-sm text-danger-600">{fieldErrors.images}</p>}
              {publishing && form.images.length === 0 && <p className="text-sm text-danger-600">Add at least one image to publish.</p>}
              {form.images.map((img, i) => (
                <div key={i} className="grid grid-cols-[56px_minmax(0,1fr)_auto] items-start gap-3 rounded-lg border border-sand-400 p-3 sm:grid-cols-[64px_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end sm:border-0 sm:p-0">
                  <div className="col-start-3 row-start-1 flex gap-1 sm:col-start-auto sm:row-start-auto sm:pb-3">
                    {i > 0 && (
                      <button type="button" aria-label={`Make image ${i + 1} the main image`} onClick={() => set({ images: [img, ...form.images.filter((_, j) => j !== i)] })} className="flex h-10 w-10 items-center justify-center rounded-md text-gold-700 hover:bg-panel-sunken">
                        <ArrowUp className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                    <button type="button" aria-label={`Remove image ${i + 1}`} onClick={() => set({ images: form.images.filter((_, j) => j !== i) })} className="flex h-10 w-10 items-center justify-center rounded-md text-danger-600 hover:bg-danger-50">
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                  {img.url && !fieldErrors[`images.${i}.url`] ? <img src={img.url} alt="" className="col-start-1 row-start-1 h-14 w-14 rounded-md border border-sand-400 object-cover sm:col-start-auto sm:row-start-auto sm:h-16 sm:w-16" /> : <span className="col-start-1 row-start-1 h-14 w-14 rounded-md bg-cream-300 sm:col-start-auto sm:row-start-auto sm:h-16 sm:w-16" />}
                  <Field label="Image URL" className="col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto" value={img.url} onChange={(e) => set({ images: form.images.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} {...at(`images.${i}.url`)} />
                  <Field label="Alt text" className="col-span-full sm:col-span-1" value={img.alt} onChange={(e) => set({ images: form.images.map((x, j) => (j === i ? { ...x, alt: e.target.value } : x)) })} {...at(`images.${i}.alt`)} />
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <label className={cn("inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-md bg-brown-700 px-4 text-sm text-white", uploading && "opacity-60")}>
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  {uploading ? "Uploading…" : "Upload image"}
                  <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="sr-only" onChange={upload} disabled={uploading} />
                </label>
                <Button variant="outline" size="sm" onClick={() => set({ images: [...form.images, { url: "", alt: "" }] })}>
                  Add by URL
                </Button>
              </div>
            </div>
          </Panel>

          <Panel title="Product page content" id="section-content" className={SECTION_CLASS}>
            <div className="grid gap-4 p-4 sm:grid-cols-2 sm:p-5">
              <Field as="textarea" label="Benefits" required={publishing} hint="One per line · up to 10, 120 characters each" {...bind("benefits")} />
              <Field as="textarea" label="How to use" hint="One step per line" {...bind("howToUse")} />
              <Field as="textarea" label="Herbal extracts" hint="One per line" {...bind("extracts")} />
              <Field as="textarea" label="Oils" hint="One per line" {...bind("oils")} />
              <Field as="textarea" label="Supporting ingredients" hint="One per line" {...bind("support")} />
              <div className="flex flex-col gap-4">
                <Field label="Badges" hint="Comma-separated, up to 4 (e.g. Bestseller)" {...bind("badges")} />
                <Field label="Search keywords" hint="Comma-separated" {...bind("keywords")} />
              </div>
              <Checks legend="Concerns" options={CONCERN_LABELS} value={form.concerns} onChange={(concerns) => set({ concerns })} />
              <Checks legend="Free from / promises" options={FREE_FROM_LABELS} value={form.freeFrom} onChange={(freeFrom) => set({ freeFrom })} />
            </div>
            <div className="flex flex-col gap-3 border-t border-sand-400 p-4 sm:p-5">
              <h3 className="font-serif text-base text-cocoa-900">FAQs</h3>
              {form.faqs.map((f, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 rounded-lg border border-sand-400 p-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end sm:border-0 sm:p-0">
                  <button type="button" aria-label={`Remove question ${i + 1}`} onClick={() => set({ faqs: form.faqs.filter((_, j) => j !== i) })} className="col-start-2 row-start-1 flex h-10 w-10 items-center justify-center rounded-md text-danger-600 hover:bg-danger-50 sm:col-start-3 sm:mb-3">
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <Field label={`Question ${i + 1}`} className="col-start-1 row-start-1" value={f.q} onChange={(e) => set({ faqs: form.faqs.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)) })} {...at(`faqs.${i}.q`)} />
                  <Field label="Answer" className="col-span-full sm:col-span-1 sm:col-start-2 sm:row-start-1" value={f.a} onChange={(e) => set({ faqs: form.faqs.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)) })} {...at(`faqs.${i}.a`)} />
                </div>
              ))}
              <Button variant="outline" size="sm" className="self-start" onClick={() => set({ faqs: [...form.faqs, { q: "", a: "" }] })}>
                <Plus className="h-4 w-4" aria-hidden="true" /> Add question
              </Button>
            </div>
          </Panel>

          <Panel title="Search engines" id="section-seo" className={SECTION_CLASS}>
            <div className="grid gap-4 p-4 sm:grid-cols-2 sm:p-5">
              <Field label="SEO title" maxLength={70} hint={`${form.seoTitle.length}/70 · defaults to the name`} {...bind("seoTitle")} />
              <Field label="SEO description" maxLength={160} hint={`${form.seoDescription.length}/160 · defaults to the summary`} {...bind("seoDescription")} />
            </div>
          </Panel>

          {!isNew && (
            <Panel title="Stock history" id="section-history" className={SECTION_CLASS} actions={<span className="text-xs text-ink-500">Every unit in and out, newest first</span>}>
              <StockHistory productId={id} skus={form.variants.filter((v) => v.saved).map((v) => v.sku)} version={ledgerVersion} />
            </Panel>
          )}

          {isAdmin && (
            <Panel title="Internal (admins only)" id="section-internal" className={SECTION_CLASS} actions={<span className="text-xs text-ink-500">Never shown to customers or staff</span>}>
              <div className="grid gap-4 p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-3">
                <Field label="Cost price ₹" type="number" inputMode="decimal" min="0" step="0.01" hint="Per unit of the default variant" {...bind("costPrice")} />
                <Field label="Supplier" {...bind("supplier")} />
                <Field label="Notes" className="sm:col-span-2 lg:col-span-1" {...bind("notes")} />
              </div>
            </Panel>
          )}

          <div className="sticky bottom-0 z-10 -mx-4 flex flex-col gap-2 border-t border-sand-400 bg-panel-muted/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:mx-0 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3 sm:rounded-lg sm:border sm:pb-3">
            <span className="order-first text-xs text-ink-700 sm:order-none sm:flex-1" aria-live="polite">
              {blocked ? `Publishing needs ${checklist.missing.length} more ${checklist.missing.length === 1 ? "item" : "items"}: ${checklist.missing.map((m) => m.label.toLowerCase()).join(", ")}.` : submitted && errorCount ? `${errorCount} ${errorCount === 1 ? "field needs" : "fields need"} attention.` : `${checklist.percent}% complete`}
            </span>
            <div className="flex flex-wrap items-center gap-2 sm:order-first">
              <Button type="submit" variant="brown" className="flex-1 sm:flex-none" disabled={busy || blocked}>
                {busy ? "Saving…" : isNew ? "Create product" : "Save changes"}
              </Button>
              {!isNew && form.status === "published" && (
                <a href={`/solutions/${form.slug}`} target="_blank" rel="noopener noreferrer" className="px-2 text-sm font-semibold text-gold-700">
                  View in store ↗
                </a>
              )}
            </div>
            {!isNew && isAdmin && form.status !== "archived" && (
              <Button variant="danger" size="sm" className="self-start sm:ml-auto sm:self-auto" onClick={archive}>
                Archive
              </Button>
            )}
          </div>
        </form>

        {/* Split: a real-size phone pinned beside the form, scrolling inside its frame.
            Preview: the whole width, with device sizes. */}
        {view === "split" ? (
          <aside aria-label="Live preview panel" className="hidden min-w-0 xl:sticky xl:top-[calc(var(--admin-topbar)+16px)] xl:flex xl:h-[calc(100dvh-var(--admin-topbar)-32px)] xl:flex-col">
            <ProductPreview compact product={preview} slug={form.slug.trim()} className="flex-1" />
          </aside>
        ) : view === "preview" ? (
          <ProductPreview product={preview} slug={form.slug.trim()} />
        ) : null}
      </div>
      {adjusting && <AdjustStockDialog key={adjusting.sku} productId={id} variant={adjusting} onClose={() => setAdjusting(null)} onAdjusted={adjusted} />}
    </AdminPage>
  );
}

export default function ProductEditor() {
  const { id } = useParams();
  const { user } = useAuth();
  const isAdmin = user.role === "admin";
  const [loaded, setLoaded] = useState(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    if (!id) return undefined;
    let cancelled = false;
    api(`/api/admin/products/${id}`)
      .then(({ product }) => !cancelled && setLoaded({ id, form: fromProduct(product) }))
      .catch((err) => !cancelled && setLoadError(err.message));
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loadError) {
    return (
      <AdminPage title="Product">
        <p role="alert" className="text-danger-600">
          {loadError}
        </p>
      </AdminPage>
    );
  }
  if (!id) return <Editor key="new" initial={EMPTY} isAdmin={isAdmin} />;
  if (loaded?.id !== id) {
    return (
      <AdminPage title="Product">
        <Skeleton className="h-96" />
      </AdminPage>
    );
  }
  return <Editor key={id} id={id} initial={loaded.form} isAdmin={isAdmin} />;
}
