import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Pause, Play } from "lucide-react";
import { cn } from "../../lib/cn";
import { usePrefersReducedMotion } from "../../hooks/useMediaQuery";
import { ArrowIcon } from "../ui/button";
import { responsiveImage } from "../../lib/images";
import { useAppearance } from "../../lib/appearance";
import { FESTIVE } from "../../lib/season";
import { Bauble } from "../festive/Festive";

const INTERVAL_MS = 7000;
const SWIPE_PX = 40;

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

// Colours for the everyday (cream) and the Christmas (cocoa and gold) banner.
const THEMES = {
  plain: {
    section: "bg-cream-50",
    fadeUp: "from-cream-50 via-cream-50/60",
    fadeSide: "from-cream-50",
    eyebrow: "text-gold-700",
    rule: "bg-gold-600",
    title: "text-cocoa-900",
    text: "text-ink-700",
    cta: "bg-cocoa-900 text-ivory hover:bg-cocoa-800 hover:text-ivory",
    link: "border-cocoa-900/40 text-cocoa-900 hover:border-cocoa-900 hover:text-cocoa-900",
    track: "bg-cocoa-900/15 group-hover:bg-cocoa-900/30",
    bar: "bg-cocoa-900",
    pause: "text-cocoa-900/60 hover:text-cocoa-900",
  },
  christmas: {
    section: "bg-cocoa-950",
    fadeUp: "from-cocoa-950 via-cocoa-950/70",
    fadeSide: "from-cocoa-950",
    eyebrow: "text-gold-300",
    rule: "bg-gold-400",
    title: "text-ivory",
    text: "text-ivory/80",
    cta: "bg-gold-500 text-cocoa-950 hover:bg-gold-400 hover:text-cocoa-950",
    link: "border-ivory/40 text-ivory hover:border-ivory hover:text-ivory",
    track: "bg-ivory/20 group-hover:bg-ivory/35",
    bar: "bg-gold-400",
    pause: "text-ivory/60 hover:text-ivory",
  },
};

// Full-width photo banner. In the Christmas season (lib/season.js) it turns deep cocoa with gold, hanging baubles
// and a greeting above the headline. Desktop: the photo fills the right of the banner and fades into cream on the left,
// where the copy sits. Phones: the photo edge to edge on top, fading into the copy below it.
// Slides change every few seconds (paused on hover, focus or touch); the segment markers show progress and
// jump to a slide, and phones can swipe the photo.
export function HeroCarousel({ slides: liveSlides, subline }) {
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
  const t = THEMES[FESTIVE ? "christmas" : "plain"];

  useEffect(() => {
    if (!autoplay) return undefined;
    const timer = setInterval(() => setIndex((i) => (i + 1) % count), INTERVAL_MS);
    return () => clearInterval(timer);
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

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured"
      className={cn("relative overflow-hidden md:h-[clamp(540px,74vh,700px)]", t.section)}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      onFocus={() => setHovering(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setHovering(false)}
    >
      {/* Photo */}
      <div className="relative aspect-[4/4.3] w-full sm:aspect-[16/10] md:absolute md:inset-y-0 md:left-[36%] md:right-0 md:aspect-auto md:w-auto" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {slides.map((s, i) => (
          <div key={s.id ?? i} aria-hidden={i !== current} className={cn("absolute inset-0 transition-opacity duration-1000 ease-brand", i === current ? "opacity-100" : "opacity-0")}>
            {(i === 0 || firstLoaded || i === current) && (
              <img
                {...responsiveImage(s.image.url, "hero", "(min-width: 768px) 70vw, 100vw")}
                alt={i === current ? s.image.alt : ""}
                fetchPriority={i === 0 ? "high" : "low"}
                loading={i === 0 ? "eager" : "lazy"}
                onLoad={i === 0 ? () => setFirstLoaded(true) : undefined}
                onError={i === 0 ? () => setFirstLoaded(true) : undefined}
                style={{ objectPosition: s.imagePosition || "center 30%" }}
                className="h-full w-full object-cover"
              />
            )}
          </div>
        ))}
        {/* Fade into the cream: from the bottom on phones, from the left on desktop */}
        <div className={cn("pointer-events-none absolute inset-x-0 -bottom-px h-[38%] bg-gradient-to-t from-10% to-transparent md:hidden", t.fadeUp)} aria-hidden="true" />
        <div className={cn("pointer-events-none absolute inset-y-0 -left-px hidden w-[26%] bg-gradient-to-r from-15% to-transparent md:block", t.fadeSide)} aria-hidden="true" />
      </div>

      {FESTIVE && (
        <div className="hidden md:block" aria-hidden="true">
          <Bauble tone="ivory" thread={46} size={26} className="left-[5%]" />
          <Bauble tone="gold" thread={72} size={32} delay={0.8} className="left-[11%]" />
          <Bauble tone="ivory" thread={28} size={22} delay={1.6} className="left-[18%]" />
          <Bauble tone="gold" thread={56} size={26} delay={0.4} className="left-[25%]" />
        </div>
      )}

      {/* Copy */}
      <div className="container-page relative -mt-10 pb-10 md:mt-0 md:flex md:h-full md:items-center md:pb-0">
        <div className="flex max-w-[520px] flex-col gap-5 md:gap-6" aria-live={autoplay ? "off" : "polite"}>
          {(slide.eyebrow || subline) && (
            <p className={cn("flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.22em] sm:text-xs", t.eyebrow)}>
              <span className={cn("h-px w-8 shrink-0", t.rule)} aria-hidden="true" />
              {slide.eyebrow || subline}
            </p>
          )}
          <div key={`t-${current}`} className="flex animate-fade-up flex-col gap-4 md:gap-5">
            {FESTIVE && (
              <p className="-mb-2 font-serif text-[22px] italic text-gold-300 md:-mb-3 md:text-[28px]">
                Season’s Greetings
              </p>
            )}
            <h1 className={cn("whitespace-pre-line font-display text-[clamp(2.4rem,9.5vw,3.2rem)] leading-[1.05] tracking-[-0.01em] md:text-[clamp(3rem,4.4vw,4.5rem)]", t.title)}>{slide.title}</h1>
            {slide.subtitle && <p className={cn("max-w-[440px] text-base leading-relaxed md:text-[17px]", t.text)}>{slide.subtitle}</p>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-7 gap-y-4">
            {slide.cta && (
              <Link
                to={slide.cta.href}
                className={cn("group inline-flex min-h-[52px] w-full items-center justify-center gap-3 whitespace-nowrap rounded-sm px-8 text-[13px] font-semibold uppercase tracking-[0.16em] transition active:translate-y-px min-[400px]:w-auto", t.cta)}
              >
                {slide.cta.label}
                <ArrowIcon className="transition-transform group-hover:translate-x-1" />
              </Link>
            )}
            {slide.secondaryCta && (
              <Link
                to={slide.secondaryCta.href}
                className={cn("inline-flex min-h-[44px] items-center whitespace-nowrap border-b text-[13px] font-semibold uppercase tracking-[0.16em] transition", t.link)}
              >
                {slide.secondaryCta.label}
              </Link>
            )}
          </div>

          {count > 1 && (
            <div className="mt-3 flex items-center gap-3 md:mt-6">
              {slides.map((s, i) => (
                <button key={s.id ?? i} type="button" onClick={() => setIndex(i)} aria-label={`Go to slide ${i + 1}`} aria-current={i === current} className="group flex h-8 items-center">
                  <span className={cn("relative block h-[2px] w-10 overflow-hidden transition sm:w-14", t.track)}>
                    {i === current && (
                      <span
                        key={`p-${current}`}
                        className={cn("absolute inset-0 origin-left", t.bar)}
                        style={reducedMotion || count < 2 ? undefined : { animation: `story ${INTERVAL_MS}ms linear forwards`, animationPlayState: autoplay ? "running" : "paused" }}
                      />
                    )}
                  </span>
                </button>
              ))}
              <button type="button" onClick={() => setPaused((p) => !p)} aria-label={paused ? "Play slideshow" : "Pause slideshow"} className={cn("ml-1 flex h-8 w-8 items-center justify-center transition", t.pause)}>
                {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
