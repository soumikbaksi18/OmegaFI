"use client";

import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/format";
import type { Strategy, StrategyId } from "@/lib/types";

/** Fixed series order: colour follows the strategy, never its rank. */
export const SERIES_ORDER: StrategyId[] = ["adaptive", "wide", "tight", "ai-pilot", "volume-seeker"];
export const seriesColor = (id: StrategyId) => `var(--s-${id})`;
export const bySeries = (list: Strategy[]) =>
  [...list].sort((a, b) => SERIES_ORDER.indexOf(a.id) - SERIES_ORDER.indexOf(b.id));

/** Glass card with a quiet title row, in the app's existing card language. */
export function ChartCard({
  title,
  sub,
  right,
  footer,
  className,
  children,
}: {
  title: React.ReactNode;
  sub?: React.ReactNode;
  right?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("glass relative rounded-[26px] p-4", className)}>
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[14px] font-medium text-fg/90">{title}</h3>
          {sub && <p className="mt-0.5 text-[11.5px] text-fg/45">{sub}</p>}
        </div>
        {right}
      </header>
      {children}
      {footer && <footer className="mt-3 text-[11px] leading-relaxed text-fg/40">{footer}</footer>}
    </section>
  );
}

type Tone = "good" | "bad" | "flat";
const TONE: Record<Tone, string> = {
  good: "bg-gain/12 text-gain",
  bad: "bg-loss/12 text-loss",
  flat: "bg-fg/8 text-fg/55",
};

/** Direction of a change, honouring metrics where lower is better. */
export function toneOf(value: number, { invert = false, flat = 0.05 } = {}): Tone {
  if (Math.abs(value) < flat) return "flat";
  return value > 0 !== invert ? "good" : "bad";
}

/** Micro-diff chip: arrow + signed label in the status inks (never colour alone). */
export function Delta({
  value,
  label,
  invert,
  flat,
  className,
}: {
  value: number;
  label: string;
  invert?: boolean;
  flat?: number;
  className?: string;
}) {
  const tone = toneOf(value, { invert, flat });
  const Icon = tone === "flat" ? ArrowRight : value > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium tabular",
        TONE[tone],
        className,
      )}
    >
      <Icon size={11} strokeWidth={2.4} />
      {label}
    </span>
  );
}

export const signed = (n: number, digits = 1, unit = "") => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(digits)}${unit}`;
export const signedUsd = (n: number, digits = 0) =>
  `${n > 0 ? "+" : n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

/** Compact segmented control, devl-style: recessed track, raised active segment. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className,
  label,
}: {
  options: readonly { value: T; label: React.ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex rounded-xl bg-fg/[0.06] p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "flex-1 rounded-[10px] px-2.5 py-1 text-[11.5px] font-medium transition",
            value === o.value ? "bg-fg/12 text-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.08)]" : "text-fg/50 hover:text-fg/80",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Dot({ color, className, hollow }: { color: string; className?: string; hollow?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-2 shrink-0 rounded-full", className)}
      style={hollow ? { boxShadow: `inset 0 0 0 1.5px ${color}` } : { background: color }}
    />
  );
}

/** Floating tooltip positioned in % of its relative parent. */
export function Tip({ x, y, children, align = "center" }: { x: number; y: number; children: React.ReactNode; align?: "center" | "left" | "right" }) {
  const tx = align === "center" ? "-50%" : align === "left" ? "0%" : "-100%";
  return (
    <div
      role="tooltip"
      className="glass-strong pointer-events-none absolute z-20 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[11px] leading-snug text-fg"
      style={{ left: `${x}%`, top: `${y}%`, transform: `translate(${tx}, calc(-100% - 8px))` }}
    >
      {children}
    </div>
  );
}

/** Thin 2px line (+ optional soft area) for sparkline rows and tiles. */
export function MiniLine({
  data,
  color = "var(--accent)",
  className,
  area = true,
  dot = true,
}: {
  data: number[];
  color?: string;
  className?: string;
  area?: boolean;
  dot?: boolean;
}) {
  const w = 100;
  const h = 32;
  const d = data.length > 1 ? data : [data[0] ?? 0, data[0] ?? 0];
  const min = Math.min(...d);
  const max = Math.max(...d);
  const pts = d.map((v, i) => [(i / (d.length - 1)) * w, h - 3 - ((v - min) / (max - min || 1)) * (h - 6)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={cn("overflow-visible", className)} aria-hidden>
      {area && <path d={`${line} L${w} ${h} L0 ${h} Z`} style={{ fill: color }} opacity={0.12} />}
      <path d={line} fill="none" style={{ stroke: color }} strokeWidth={1.6} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      {dot && <circle cx={lx} cy={ly} r={1.8} style={{ fill: color }} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

/** Polar helpers for donuts, rings, gauges and sunbursts (0 rad = 12 o'clock, clockwise).
 *  Rounded to 0.01: Node and browsers disagree in the last float digit of sin/cos, which breaks hydration. */
const r2 = (v: number) => Math.round(v * 100) / 100;
export const polar = (cx: number, cy: number, r: number, a: number) => [r2(cx + r * Math.sin(a)), r2(cy - r * Math.cos(a))] as const;

/** Annular sector path between radii r0 < r1 from angle a0 to a1. */
export function arcPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number) {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, r1, a0);
  const [x1, y1] = polar(cx, cy, r1, a1);
  const [x2, y2] = polar(cx, cy, r0, a1);
  const [x3, y3] = polar(cx, cy, r0, a0);
  return `M${x0} ${y0} A${r1} ${r1} 0 ${large} 1 ${x1} ${y1} L${x2} ${y2} A${r0} ${r0} 0 ${large} 0 ${x3} ${y3} Z`;
}

/** Open arc (for stroked rings/gauges). */
export function strokeArc(cx: number, cy: number, r: number, a0: number, a1: number) {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  return `M${x0} ${y0} A${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

/** Histories can be short in live mode (few checkpoints): always return ≥ 2 points. */
export const series2 = (h: number[], fallback: number) => (h.length >= 2 ? h : [h[0] ?? fallback, h[0] ?? fallback]);
