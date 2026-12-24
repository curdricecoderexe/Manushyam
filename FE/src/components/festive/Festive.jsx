import { useEffect, useRef } from "react";
import { Gift, Snowflake } from "lucide-react";
import { cn } from "../../lib/cn";
import { usePrefersReducedMotion } from "../../hooks/useMediaQuery";

// Christmas decorations for the storefront (shown only in season, see lib/season.js).

// Falling snow over the whole viewport. A canvas behind every click (pointer-events: none), off when the
// visitor prefers reduced motion, and paused while the tab is hidden.
export function Snowfall() {
  const ref = useRef(null);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    if (reducedMotion) return undefined;
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    // One soft flake drawn once, then stamped at every size. The faint warm halo keeps white flakes
    // visible on the cream sections as well as on the dark ones.
    const sprite = document.createElement("canvas");
    sprite.width = sprite.height = 32;
    const s = sprite.getContext("2d");
    s.shadowColor = "rgba(110,80,50,.45)";
    s.shadowBlur = 5;
    const g = s.createRadialGradient(16, 16, 0, 16, 16, 9);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.6, "rgba(255,255,255,.95)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    s.fillStyle = g;
    s.beginPath();
    s.arc(16, 16, 9, 0, Math.PI * 2);
    s.fill();

    let width = 0;
    let height = 0;
    let flakes = [];
    let frame = 0;
    const flake = (y) => {
      const r = Math.random() * 2.6 + 1.4;
      return { x: Math.random() * width, y: y ?? Math.random() * height, r, speed: 0.35 + r * 0.22, phase: Math.random() * Math.PI * 2, drift: Math.random() * 0.5 + 0.2, alpha: Math.random() * 0.4 + 0.6 };
    };

    function resize() {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      flakes = Array.from({ length: Math.min(120, Math.round(width / 13)) }, () => flake());
    }

    function tick() {
      ctx.clearRect(0, 0, width, height);
      for (const f of flakes) {
        f.y += f.speed;
        f.phase += 0.012;
        f.x += Math.sin(f.phase) * f.drift;
        if (f.y > height + 10) Object.assign(f, flake(-10));
        if (f.x > width + 10) f.x = -10;
        else if (f.x < -10) f.x = width + 10;
        const size = f.r * 3.6;
        ctx.globalAlpha = f.alpha;
        ctx.drawImage(sprite, f.x - size / 2, f.y - size / 2, size, size);
      }
      frame = requestAnimationFrame(tick);
    }

    function onVisibility() {
      cancelAnimationFrame(frame);
      if (!document.hidden) frame = requestAnimationFrame(tick);
    }

    resize();
    frame = requestAnimationFrame(tick);
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [reducedMotion]);

  if (reducedMotion) return null;
  return <canvas ref={ref} className="pointer-events-none fixed inset-0 z-[35] h-full w-full" aria-hidden="true" />;
}

export function SantaHat({ className }) {
  return (
    <svg viewBox="0 0 64 54" className={cn("pointer-events-none", className)} aria-hidden="true">
      <path d="M7 42 Q12 12 38 6 Q56 3 59 30 Q52 18 45 19 Q53 29 51 42 Z" fill="#C62030" />
      <path d="M38 6 Q56 3 59 30 Q52 18 45 19 Q40 12 38 6 Z" fill="#9E1622" />
      <rect x="3" y="38" width="52" height="13" rx="6.5" fill="#FFFDF8" stroke="#E8DDCC" strokeWidth="1" />
      <circle cx="58" cy="31" r="6" fill="#FFFDF8" stroke="#E8DDCC" strokeWidth="1" />
    </svg>
  );
}

export function Bow({ className }) {
  return (
    <svg viewBox="0 0 80 58" className={cn("pointer-events-none drop-shadow-[0_3px_4px_rgba(80,10,10,.3)]", className)} aria-hidden="true">
      <path d="M37 27 L25 55 L32 50 L37 57 L42 29 Z" fill="#A3141F" />
      <path d="M43 27 L55 55 L48 50 L43 57 L38 29 Z" fill="#B81A26" />
      <path d="M40 24 C29 4 5 3 7 19 C9 33 30 31 40 25 Z" fill="#D12534" />
      <path d="M40 24 C51 4 75 3 73 19 C71 33 50 31 40 25 Z" fill="#D12534" />
      <path d="M40 24 C31 11 15 9 15 18 C16 25 30 26 40 25 Z" fill="#A3141F" opacity=".55" />
      <path d="M40 24 C49 11 65 9 65 18 C64 25 50 26 40 25 Z" fill="#A3141F" opacity=".55" />
      <rect x="33" y="17" width="14" height="13" rx="5" fill="#B81A26" />
    </svg>
  );
}

export function Holly({ className }) {
  return (
    <svg viewBox="0 0 48 32" className={cn("pointer-events-none", className)} aria-hidden="true">
      <path d="M24 18 C18 8 6 6 2 10 C6 11 6 15 4 17 C9 16 11 19 10 22 C15 19 20 21 24 18 Z" fill="#1F6B45" />
      <path d="M24 18 C30 8 42 6 46 10 C42 11 42 15 44 17 C39 16 37 19 38 22 C33 19 28 21 24 18 Z" fill="#185A3A" />
      <circle cx="20" cy="20" r="4" fill="#C62030" />
      <circle cx="28" cy="20" r="4" fill="#B81A26" />
      <circle cx="24" cy="25" r="4" fill="#D12534" />
    </svg>
  );
}

// A glass bauble hanging on a thin thread from the top edge; it sways gently.
export function Bauble({ tone = "gold", thread = 60, size = 34, delay = 0, className }) {
  const fill = { red: ["#E0475A", "#A3141F"], ivory: ["#FFFDF6", "#D8C6A4"], gold: ["#F1D49A", "#B07F2C"] }[tone];
  const id = `bauble-${tone}-${thread}`;
  return (
    <div className={cn("pointer-events-none absolute top-0 origin-top motion-safe:animate-[sway_5s_ease-in-out_infinite]", className)} style={{ animationDelay: `${delay}s` }} aria-hidden="true">
      <div className="mx-auto w-px bg-gold-300/70" style={{ height: thread }} />
      <svg viewBox="0 0 40 46" style={{ width: size, height: size * 1.15 }} className="-mt-px">
        <defs>
          <radialGradient id={id} cx="35%" cy="40%" r="70%">
            <stop offset="0" stopColor={fill[0]} />
            <stop offset="1" stopColor={fill[1]} />
          </radialGradient>
        </defs>
        <rect x="15" y="0" width="10" height="7" rx="1.5" fill="#D9B57A" />
        <circle cx="20" cy="26" r="19" fill={`url(#${id})`} />
        <ellipse cx="13" cy="19" rx="5" ry="3" fill="#fff" opacity=".45" transform="rotate(-35 13 19)" />
      </svg>
    </div>
  );
}

// Red-and-white candy stripe band.
export function CandyStripe({ className }) {
  return <div className={cn("h-1.5 bg-[repeating-linear-gradient(135deg,#C62030_0_10px,#FFFDF8_10px_20px)]", className)} aria-hidden="true" />;
}

// Scrolling ribbon under the hero: the admin's announcements (Admin → Settings), separated by gifts.
export function FestiveRibbon({ messages }) {
  const items = ["Merry Christmas from Manushyam", ...(messages?.length ? messages : [])];
  const row = (hidden) => (
    <ul className="flex shrink-0 items-center" aria-hidden={hidden || undefined}>
      {items.map((text, i) => (
        <li key={`${text}-${i}`} className="flex items-center whitespace-nowrap">
          <span className="px-5 sm:px-7">{text}</span>
          {i % 2 === 0 ? <Gift className="h-4 w-4 text-cocoa-900" strokeWidth={1.8} /> : <Snowflake className="h-4 w-4 text-cocoa-900" strokeWidth={1.8} />}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="relative overflow-hidden border-y border-gold-700/40 bg-grad-gold py-3 text-[12px] font-semibold uppercase tracking-[0.18em] text-cocoa-950 sm:text-[13px]">
      <div className="flex w-max motion-safe:animate-[marquee_38s_linear_infinite] hover:[animation-play-state:paused]">
        {row(false)}
        {row(true)}
        {row(true)}
        {row(true)}
      </div>
    </div>
  );
}

// A string of warm gold lights hanging in shallow loops along an edge; the bulbs twinkle out of step.
export function StringLights({ className }) {
  const loops = 14;
  const bulbs = [];
  let wire = "M0 2";
  for (let i = 0; i < loops; i++) {
    const x = i * 100;
    wire += ` Q${x + 50} 18 ${x + 100} 2`;
    bulbs.push({ x: x + 50, y: 10 });
  }
  return (
    <svg viewBox={`0 0 ${loops * 100} 26`} preserveAspectRatio="none" className={cn("pointer-events-none h-[18px] w-full overflow-visible", className)} aria-hidden="true">
      <path d={wire} fill="none" stroke="rgb(var(--c-cocoa-800) / .45)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      {bulbs.map((b, i) => (
        <g key={b.x}>
          <rect x={b.x - 2.5} y={b.y - 1} width="5" height="4" rx="1" fill="#8E6A3A" />
          <ellipse
            cx={b.x}
            cy={b.y + 7}
            rx="4"
            ry="6"
            fill={i % 3 === 1 ? "#FFF6E0" : "#F2C66D"}
            className="motion-safe:animate-[twinkle_2.4s_ease-in-out_infinite]"
            style={{ animationDelay: `${(i % 4) * 0.6}s`, filter: "drop-shadow(0 0 4px rgba(242,198,109,.9))" }}
          />
        </g>
      ))}
    </svg>
  );
}

// Gold and ivory baubles hanging into the top-right corner of a page banner (the banner needs
// position: relative and overflow: hidden).
export function FestiveHang({ className }) {
  return (
    <div className={cn("pointer-events-none absolute inset-y-0 right-0 w-[180px] sm:w-[260px]", className)} aria-hidden="true">
      <Bauble tone="gold" thread={36} size={24} className="right-[78%] hidden sm:block" delay={0.5} />
      <Bauble tone="ivory" thread={64} size={30} className="right-[56%]" delay={1.2} />
      <Bauble tone="gold" thread={22} size={20} className="right-[36%]" />
      <Bauble tone="gold" thread={50} size={28} className="right-[12%]" delay={0.9} />
    </div>
  );
}

// "Season's Greetings" line for page banners.
export function GreetingLine({ className }) {
  return <p className={cn("font-serif text-lg italic text-gold-700", className)}>Season’s Greetings</p>;
}
