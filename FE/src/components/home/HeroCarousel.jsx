import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { cn } from "../../lib/cn";
import { usePrefersReducedMotion } from "../../hooks/useMediaQuery";
import { ArrowIcon } from "../ui/button";
import { responsiveImage } from "../../lib/images";
import { useAppearance } from "../../lib/appearance";

const INTERVAL_MS = 7000;
const SWIPE_PX = 40;
const pad = (n) => String(n).padStart(2, "0");

// Shown when no slide is live (none created, all paused or scheduled) so the page never loses its hero.
// Its photo is the "Hero (when no slide is live)" image in Admin → Homepage & content → Images.
function useDefaultSlides() {
  const image = useAppearance("homeHero");
  return [
    {
      id: "default",
      title: "Rooted in\nRitual.",
      subtitle: "Ayurvedic anti-hair-fall therapy for healthier, fuller-looking hair.",
      image: { url: image.src, alt: image.alt },
      cta: { label: "Shop Therapy", href: "/solutions" },
      secondaryCta: { label: "Our Philosophy", href: "/about" },
    },
  ];
}

// "Trusted by 10,000+ customers across India" → "10,000+".
const customerCount = (text) => String(text ?? "").match(/\d[\d,]*\+?/)?.[0] ?? null;

function ProofPoints({ rating, trustedBy }) {
  const customers = customerCount(trustedBy);
  const points = [
    rating?.value && { value: `${rating.value}★`, label: "Average rating" },
    customers && { value: customers, label: "Happy customers" },
    { value: "100%", label: "Ayurvedic" },
  ].filter(Boolean);
  return (
    <dl className="grid grid-cols-3 border-t border-white/10 pt-6">
      {points.map((p, i) => (
        <div key={p.label} className={cn("flex flex-col gap-1.5", i > 0 && "border-l border-white/10 pl-4 sm:pl-6")}>
          <dt className="order-2 text-[11px] uppercase tracking-[0.14em] text-[#B9A98F] sm:text-xs">{p.label}</dt>
          <dd className="order-1 font-serif text-[22px] leading-none text-ivory sm:text-[28px]">{p.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// Editorial split hero: copy on solid cocoa on the left, the photo in its own rounded frame on the right.
// Phones: the photo first, then the copy. Slides change every few seconds (paused on hover, focus or touch),
// with previous/next, a counter and a thin progress line; phones can also swipe the photo.
export function HeroCarousel({ slides: liveSlides, subline, rating, trustedBy }) {
  const defaults = useDefaultSlides();
  const slides = liveSlides?.length ? liveSlides : defaults;
  const reducedMotion = usePrefersReducedMotion();
  const [index, setIndex] = useState(0);
  // Only the first slide's image loads with the page (it's the LCP element); the rest wait for it.
  const [firstLoaded, setFirstLoaded] = useState(false);
  const [paused, setPaused] = useState(false);
  const [hovering, setHovering] = useState(false);
  const touch = useRef(null);
  const count = slides.length;
  const autoplay = count > 1 && !reducedMotion && !paused && !hovering;

  useEffect(() => {
    if (!autoplay) return undefined;
    const t = setInterval(() => setIndex((i) => (i + 1) % count), INTERVAL_MS);
    return () => clearInterval(t);
  }, [autoplay, count, index]);

  const current = Math.min(index, count - 1);
  const slide = slides[current];
  const go = (step) => setIndex((i) => (i + step + count) % count);

  function onTouchStart(e) {
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    setHovering(true);
  }
  function onTouchEnd(e) {
    const start = touch.current;
    touch.current = null;
    setHovering(false);
    if (!start || count < 2) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
  }

  const roundButton = "flex h-10 w-10 items-center justify-center rounded-full border border-white/20 text-ivory transition hover:border-gold-400 hover:text-gold-400";

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured"
      className="bg-cocoa-950"
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      onFocus={() => setHovering(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setHovering(false)}
    >
      <div className="container-page grid items-center gap-8 pb-12 pt-4 md:grid-cols-12 md:gap-10 md:py-14 lg:gap-16 lg:py-20">
        {/* Photo */}
        <div className="relative md:order-2 md:col-span-7" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
          <div className="relative aspect-[4/4.4] overflow-hidden rounded-2xl bg-cocoa-900 sm:aspect-[16/11] md:aspect-[5/5.2] lg:aspect-[6/5.4]">
            {slides.map((s, i) => (
              <div key={s.id ?? i} aria-hidden={i !== current} className={cn("absolute inset-0 transition-opacity duration-700 ease-brand", i === current ? "opacity-100" : "opacity-0")}>
                {(i === 0 || firstLoaded || i === current) && (
                  <img
                    {...responsiveImage(s.image.url, "hero", "(min-width: 768px) 58vw, 100vw")}
                    alt={i === current ? s.image.alt : ""}
                    fetchPriority={i === 0 ? "high" : "low"}
                    loading={i === 0 ? "eager" : "lazy"}
                    onLoad={i === 0 ? () => setFirstLoaded(true) : undefined}
                    onError={i === 0 ? () => setFirstLoaded(true) : undefined}
                    style={{ objectPosition: s.imagePosition || "center" }}
                    className="h-full w-full object-cover"
                  />
                )}
              </div>
            ))}
            <div className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-white/10" aria-hidden="true" />
          </div>
        </div>

        {/* Copy */}
        <div className="flex flex-col gap-6 md:order-1 md:col-span-5 lg:gap-7" aria-live={autoplay ? "off" : "polite"}>
          {(slide.eyebrow || subline) && (
            <p className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-gold-400 sm:text-xs">
              <span className="h-px w-8 shrink-0 bg-gold-400" aria-hidden="true" />
              {slide.eyebrow || subline}
            </p>
          )}
          <div key={`t-${current}`} className="flex animate-fade-up flex-col gap-5">
            <h1 className="whitespace-pre-line font-display text-[clamp(2.5rem,10vw,3.25rem)] leading-[1.05] tracking-[-0.01em] text-ivory md:text-[clamp(3rem,4.6vw,4.75rem)]">{slide.title}</h1>
            {slide.subtitle && <p className="max-w-[460px] text-base leading-relaxed text-[#D9CCB6] md:text-lg">{slide.subtitle}</p>}
          </div>
          <div className="flex flex-col gap-3 min-[400px]:flex-row min-[400px]:flex-wrap">
            {slide.cta && (
              <Link
                to={slide.cta.href}
                className="group inline-flex min-h-[52px] items-center justify-center gap-2.5 whitespace-nowrap rounded-md bg-gold-600 px-6 text-sm font-semibold uppercase tracking-[0.12em] text-white transition hover:bg-gold-700 hover:text-white active:translate-y-px"
              >
                {slide.cta.label}
                <ArrowIcon className="transition-transform group-hover:translate-x-1" />
              </Link>
            )}
            {slide.secondaryCta && (
              <Link
                to={slide.secondaryCta.href}
                className="inline-flex min-h-[52px] items-center justify-center whitespace-nowrap rounded-md border border-white/25 px-6 text-sm font-semibold uppercase tracking-[0.12em] text-ivory transition hover:border-ivory hover:text-ivory"
              >
                {slide.secondaryCta.label}
              </Link>
            )}
          </div>

          {count > 1 && (
            <div className="flex items-center gap-4">
              <span className="font-serif text-sm tabular-nums text-ivory" aria-hidden="true">
                {pad(current + 1)} <span className="text-white/40">/ {pad(count)}</span>
              </span>
              <span className="relative h-px flex-1 overflow-hidden bg-white/15" aria-hidden="true">
                <span
                  key={`p-${current}`}
                  className="absolute inset-y-0 left-0 w-full origin-left bg-gold-400"
                  style={reducedMotion ? { transform: "scaleX(1)" } : { animation: `story ${INTERVAL_MS}ms linear forwards`, animationPlayState: autoplay ? "running" : "paused" }}
                />
              </span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => go(-1)} aria-label="Previous slide" className={roundButton}>
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button type="button" onClick={() => setPaused((p) => !p)} aria-label={paused ? "Play slideshow" : "Pause slideshow"} className={roundButton}>
                  {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                </button>
                <button type="button" onClick={() => go(1)} aria-label="Next slide" className={roundButton}>
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          <ProofPoints rating={rating} trustedBy={trustedBy} />
        </div>
      </div>
    </section>
  );
}
