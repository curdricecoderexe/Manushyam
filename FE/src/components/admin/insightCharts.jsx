import { useId, useState } from "react";
import { cn } from "../../lib/cn";

// Dashboard charts, drawn in SVG/HTML with the admin theme's chart tokens (validated pair: --c-chart, --c-chart-2).
// Every chart has a hover/focus tooltip and a table view; text stays in the text inks, colour only marks identity.
const SERIES = ["rgb(var(--c-chart))", "rgb(var(--c-chart-2))"];
const pct = (v) => `${(v * 100).toFixed(v > 0 && v < 0.1 ? 1 : 0)}%`;

function ChartFrame({ title, subtitle, table, children, className }) {
  const id = useId();
  const [showTable, setShowTable] = useState(false);
  return (
    <figure aria-labelledby={`${id}-t`} className={cn("flex flex-col gap-4", className)}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <figcaption id={`${id}-t`} className="text-[15px] font-semibold text-cocoa-900">
            {title}
          </figcaption>
          {subtitle && <p className="text-xs text-ink-500">{subtitle}</p>}
        </div>
        {table && (
          <button type="button" onClick={() => setShowTable((s) => !s)} aria-pressed={showTable} className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gold-700 ring-1 ring-inset ring-sand-400/70 hover:bg-cream-100">
            {showTable ? "Show chart" : "Show table"}
          </button>
        )}
      </div>
      {showTable ? table : children}
    </figure>
  );
}

function SimpleTable({ head, rows }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-sand-400 text-left text-ink-500">
          {head.map((h, i) => (
            <th key={h} className={cn("py-1.5 font-medium", i > 0 && "text-right")}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r[0]} className="border-b border-sand-400/60">
            {r.map((c, i) => (
              <td key={i} className={cn("py-1.5", i > 0 && "text-right tabular-nums")}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function niceMax(max) {
  if (max <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(max / 4));
  return [1, 2, 2.5, 5, 10].map((m) => m * step).find((s) => s * 4 >= max) * 4;
}

// Single-series area over time with a crosshair tooltip. One axis, recessive grid.
export function AreaTrend({ title, subtitle, data, format = (v) => v.toLocaleString("en-IN"), height = 220, emptyText = "Nothing in this period yet." }) {
  const gid = useId().replace(/:/g, "");
  const [active, setActive] = useState(null);
  const W = 600;
  const H = 200;
  const max = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const ticks = [0, 1, 2, 3, 4].map((i) => (max / 4) * i);
  const x = (i) => (data.length > 1 ? (i / (data.length - 1)) * W : W / 2);
  const y = (v) => H - (max ? (v / max) * H : 0);
  const line = data.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join("");
  const area = `${line}L${W},${H}L0,${H}Z`;
  const labelEvery = Math.max(1, Math.ceil(data.length / 8));
  const a = active === null ? null : data[active];
  if (!data.some((d) => d.value > 0))
    return (
      <ChartFrame title={title} subtitle={subtitle}>
        <p className="flex items-center justify-center rounded-xl border border-dashed border-sand-400 text-sm text-ink-500" style={{ height }}>
          {emptyText}
        </p>
      </ChartFrame>
    );
  return (
    <ChartFrame title={title} subtitle={subtitle} table={<SimpleTable head={["Day", title]} rows={data.map((d) => [d.fullLabel ?? d.label, format(d.value)])} />}>
      <div className="flex gap-2">
        <div className="flex flex-col justify-between pb-6 text-right text-[11px] tabular-nums text-ink-500" style={{ height }} aria-hidden="true">
          {[...ticks].reverse().map((t) => (
            <span key={t} className="leading-none">
              {format(t)}
            </span>
          ))}
        </div>
        <div className="relative flex-1" style={{ height }}>
          <div className="absolute inset-x-0 bottom-6 top-0">
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
              <defs>
                <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={SERIES[0]} stopOpacity="0.28" />
                  <stop offset="100%" stopColor={SERIES[0]} stopOpacity="0.02" />
                </linearGradient>
              </defs>
              {ticks.map((t) => (
                <line key={t} x1="0" x2={W} y1={y(t)} y2={y(t)} stroke="rgb(var(--c-sand-400))" strokeOpacity={t === 0 ? 1 : 0.6} strokeDasharray={t === 0 ? undefined : "3 4"} vectorEffect="non-scaling-stroke" />
              ))}
              <path d={area} fill={`url(#${gid})`} />
              <path d={line} fill="none" stroke={SERIES[0]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              {a && <line x1={x(active)} x2={x(active)} y1="0" y2={H} stroke="rgb(var(--c-ink-500))" strokeOpacity="0.5" vectorEffect="non-scaling-stroke" />}
            </svg>
            {a && (
              <>
                <span className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-panel" style={{ left: `${(x(active) / W) * 100}%`, top: `${(y(a.value) / H) * 100}%`, background: SERIES[0] }} />
                <span
                  role="tooltip"
                  className={cn("pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-lg bg-[#140D07] px-3 py-2 text-xs text-white shadow-lg", active > data.length / 2 ? "-translate-x-[calc(100%+10px)]" : "translate-x-[10px]")}
                  style={{ left: `${(x(active) / W) * 100}%` }}
                >
                  <span className="block text-[11px] text-white/60">{a.fullLabel ?? a.label}</span>
                  <span className="font-semibold tabular-nums">{format(a.value)}</span>
                </span>
              </>
            )}
            {/* Hit targets: one slice per point, the full height of the plot. */}
            <ul className="absolute inset-0 flex" onMouseLeave={() => setActive(null)}>
              {data.map((d, i) => (
                <li key={d.key} className="h-full flex-1">
                  <span tabIndex={0} role="img" aria-label={`${d.fullLabel ?? d.label}: ${format(d.value)}`} onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)} className="block h-full outline-none" />
                </li>
              ))}
            </ul>
          </div>
          <div className="absolute inset-x-0 bottom-0 h-6" aria-hidden="true">
            {data.map((d, i) =>
              i % labelEvery === 0 ? (
                <span key={d.key} className="absolute -translate-x-1/2 whitespace-nowrap pt-1.5 text-[11px] text-ink-500" style={{ left: `${(x(i) / W) * 100}%` }}>
                  {d.label}
                </span>
              ) : null
            )}
          </div>
        </div>
      </div>
    </ChartFrame>
  );
}

// Part-to-whole for two or three named parts: a donut with a 2px surface gap, total in the middle, legend with values.
export function Donut({ title, subtitle, parts, format = (v) => v.toLocaleString("en-IN"), centerLabel = "Total" }) {
  const [active, setActive] = useState(null);
  const total = parts.reduce((s, p) => s + p.value, 0);
  const R = 42;
  const C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <ChartFrame title={title} subtitle={subtitle} table={<SimpleTable head={["Part", "Value", "Share"]} rows={parts.map((p) => [p.name, format(p.value), pct(total ? p.value / total : 0)])} />}>
      <div className="flex flex-wrap items-center gap-5">
        <div className="relative h-36 w-36 shrink-0">
          <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" role="img" aria-label={parts.map((p) => `${p.name} ${pct(total ? p.value / total : 0)}`).join(", ")}>
            <circle cx="50" cy="50" r={R} fill="none" stroke="rgb(var(--c-panel-sunken))" strokeWidth="12" />
            {total > 0 &&
              parts.map((p, i) => {
                const len = (p.value / total) * C;
                const gap = parts.filter((q) => q.value > 0).length > 1 ? 1.2 : 0;
                const seg = (
                  <circle
                    key={p.name}
                    cx="50"
                    cy="50"
                    r={R}
                    fill="none"
                    stroke={p.color ?? SERIES[i]}
                    strokeWidth={active === i ? 14 : 12}
                    strokeDasharray={`${Math.max(0, len - gap)} ${C}`}
                    strokeDashoffset={-offset}
                    className="transition-[stroke-width] duration-150"
                    onMouseEnter={() => setActive(i)}
                    onMouseLeave={() => setActive(null)}
                  />
                );
                offset += len;
                return seg;
              })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="text-[11px] text-ink-500">{active === null ? centerLabel : parts[active].name}</span>
            <span className="text-lg font-semibold tabular-nums text-cocoa-900">{active === null ? format(total) : format(parts[active].value)}</span>
          </div>
        </div>
        <ul className="flex min-w-[140px] flex-1 flex-col gap-2.5 text-sm">
          {parts.map((p, i) => (
            <li key={p.name} className="flex items-center gap-2.5" onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)}>
              <span className="h-3 w-3 shrink-0 rounded-[3px]" style={{ background: p.color ?? SERIES[i] }} aria-hidden="true" />
              <span className="flex-1 text-cocoa-900">{p.name}</span>
              <span className="tabular-nums text-cocoa-900">
                {format(p.value)} <span className="text-ink-500">· {pct(total ? p.value / total : 0)}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </ChartFrame>
  );
}

// Order funnel: one hue, bars shrinking stage by stage, with step conversion between them.
export function Funnel({ title, subtitle, stages }) {
  const top = stages[0]?.count ?? 0;
  return (
    <ChartFrame title={title} subtitle={subtitle} table={<SimpleTable head={["Stage", "Orders", "Of placed"]} rows={stages.map((s) => [s.label, s.count.toLocaleString("en-IN"), pct(top ? s.count / top : 0)])} />}>
      <ol className="flex flex-col gap-2">
        {stages.map((s, i) => {
          const share = top ? s.count / top : 0;
          const prev = stages[i - 1]?.count;
          return (
            <li key={s.label} className="flex flex-col gap-1">
              {i > 0 && prev > 0 && <span className="text-[11px] text-ink-500">↓ {pct(s.count / prev)} moved on</span>}
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="text-cocoa-900">{s.label}</span>
                <span className="tabular-nums text-cocoa-900">
                  {s.count.toLocaleString("en-IN")} <span className="text-ink-500">· {pct(share)}</span>
                </span>
              </div>
              <span className="h-2.5 overflow-hidden rounded-full bg-panel-sunken" aria-hidden="true">
                <span className="block h-full rounded-full" style={{ width: `${Math.max(share * 100, s.count ? 2 : 0)}%`, background: SERIES[0], opacity: 1 - i * 0.16 }} />
              </span>
            </li>
          );
        })}
      </ol>
    </ChartFrame>
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hourLabel = (h) => (h === 0 ? "12 am" : h < 12 ? `${h} am` : h === 12 ? "12 pm" : `${h - 12} pm`);

// When orders come in: weekday × hour, one hue light → dark (sequential). Rows start on Monday.
export function Heatmap({ title, subtitle, grid }) {
  const [active, setActive] = useState(null);
  const order = [1, 2, 3, 4, 5, 6, 0];
  const max = Math.max(1, ...grid.flat());
  const total = grid.flat().reduce((a, b) => a + b, 0);
  const busiest = grid.flatMap((row, d) => row.map((n, h) => ({ d, h, n }))).sort((a, b) => b.n - a.n)[0];
  const table = <SimpleTable head={["Day", "Orders", "Busiest hour"]} rows={order.map((d) => [DAYS[d], grid[d].reduce((a, b) => a + b, 0), grid[d].some(Boolean) ? hourLabel(grid[d].indexOf(Math.max(...grid[d]))) : "—"])} />;
  return (
    <ChartFrame title={title} subtitle={total && busiest?.n ? `${subtitle} Busiest: ${DAYS[busiest.d]} around ${hourLabel(busiest.h)}.` : subtitle} table={table}>
      <div className="overflow-x-auto">
        <div className="min-w-[560px]">
          <div className="grid grid-cols-[36px_repeat(24,minmax(0,1fr))] gap-[2px]">
            {order.map((d) => (
              <div key={d} className="contents">
                <span className="flex items-center text-[11px] text-ink-500">{DAYS[d]}</span>
                {grid[d].map((n, h) => (
                  <span
                    key={h}
                    tabIndex={0}
                    role="img"
                    aria-label={`${DAYS[d]} ${hourLabel(h)}: ${n} order${n === 1 ? "" : "s"}`}
                    onMouseEnter={() => setActive({ d, h, n })}
                    onMouseLeave={() => setActive(null)}
                    onFocus={() => setActive({ d, h, n })}
                    onBlur={() => setActive(null)}
                    className={cn("aspect-square rounded-[3px] outline-none ring-cocoa-900 focus-visible:ring-2", active?.d === d && active?.h === h && "ring-2")}
                    style={{ background: n ? `rgb(var(--c-chart) / ${0.15 + 0.85 * (n / max)})` : "rgb(var(--c-panel-sunken))" }}
                  />
                ))}
              </div>
            ))}
            <span />
            {Array.from({ length: 24 }, (_, h) => (
              <span key={h} className="pt-1 text-center text-[10px] text-ink-500">
                {h % 3 === 0 ? hourLabel(h).replace(" ", "") : ""}
              </span>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between gap-3 text-[11px] text-ink-500">
            <span aria-live="polite">{active ? `${DAYS[active.d]} ${hourLabel(active.h)} – ${active.n} order${active.n === 1 ? "" : "s"}` : "Hover a cell for details"}</span>
            <span className="flex items-center gap-1.5">
              Fewer
              {[0.15, 0.36, 0.58, 0.79, 1].map((o) => (
                <span key={o} className="h-3 w-3 rounded-[3px]" style={{ background: `rgb(var(--c-chart) / ${o})` }} aria-hidden="true" />
              ))}
              More
            </span>
          </div>
        </div>
      </div>
    </ChartFrame>
  );
}

// A rate against a target as a meter, with a status word (never colour alone).
export function RateMeter({ title, subtitle, rate, good = 0.1, bad = 0.2, detail }) {
  const status = rate <= good ? { word: "Healthy", cls: "bg-leaf-800", text: "text-leaf-800" } : rate <= bad ? { word: "Watch", cls: "bg-warn-800", text: "text-warn-800" } : { word: "High", cls: "bg-danger-600", text: "text-danger-600" };
  return (
    <ChartFrame title={title} subtitle={subtitle}>
      <div className="flex items-baseline gap-3">
        <span className="text-3xl font-semibold tabular-nums text-cocoa-900">{pct(rate)}</span>
        <span className={cn("text-sm font-semibold", status.text)}>{status.word}</span>
      </div>
      <div className="relative h-2.5 overflow-hidden rounded-full bg-panel-sunken" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(rate * 100)} aria-label={title}>
        <span className={cn("block h-full rounded-full", status.cls)} style={{ width: `${Math.min(rate * 100 * 2.5, 100)}%` }} />
      </div>
      <div className="flex justify-between text-[11px] text-ink-500">
        <span>0%</span>
        <span>Target ≤ {pct(good)}</span>
        <span>40%+</span>
      </div>
      {detail && <p className="text-xs text-ink-500">{detail}</p>}
    </ChartFrame>
  );
}
