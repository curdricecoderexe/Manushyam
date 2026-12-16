import { useId, useState } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { StatusPill } from "../ui/primitives";
import { cn } from "../../lib/cn";
import { DAYS, INCIDENT_STATUS_LABEL, INCIDENT_STATUS_TONE, POSTURE_STATUS, bucket } from "../../lib/blueTeam";

// One sequential hue (the admin gold/brown ramp), light → dark; the dark theme remaps the same
// tokens so higher values stay more prominent there too. Bucket 0 = no activity.
const RAMP = ["bg-panel-sunken", "bg-gold-100", "bg-gold-300", "bg-gold-500", "bg-gold-700"];

export function IncidentStatusPill({ status }) {
  return <StatusPill tone={INCIDENT_STATUS_TONE[status]}>{INCIDENT_STATUS_LABEL[status] ?? status}</StatusPill>;
}

function TableToggle({ showTable, onToggle }) {
  return (
    <button type="button" onClick={onToggle} className="text-xs font-semibold text-gold-700 underline-offset-2 hover:underline">
      {showTable ? "Show chart" : "Show as table"}
    </button>
  );
}

function RampLegend({ max, unit }) {
  return (
    <div className="flex items-center gap-2 text-[11px] text-ink-500" aria-hidden="true">
      <span>Fewer</span>
      {RAMP.map((c) => (
        <span key={c} className={cn("h-3 w-3 rounded-[3px] ring-1 ring-inset ring-sand-400/40", c)} />
      ))}
      <span>
        More{max ? ` (max ${max.toLocaleString("en-IN")} ${unit})` : ""}
      </span>
    </div>
  );
}

// 7 × 24 attack heatmap (India time). Hover shows the cell; the table view lists every busy hour.
export function Heatmap({ grid, title = "When attacks happen" }) {
  const id = useId();
  const [hover, setHover] = useState(null);
  const [showTable, setShowTable] = useState(false);
  const max = Math.max(0, ...grid.flat());
  const busy = grid.flatMap((row, d) => row.map((n, h) => ({ d, h, n }))).filter((c) => c.n > 0).sort((a, b) => b.n - a.n);
  const hourLabel = (h) => `${String(h).padStart(2, "0")}:00`;

  return (
    <figure aria-labelledby={`${id}-t`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <figcaption id={`${id}-t`} className="text-[15px] font-semibold text-cocoa-900">
          {title}
          <span className="ml-2 text-xs font-normal text-ink-500">India time · non-info events</span>
        </figcaption>
        <TableToggle showTable={showTable} onToggle={() => setShowTable((v) => !v)} />
      </div>
      {showTable ? (
        busy.length ? (
          <table className="w-full max-w-md text-sm">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="text-left text-ink-500">
                <th className="py-1 font-medium">Day</th>
                <th className="py-1 font-medium">Hour</th>
                <th className="py-1 text-right font-medium">Events</th>
              </tr>
            </thead>
            <tbody>
              {busy.slice(0, 50).map((c) => (
                <tr key={`${c.d}-${c.h}`} className="border-t border-sand-400/50">
                  <td className="py-1">{DAYS[c.d]}</td>
                  <td className="py-1">{hourLabel(c.h)}</td>
                  <td className="py-1 text-right tabular-nums">{c.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-ink-500">No events in this period.</p>
        )
      ) : (
        <>
          <p className="h-5 text-xs text-ink-700" aria-live="polite">
            {hover ? `${DAYS[hover.d]} ${hourLabel(hover.h)}–${hourLabel((hover.h + 1) % 24)} · ${hover.n} event${hover.n === 1 ? "" : "s"}` : "Hover a cell for the count"}
          </p>
          <div className="overflow-x-auto" aria-hidden="true">
            <div className="grid min-w-[560px] gap-[2px]" style={{ gridTemplateColumns: "36px repeat(24, minmax(0, 1fr))" }} onMouseLeave={() => setHover(null)}>
              <span />
              {Array.from({ length: 24 }, (_, h) => (
                <span key={h} className="text-center text-[10px] tabular-nums text-ink-500">
                  {h % 3 === 0 ? String(h).padStart(2, "0") : ""}
                </span>
              ))}
              {grid.map((row, d) => (
                <div key={DAYS[d]} className="contents">
                  <span className="pr-1 text-right text-[11px] leading-[18px] text-ink-500">{DAYS[d]}</span>
                  {row.map((n, h) => (
                    <span
                      key={h}
                      data-cell
                      onMouseEnter={() => setHover({ d, h, n })}
                      className={cn("h-[18px] rounded-[3px] transition-shadow", RAMP[bucket(n, max)], hover?.d === d && hover?.h === h && "ring-2 ring-cocoa-900")}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
          <RampLegend max={max} unit="events" />
          <p className="sr-only">{busy.length ? `Busiest: ${busy.slice(0, 3).map((c) => `${DAYS[c.d]} ${hourLabel(c.h)} with ${c.n}`).join("; ")}. Use “Show as table” for every hour.` : "No events in this period."}</p>
        </>
      )}
    </figure>
  );
}

// MITRE ATT&CK coverage: one column per tactic; each technique card carries a ramp strip for how
// much evidence was seen, the incident count, and which detections cover it.
export function AttackMatrix({ tactics, detectionTitles = {} }) {
  const id = useId();
  const max = Math.max(0, ...tactics.flatMap((t) => t.techniques.map((x) => x.events)));
  return (
    <figure aria-labelledby={`${id}-t`} className="flex flex-col gap-3">
      <figcaption id={`${id}-t`} className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[15px] font-semibold text-cocoa-900">MITRE ATT&amp;CK coverage</span>
        <RampLegend max={max} unit="events" />
      </figcaption>
      <div className="overflow-x-auto">
        <ol className="grid min-w-[880px] gap-3" style={{ gridTemplateColumns: `repeat(${tactics.length}, minmax(0, 1fr))` }}>
          {tactics.map((tactic) => (
            <li key={tactic.id} className="flex flex-col gap-2">
              <h4 className="border-b-2 border-cocoa-900 pb-1.5 text-xs font-semibold text-cocoa-900">
                {tactic.name}
                <span className="block font-mono text-[10px] font-normal text-ink-500">{tactic.id}</span>
              </h4>
              <ul className="flex flex-col gap-2" aria-label={`${tactic.name} techniques`}>
                {tactic.techniques.map((t) => (
                  <li
                    key={t.id}
                    className="relative overflow-hidden rounded-md border border-sand-400/70 bg-panel py-2 pl-3.5 pr-2 text-[11px] leading-snug"
                    title={`${t.id} ${t.name}: ${t.events} events, ${t.incidents} incidents${t.detections.length ? `, detected by ${t.detections.map((d) => detectionTitles[d] ?? d).join(", ")}` : ", no detection rule"}`}
                  >
                    <span className={cn("absolute inset-y-0 left-0 w-1.5", RAMP[bucket(t.events, max)])} aria-hidden="true" />
                    <span className="block font-mono text-[10px] text-ink-500">{t.id}</span>
                    <span className="block font-medium text-cocoa-900">{t.name}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink-700">
                      <span className="tabular-nums">{t.events.toLocaleString("en-IN")} events</span>
                      {t.incidents > 0 && (
                        <span className="inline-flex items-center gap-0.5 font-semibold text-danger-600">
                          <CircleAlert className="h-3 w-3" aria-hidden="true" />
                          {t.incidents} incident{t.incidents === 1 ? "" : "s"}
                        </span>
                      )}
                    </span>
                    <span className={cn("mt-0.5 block", t.detections.length ? "text-ink-500" : "font-medium text-warn-800")}>{t.detections.length ? `${t.detections.length} detection${t.detections.length === 1 ? "" : "s"}` : "Logged only — no detection"}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </div>
    </figure>
  );
}

// Ranked horizontal bars (single series, one hue). Value labels use text ink.
export function BarList({ title, items, empty = "Nothing yet." }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-[15px] font-semibold text-cocoa-900">{title}</h3>
      {items.length ? (
        <ul className="flex flex-col gap-2.5" aria-label={title}>
          {items.map((i) => (
            <li key={i.key} className="flex flex-col gap-1" title={i.hint}>
              <span className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-cocoa-900">{i.label}</span>
                <span className="shrink-0 tabular-nums text-ink-700">
                  {i.value.toLocaleString("en-IN")}
                  {i.suffix && <span className="ml-1 text-xs text-ink-500">{i.suffix}</span>}
                </span>
              </span>
              <span className="h-2 overflow-hidden rounded-full bg-panel-sunken" aria-hidden="true">
                <span className="block h-full rounded-full bg-gold-500" style={{ width: `${Math.max(2, (i.value / max) * 100)}%` }} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-500">{empty}</p>
      )}
    </div>
  );
}

const POSTURE_ICON = { pass: CircleCheck, warn: TriangleAlert, fail: CircleAlert, info: Info };
const POSTURE_TEXT = { pass: "text-leaf-800", warn: "text-warn-800", fail: "text-danger-600", info: "text-ink-500" };

export function PostureIcon({ status }) {
  const Icon = POSTURE_ICON[status] ?? Info;
  return <Icon className={cn("h-4 w-4 shrink-0", POSTURE_TEXT[status])} aria-hidden="true" />;
}

// Hero number + meter. The meter colour is a status (good / warning / critical) shown with its label.
export function PostureScore({ score, grade, counts }) {
  const status = score >= 75 ? "pass" : score >= 50 ? "warn" : "fail";
  const fill = { pass: "bg-leaf-800", warn: "bg-warn-800", fail: "bg-danger-600" }[status];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end gap-3">
        <span className="font-sans text-[44px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-cocoa-900">{score}</span>
        <span className="pb-1 text-sm text-ink-500">/ 100</span>
        <span className="ml-auto inline-flex items-center gap-1.5 pb-1">
          <PostureIcon status={status} />
          <span className="text-sm font-semibold text-cocoa-900">Grade {grade}</span>
        </span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-panel-sunken" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score} aria-label="Security posture score">
        <div className={cn("h-full rounded-full", fill)} style={{ width: `${score}%` }} />
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-700">
        {["pass", "warn", "fail"].map((s) => (
          <span key={s} className="inline-flex items-center gap-1">
            <PostureIcon status={s} /> {counts[s]} {POSTURE_STATUS[s].label.toLowerCase()}
          </span>
        ))}
      </p>
    </div>
  );
}
