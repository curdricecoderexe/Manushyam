import { Link } from "react-router";
import { Seo } from "../../components/Seo";
import { siteJsonLd } from "../../lib/seo";
import { CONTACT } from "../../data/site";
import { HeroCarousel } from "../../components/home/HeroCarousel";
import { ProductGrid } from "../../components/product/ProductCard";
import { AddToCartButton } from "../../components/product/AddToCartButton";
import { SectionTitle, LineLabel } from "../../components/ui/ornaments";
import { Badge, Skeleton, Star } from "../../components/ui/primitives";
import { PathIcon } from "../../components/ui/icons";
import { buttonVariants } from "../../components/ui/button-variants";
import { ArrowIcon } from "../../components/ui/button";
import { useQuery } from "../../lib/query";
import { cn, formatPaise } from "../../lib/cn";
import { HOME_FEATURES, RITUAL_STEPS } from "../../data/content";
import { Testimonials } from "../../components/home/Testimonials";
import { useAppearance } from "../../lib/appearance";
import { FESTIVE } from "../../lib/season";
import { Bow, CandyStripe, FestiveRibbon, Holly } from "../../components/festive/Festive";


function BestsellerCard({ product, rating }) {
  const packShot = useAppearance("homeBestseller");
  if (!product) return <Skeleton className="h-[380px] rounded-lg" />;
  return (
    <div className="relative">
    {FESTIVE && <Bow className="absolute -top-7 left-1/2 z-[1] w-20 -translate-x-1/2 md:-top-8 md:w-24" />}
    <div className={cn("grid overflow-hidden rounded-2xl border bg-cream-200 shadow-lg md:grid-cols-2 md:rounded-lg", FESTIVE ? "border-[#C62030]/30 ring-4 ring-[#C62030]/10" : "border-sand-400")}>
      <img src={packShot.src} alt={packShot.alt} className="aspect-[4/3] w-full object-cover md:aspect-auto md:h-full md:min-h-[380px]" />
      <div className="flex flex-col justify-center gap-3.5 p-5 sm:p-8 md:gap-[18px] lg:p-14">
        <Badge className="self-start">{product.badges[0] || "Bestseller"}</Badge>
        <h2 className="text-[clamp(26px,3vw,42px)] leading-[1.15]">{product.name}</h2>
        <p className="max-w-[420px] text-[15px] leading-relaxed sm:text-[17px]">{product.summary}. {product.tagline}.</p>
        <div className="flex flex-wrap items-center gap-3.5">
          <span className="font-serif text-[26px] text-cocoa-900 sm:text-[30px]">{formatPaise(product.price)}</span>
          {rating && (
            <span className="flex items-center gap-1.5 text-sm text-ink-700">
              <Star />
              {rating.value} · {rating.source}
            </span>
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-3.5">
          <AddToCartButton product={product} size="md" showIcon className="text-[17px] max-sm:min-h-[50px] max-sm:flex-1 max-sm:rounded-full" />
          <Link to={`/solutions/${product.slug}`} className={cn(buttonVariants({ variant: "arrow" }), "px-1 py-3 text-[15px]")}>
            Shop Now
            <ArrowIcon />
          </Link>
        </div>
      </div>
    </div>
    </div>
  );
}

export default function Home() {
  const ritual = useAppearance("homeRitual");
  const content = useQuery("/api/content/home");
  // Same path as the header's Solutions menu (shared cache entry).
  const catalogue = useQuery("/api/products?limit=8");
  const settings = content.data?.settings;
  const products = catalogue.data?.products ?? [];
  const bestseller = products.find((p) => p.badges.includes("Bestseller")) ?? products[0];

  return (
    <>
      <Seo
        description="Ayurvedic anti-hair-fall therapy for men and women, crafted with the 5000-year-old KASHAYAM process. Delivery across India, secure online payments."
        path="/"
        jsonLd={siteJsonLd({ email: CONTACT.careEmail, phone: `+${CONTACT.whatsapp}`, social: settings?.social })}
      />

      {content.data ? (
        <HeroCarousel slides={content.data.slides} subline={settings?.heroSubline} />
      ) : (
        <section className={FESTIVE ? "bg-cocoa-950" : "bg-cream-50"} aria-label="Featured">
          <div className="container-page flex min-h-[560px] items-center py-14 md:min-h-[600px]">
            {/* Keep an h1 on the page even before the slides arrive. */}
            <h1 className={cn("whitespace-pre-line font-display text-[clamp(2.5rem,10vw,3.25rem)] leading-[1.04] md:text-[clamp(3.1rem,4.8vw,5rem)]", FESTIVE ? "text-ivory" : "text-cocoa-900")}>{"Rooted in\nRitual."}</h1>
          </div>
        </section>
      )}

      {FESTIVE && <FestiveRibbon messages={settings?.announcements} />}

      <section className={cn("container-page relative z-[2] mt-10 md:mt-14", FESTIVE && "mt-14 md:mt-20")}>
        <BestsellerCard product={bestseller} rating={settings?.rating} />
      </section>

      <section aria-label="Why it works" className="container-page mt-6 md:mt-8">
        {FESTIVE && <CandyStripe className="mx-6 rounded-t-md" />}
        <ul className="grid grid-cols-2 gap-y-2 rounded-2xl border border-sand-400 bg-cream-200 px-1 py-5 md:rounded-lg md:px-2 md:py-7 lg:grid-cols-4">
          {HOME_FEATURES.map((f, i) => (
            <li key={f.title} className={cn("flex flex-col items-center gap-2.5 px-4 py-2 text-center", i < HOME_FEATURES.length - 1 && "lg:border-r lg:border-sand-400", i % 2 === 0 && "max-lg:border-r max-lg:border-sand-400")}>
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-sand-500 bg-cream-100 text-gold-600 md:h-16 md:w-16">
                <PathIcon d={f.icon} size={24} className="md:h-7 md:w-7" />
              </span>
              <span className="text-[15px] font-medium leading-tight text-cocoa-900 md:text-base">{f.title}</span>
              <span className="text-[13px] text-ink-500 md:text-sm">{f.sub}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="container-page pb-6 pt-14 md:pt-24" aria-labelledby="shop-title">
        {FESTIVE && <Holly className="mx-auto mb-2 h-8 w-12" />}
        <SectionTitle subtitle={FESTIVE ? "Gift the KASHAYAM ritual this Christmas, for every head of hair." : "A KASHAYAM ritual for every head of hair."} className="mb-6 md:mb-10">
          <span id="shop-title">Shop the Therapy</span>
        </SectionTitle>
        {catalogue.error ? (
          <p className="text-center text-ink-500">
            We couldn’t load the products just now.{" "}
            <button type="button" onClick={catalogue.refetch} className="font-semibold text-gold-700 underline">
              Try again
            </button>
          </p>
        ) : (
          <ProductGrid
            products={products.slice(0, 4)}
            loading={catalogue.isLoading}
            variant="compact"
            className="grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-[repeat(auto-fill,minmax(250px,1fr))]"
          />
        )}
        <div className="mt-7 flex justify-center md:mt-10">
          <Link to="/solutions" className="flex min-h-[48px] items-center gap-2 rounded-full border border-sand-500 bg-cream-50 px-6 text-sm font-semibold uppercase tracking-[0.14em] text-cocoa-900 transition hover:border-cocoa-900 hover:bg-cream-100 active:scale-[.97]">
            View all products
            <ArrowIcon />
          </Link>
        </div>
      </section>

      <section className="container-page pt-12 md:pt-[72px]">
        <div className="grid overflow-hidden rounded-2xl border border-sand-400 bg-cream-200 md:grid-cols-2 md:rounded-lg">
          <img src={ritual.src} alt={ritual.alt} loading="lazy" className="aspect-[16/10] w-full object-cover md:aspect-auto md:h-full md:min-h-[300px]" />
          <div className="flex flex-col justify-center gap-3.5 p-6 sm:p-8 md:gap-4 lg:p-14">
            <span className="eyebrow">Our Philosophy</span>
            <h2 className="text-[clamp(26px,3vw,40px)] leading-[1.15]">Conscious. Creative. Caring.</h2>
            <p className="max-w-[460px] text-[15px] leading-relaxed sm:text-[17px]">We source ethically, blend mindfully and create therapies that honour your hair, your wellbeing and our planet.</p>
            <Link to="/about" className={cn(buttonVariants({ variant: "link" }), "gap-3.5 self-start text-[15px]")}>
              Learn More
              <ArrowIcon />
            </Link>
          </div>
        </div>
      </section>

      <section aria-labelledby="ritual-title" className="container-page pt-6 md:pt-8">
        <div className="rounded-2xl border border-sand-400 bg-cream-200 px-5 pb-8 pt-7 md:rounded-lg md:pb-9 md:pt-8 lg:px-12">
          <LineLabel className="mb-7">
            <span id="ritual-title">The Manushyam Ritual</span>
          </LineLabel>
          <ol className="grid gap-6 md:grid-cols-3">
            {RITUAL_STEPS.map((r) => (
              <li key={r.n} className="flex items-center gap-[18px]">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-gold-600 font-serif text-base text-gold-700">{r.n}</span>
                <PathIcon d={r.icon} size={54} viewBox="0 0 48 48" strokeWidth={1.3} className="text-cocoa-900" />
                <div className="flex flex-col gap-1.5">
                  <span className="text-[15px] font-semibold uppercase tracking-[0.14em] text-cocoa-900">{r.title}</span>
                  <span className="text-sm leading-normal text-ink-700">{r.sub}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <Testimonials />
    </>
  );
}
