"use client";

import { useMemo, useState } from "react";
import { pct, usdCompact } from "@/lib/format";
import type { Strategy, StrategyId } from "@/lib/types";
import {
  ChartCard,
  Delta,
  Dot,
  MiniLine,
  Tip,
  arcPath,
  bySeries,
  polar,
  series2,
  seriesColor,
  signed,
  strokeArc,
} from "./kit";

const GAP = 0.035; // radians between adjacent fills (the 2px surface gap)
const tvlTotal = (l: Strategy[]) => l.reduce((a, s) => a + s.tvlUsd, 0);
const working = (s: Strategy) => s.tvlUsd * (s.scorecard.timeInRange / 100);

/** Align every history to the shortest one, newest last. */
function alignedHistories(list: Strategy[]) {
  const hs = list.map((s) => series2(s.history, s.scorecard.feeApr));
  const n = Math.min(...hs.map((h) => h.length));
  return hs.map((h) => h.slice(h.length - n));
}

/* ───────────────────────────── KPI sparklines ───────────────────────────── */

export function KpiTiles({ strategies }: { strategies: Strategy[] }) {
  const list = bySeries(strategies);
  const tvl = tvlTotal(list);
  const hs = alignedHistories(list);
  const days = hs[0]?.length ?? 0;
  const weighted = Array.from({ length: days }, (_, d) => (tvl ? list.reduce((a, s, i) => a + s.tvlUsd * hs[i][d], 0) / tvl : 0));
  const best = Array.from({ length: days }, (_, d) => Math.max(...hs.map((h) => h[d])));
  const spread = Array.from({ length: days }, (_, d) => best[d] - Math.min(...hs.map((h) => h[d])));
  const bestNow = list[hs.findIndex((h) => h[days - 1] === best[days - 1])];
  const work = list.reduce((a, s) => a + working(s), 0);
  const first = (a: number[]) => a[0];
  const last = (a: number[]) => a[a.length - 1];

  return (
    <ChartCard title="Overview" sub={`Last ${days} checkpoints · change vs first`}>
      <div className="grid grid-cols-2 gap-2">
        <Tile label="Fee APR" hint="TVL-weighted" value={pct(last(weighted))} delta={last(weighted) - first(weighted)}>
          <MiniLine data={weighted} className="h-8 w-full" />
        </Tile>
        <Tile label="Best strategy" hint={bestNow?.name ?? "—"} value={pct(last(best))} delta={last(best) - first(best)}>
          <MiniLine data={best} className="h-8 w-full" />
        </Tile>
        <Tile label="APR spread" hint="best − worst" value={`${last(spread).toFixed(1)} pp`} delta={last(spread) - first(spread)} invert>
          <MiniLine data={spread} className="h-8 w-full" />
        </Tile>
        <Tile label="Working TVL" hint={`of ${usdCompact(tvl)}`} value={usdCompact(work)} deltaLabel={pct(tvl ? (work / tvl) * 100 : 0, 0)}>
          <div className="flex h-8 items-end gap-[3px]" aria-label="Time in range by strategy">
            {list.map((s) => (
              <div key={s.id} className="flex h-full flex-1 flex-col justify-end" title={`${s.name} · ${pct(s.scorecard.timeInRange, 0)} in range`}>
                <div className="rounded-t-[3px]" style={{ height: `${Math.max(8, s.scorecard.timeInRange)}%`, background: seriesColor(s.id) }} />
              </div>
            ))}
          </div>
        </Tile>
      </div>
    </ChartCard>
  );
}

function Tile(props: {
  label: string;
  hint: string;
  value: string;
  delta?: number;
  deltaLabel?: string;
  invert?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl bg-fg/[0.04] p-3 light:bg-white/60">
      <div className="flex items-center justify-between gap-1">
        <p className="truncate text-[11px] text-fg/55">{props.label}</p>
        {props.delta !== undefined ? (
          <Delta value={props.delta} label={signed(props.delta, 1, " pp")} invert={props.invert} />
        ) : (
          props.deltaLabel && <span className="rounded-md bg-fg/8 px-1.5 py-0.5 text-[10.5px] font-medium tabular text-fg/60">{props.deltaLabel}</span>
        )}
      </div>
      <p className="mt-1 text-[18px] font-semibold leading-tight tabular">{props.value}</p>
      <p className="truncate text-[10.5px] text-fg/40">{props.hint}</p>
      <div className="mt-2">{props.children}</div>
    </div>
  );
}

/* ───────────────────────────── TVL donut + legend ───────────────────────────── */

export function TvlDonut({ strategies }: { strategies: Strategy[] }) {
  const list = bySeries(strategies);
  const total = tvlTotal(list);
  const [hover, setHover] = useState<StrategyId | null>(null);
  const C = 66;
  const arcs: { s: Strategy; a0: number; a1: number }[] = [];
  for (let i = 0, a = 0; i < list.length; i++) {
    const s = list[i];
    const span = total ? (s.tvlUsd / total) * Math.PI * 2 : 0;
    arcs.push({ s, a0: a + GAP / 2, a1: a + Math.max(span - GAP / 2, GAP / 2 + 0.001) });
    a += span;
  }
  const focus = hover ? list.find((s) => s.id === hover) : undefined;

  return (
    <ChartCard title="Where the TVL sits" sub="Share of deposits by strategy">
      <div className="flex items-center gap-4">
        <div className="relative shrink-0">
          <svg viewBox="0 0 132 132" className="size-[132px]" role="img" aria-label="TVL by strategy">
            {arcs.map(({ s, a0, a1 }) => (
              <path
                key={s.id}
                d={arcPath(C, C, 44, 62, a0, a1)}
                style={{ fill: seriesColor(s.id), opacity: hover && hover !== s.id ? 0.25 : 1, transition: "opacity .2s" }}
                onPointerEnter={() => setHover(s.id)}
                onPointerLeave={() => setHover(null)}
              />
            ))}
          </svg>
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <p className="text-[18px] font-semibold leading-none tabular">{usdCompact(focus?.tvlUsd ?? total)}</p>
              <p className="mt-1 text-[10.5px] text-fg/45">{focus ? focus.name : "total TVL"}</p>
            </div>
          </div>
        </div>
        <ul className="min-w-0 flex-1 space-y-1">
          {list.map((s) => (
            <li
              key={s.id}
              onPointerEnter={() => setHover(s.id)}
              onPointerLeave={() => setHover(null)}
              className="flex items-center gap-2 rounded-lg px-1.5 py-1 transition"
              style={{ opacity: hover && hover !== s.id ? 0.4 : 1 }}
            >
              <Dot color={seriesColor(s.id)} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] leading-tight">{s.name}</p>
                <p className="text-[10.5px] text-fg/40">Pool {s.pool.feeTier.toFixed(2)}%</p>
              </div>
              <div className="text-right tabular">
                <p className="text-[12.5px] leading-tight">{usdCompact(s.tvlUsd)}</p>
                <p className="text-[10.5px] text-fg/40">{pct(total ? (s.tvlUsd / total) * 100 : 0)}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </ChartCard>
  );
}

/* ───────────────────────────── Time-in-range rings ───────────────────────────── */

export function InRangeRings({ strategies }: { strategies: Strategy[] }) {
  const list = bySeries(strategies);
  const tvl = tvlTotal(list);
  const avg = tvl ? (list.reduce((a, s) => a + working(s), 0) / tvl) * 100 : 0;
  const [hover, setHover] = useState<StrategyId | null>(null);
  const focus = hover ? list.find((s) => s.id === hover) : undefined;
  const C = 66;
  const radii = [60, 51, 42, 33];

  return (
    <ChartCard title="Time in range" sub={`Share of tracked time the price sat inside each range · ${list[0]?.scorecard.window ?? ""}`}>
      <div className="flex items-center gap-4">
        <div className="relative shrink-0">
          <svg viewBox="0 0 132 132" className="size-[132px]" role="img" aria-label="Time in range by strategy">
            {list.map((s, i) => {
              const r = radii[i] ?? 20;
              const v = Math.max(0, Math.min(100, s.scorecard.timeInRange));
              const dim = hover && hover !== s.id ? 0.25 : 1;
              return (
                <g key={s.id} onPointerEnter={() => setHover(s.id)} onPointerLeave={() => setHover(null)} style={{ opacity: dim, transition: "opacity .2s" }}>
                  <circle cx={C} cy={C} r={r} fill="none" strokeWidth={6} style={{ stroke: "var(--grid)" }} />
                  <path
                    d={v >= 99.9 ? strokeArc(C, C, r, 0, Math.PI * 2 - 0.0001) : strokeArc(C, C, r, 0, (v / 100) * Math.PI * 2)}
                    fill="none"
                    strokeWidth={6}
                    strokeLinecap="round"
                    style={{ stroke: seriesColor(s.id) }}
                  />
                </g>
              );
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <p className="text-[15px] font-semibold leading-none tabular">{pct(focus?.scorecard.timeInRange ?? avg, 0)}</p>
              <p className="mx-auto mt-0.5 max-w-[46px] truncate text-[9px] text-fg/45">{focus ? focus.name : "avg"}</p>
            </div>
          </div>
        </div>
        <ul className="min-w-0 flex-1 space-y-1">
          {list.map((s) => (
            <li
              key={s.id}
              onPointerEnter={() => setHover(s.id)}
              onPointerLeave={() => setHover(null)}
              className="flex items-start gap-2 px-1.5 py-0.5"
              style={{ opacity: hover && hover !== s.id ? 0.4 : 1 }}
            >
              <Dot color={seriesColor(s.id)} className="mt-1.5" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="truncate text-[12.5px]">{s.name}</p>
                  <p className="text-[12.5px] tabular">{pct(s.scorecard.timeInRange, 0)}</p>
                </div>
                <p className="text-[10.5px] text-fg/40 tabular">
                  {usdCompact(working(s))} of {usdCompact(s.tvlUsd)} working
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </ChartCard>
  );
}

/* ───────────────────────────── Daily fee APR strip ───────────────────────────── */

export function AprStrip({ strategies }: { strategies: Strategy[] }) {
  const list = [...strategies].sort((a, b) => b.scorecard.feeApr - a.scorecard.feeApr);
  const tvl = tvlTotal(list);
  const target = tvl ? list.reduce((a, s) => a + s.tvlUsd * s.scorecard.feeApr, 0) / tvl : 0;
  const all = list.flatMap((s) => series2(s.history, s.scorecard.feeApr));
  const lo = Math.floor(Math.min(...all, target) - 0.5);
  const hi = Math.ceil(Math.max(...all, target) + 0.5);
  const W = 318;
  const L = 64; // label gutter
  const R = 46; // value gutter
  const ROW = 30;
  const H = list.length * ROW + 18;
  const x = (v: number) => L + ((v - lo) / (hi - lo || 1)) * (W - L - R);
  const ticks = niceTicks(lo, hi, 4);
  const [tip, setTip] = useState<{ x: number; y: number; s: Strategy; d: number; v: number } | null>(null);
  const above = list.reduce((a, s) => a + series2(s.history, s.scorecard.feeApr).filter((v) => v >= target).length, 0);

  return (
    <ChartCard
      title="Daily fee APR"
      sub={`Every checkpoint per strategy · dashed line = pool average ${pct(target)}`}
      right={
        <span className="flex items-center gap-2 text-[10.5px] text-fg/50">
          <span className="flex items-center gap-1"><Dot color="var(--fg)" /> above</span>
          <span className="flex items-center gap-1"><Dot color="var(--fg)" hollow /> below</span>
        </span>
      }
      footer={`${above} of ${all.length} readings beat the pool average.`}
    >
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" role="img" aria-label="Daily fee APR per strategy">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t)} x2={x(t)} y1={0} y2={H - 16} style={{ stroke: "var(--grid)" }} />
              <text x={x(t)} y={H - 4} textAnchor="middle" className="fill-fg/40 text-[9px] tabular">{t}%</text>
            </g>
          ))}
          <line x1={x(target)} x2={x(target)} y1={-4} y2={H - 16} strokeDasharray="3 3" className="stroke-fg/45" strokeWidth={1} />
          {list.map((s, row) => {
            const h = series2(s.history, s.scorecard.feeApr);
            const cy = row * ROW + ROW / 2;
            const lastV = h[h.length - 1];
            return (
              <g key={s.id}>
                <text x={0} y={cy + 3.5} className="fill-fg/75 text-[11px]">{s.name}</text>
                {h.map((v, d) => {
                  const isLast = d === h.length - 1;
                  const up = v >= target;
                  return (
                    <g key={d}>
                      <circle
                        cx={x(v)}
                        cy={cy}
                        r={isLast ? 5 : 3.6}
                        strokeWidth={isLast ? 2 : 1.5}
                        style={{
                          fill: up ? seriesColor(s.id) : "var(--surface)",
                          stroke: isLast ? "var(--surface)" : seriesColor(s.id),
                          opacity: 0.35 + (0.65 * (d + 1)) / h.length,
                        }}
                      />
                      {isLast && !up && <circle cx={x(v)} cy={cy} r={3.2} fill="none" strokeWidth={1.6} style={{ stroke: seriesColor(s.id) }} />}
                      <circle
                        cx={x(v)}
                        cy={cy}
                        r={8}
                        fill="transparent"
                        onPointerEnter={() => setTip({ x: (x(v) / W) * 100, y: (cy / H) * 100, s, d: h.length - 1 - d, v })}
                        onPointerLeave={() => setTip(null)}
                      />
                    </g>
                  );
                })}
                <text x={W} y={cy + 3.5} textAnchor="end" className="fill-fg text-[11px] font-medium tabular">{pct(lastV)}</text>
              </g>
            );
          })}
        </svg>
        {tip && (
          <Tip x={tip.x} y={tip.y}>
            <span className="flex items-center gap-1.5"><Dot color={seriesColor(tip.s.id)} /> {tip.s.name}</span>
            <span className="tabular text-fg/60">{tip.d === 0 ? "latest" : `${tip.d} back`} · </span>
            <span className="font-medium tabular">{pct(tip.v)}</span>
          </Tip>
        )}
      </div>
    </ChartCard>
  );
}

function niceTicks(lo: number, hi: number, n: number) {
  const step = Math.max(1, Math.ceil((hi - lo) / n));
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
  return out;
}

/* ───────────────────────────── Comparison radar ───────────────────────────── */

const AXES = [
  { key: "apr", label: "Fee APR", get: (s: Strategy) => s.scorecard.feeApr },
  { key: "tir", label: "In range", get: (s: Strategy) => s.scorecard.timeInRange },
  { key: "calm", label: "Calm", get: (s: Strategy) => -s.scorecard.volTicks },
  { key: "tvl", label: "Depth", get: (s: Strategy) => s.tvlUsd },
  { key: "steady", label: "Steady", get: (s: Strategy) => -stdev(series2(s.history, s.scorecard.feeApr)) },
  { key: "nav", label: "Share NAV", get: (s: Strategy) => s.sharePrice },
] as const;

function stdev(a: number[]) {
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length);
}

export function StrategyRadar({ strategies }: { strategies: Strategy[] }) {
  const list = bySeries(strategies);
  const ranked = [...strategies].sort((a, b) => b.scorecard.feeApr - a.scorecard.feeApr);
  const [picked, setPicked] = useState<StrategyId[]>(() => ranked.slice(0, 2).map((s) => s.id));
  const [hover, setHover] = useState<StrategyId | null>(null);
  const toggle = (id: StrategyId) =>
    setPicked((p) => (p.includes(id) ? (p.length > 1 ? p.filter((x) => x !== id) : p) : [...p.slice(-1), id]));

  // Normalise each axis across all strategies to 0.2..1 so the weakest never collapses to the centre.
  const norm = useMemo(() => {
    const out: Record<string, number[]> = {};
    for (const s of list) out[s.id] = [];
    AXES.forEach((ax) => {
      const vals = list.map(ax.get);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      list.forEach((s, i) => out[s.id].push(0.2 + 0.8 * (hi > lo ? (vals[i] - lo) / (hi - lo) : 1)));
    });
    return out;
  }, [list]);

  const W = 300;
  const H = 210;
  const cx = W / 2;
  const cy = H / 2 + 2;
  const R = 74;
  const ang = (i: number) => (i / AXES.length) * Math.PI * 2;
  const poly = (vals: number[], r = R) => vals.map((v, i) => polar(cx, cy, v * r, ang(i)).join(",")).join(" ");
  const shown = list.filter((s) => picked.includes(s.id));

  return (
    <ChartCard title="Head to head" sub="Each axis scaled across all four strategies · outer = best">
      <div className="mb-2 flex flex-wrap gap-1.5">
        {list.map((s) => {
          const on = picked.includes(s.id);
          return (
            <button
              key={s.id}
              onClick={() => toggle(s.id)}
              aria-pressed={on}
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition ${on ? "bg-fg/12 text-fg" : "text-fg/45 hover:text-fg/75"}`}
            >
              <Dot color={seriesColor(s.id)} hollow={!on} /> {s.name}
            </button>
          );
        })}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" role="img" aria-label="Strategy comparison radar">
        {[0.25, 0.5, 0.75, 1].map((k) => (
          <polygon key={k} points={poly(AXES.map(() => k))} fill="none" style={{ stroke: "var(--grid)" }} />
        ))}
        {AXES.map((ax, i) => {
          const [ex, ey] = polar(cx, cy, R, ang(i));
          const [lx, ly] = polar(cx, cy, R + 16, ang(i));
          const anchor = Math.abs(lx - cx) < 4 ? "middle" : lx > cx ? "start" : "end";
          return (
            <g key={ax.key}>
              <line x1={cx} y1={cy} x2={ex} y2={ey} style={{ stroke: "var(--grid)" }} />
              <text x={lx} y={ly + 3} textAnchor={anchor} className="fill-fg/55 text-[10px]">{ax.label}</text>
            </g>
          );
        })}
        {shown.map((s) => {
          const dim = hover && hover !== s.id;
          return (
            <g key={s.id} onPointerEnter={() => setHover(s.id)} onPointerLeave={() => setHover(null)} style={{ opacity: dim ? 0.3 : 1, transition: "opacity .2s" }}>
              <polygon points={poly(norm[s.id])} strokeWidth={2} strokeLinejoin="round" style={{ fill: seriesColor(s.id), fillOpacity: 0.16, stroke: seriesColor(s.id) }} />
              {norm[s.id].map((v, i) => {
                const [px, py] = polar(cx, cy, v * R, ang(i));
                return <circle key={i} cx={px} cy={py} r={3.5} strokeWidth={2} style={{ fill: seriesColor(s.id), stroke: "var(--surface)" }} />;
              })}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 grid gap-1">
        {AXES.map((ax) => (
          <div key={ax.key} className="flex items-center justify-between text-[11px]">
            <span className="text-fg/45">{ax.label}</span>
            <span className="flex gap-3 tabular">
              {shown.map((s) => (
                <span key={s.id} className="flex items-center gap-1 text-fg/80">
                  <Dot color={seriesColor(s.id)} className="size-1.5" /> {fmtAxis(ax.key, s)}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
    </ChartCard>
  );
}

function fmtAxis(key: (typeof AXES)[number]["key"], s: Strategy) {
  switch (key) {
    case "apr":
      return pct(s.scorecard.feeApr);
    case "tir":
      return pct(s.scorecard.timeInRange, 0);
    case "calm":
      return `${s.scorecard.volTicks} t`;
    case "tvl":
      return usdCompact(s.tvlUsd);
    case "steady":
      return `±${stdev(series2(s.history, s.scorecard.feeApr)).toFixed(1)}`;
    case "nav":
      return s.sharePrice.toFixed(3);
  }
}

/* ───────────────────────────── Liquidity sankey ───────────────────────────── */

export function LiquiditySankey({ strategies }: { strategies: Strategy[] }) {
  const list = bySeries(strategies);
  const tvl = tvlTotal(list);
  const inTotal = list.reduce((a, s) => a + working(s), 0);
  const W = 318;
  const H = 196;
  const PAD = 8;
  const NW = 6;
  const xl = 70;
  const xr = W - 84;
  const usable = H - PAD * (list.length - 1);
  const k = tvl ? usable / tvl : 0;
  const [hover, setHover] = useState<string | null>(null);

  // Left nodes stacked; right nodes: In range (top), Out of range (bottom).
  const left: { s: Strategy; y0: number; h: number }[] = [];
  for (let i = 0, y = 0; i < list.length; i++) {
    const h = list[i].tvlUsd * k;
    left.push({ s: list[i], y0: y, h });
    y += h + PAD;
  }
  const rightGap = 18;
  const inH = inTotal * k;
  const outH = (tvl - inTotal) * k;
  const rIn = { y0: (H - inH - outH - rightGap) / 2, h: inH };
  const rOut = { y0: rIn.y0 + inH + rightGap, h: outH };

  type Link = { id: string; s: Strategy; kind: "in" | "out"; sy: number; ty: number; w: number; usd: number };
  const links: Link[] = [];
  for (let i = 0, inCursor = rIn.y0, outCursor = rOut.y0; i < left.length; i++) {
    const { s, y0, h } = left[i];
    const wIn = working(s) * k;
    const wOut = h - wIn;
    if (wIn > 0.2) links.push({ id: `${s.id}-in`, s, kind: "in", sy: y0, ty: inCursor, w: wIn, usd: working(s) });
    if (wOut > 0.2) links.push({ id: `${s.id}-out`, s, kind: "out", sy: y0 + wIn, ty: outCursor, w: wOut, usd: s.tvlUsd - working(s) });
    inCursor += wIn;
    outCursor += wOut;
  }
  const band = (sy: number, ty: number, w: number) => {
    const x0 = xl + NW;
    const x1 = xr;
    const mx = (x0 + x1) / 2;
    return `M${x0} ${sy} C${mx} ${sy} ${mx} ${ty} ${x1} ${ty} L${x1} ${ty + w} C${mx} ${ty + w} ${mx} ${sy + w} ${x0} ${sy + w} Z`;
  };
  const active = (l: { id: string; s: Strategy; kind: string }) => !hover || hover === l.id || hover === l.s.id || hover === l.kind;
  const tipLink = hover ? links.find((l) => l.id === hover) : undefined;

  return (
    <ChartCard title="Liquidity at work" sub="Where each strategy's TVL sat over the window">
      <p className="-mt-1 mb-2 text-[22px] font-semibold leading-none tabular">
        {pct(tvl ? (inTotal / tvl) * 100 : 0)}
        <span className="ml-1.5 text-[11.5px] font-normal text-fg/45">of {usdCompact(tvl)} earning fees</span>
      </p>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" role="img" aria-label="TVL flowing to in-range and out-of-range time">
          {links.map((l) => (
            <path
              key={l.id}
              d={band(l.sy, l.ty, l.w)}
              onPointerEnter={() => setHover(l.id)}
              onPointerLeave={() => setHover(null)}
              style={{
                fill: seriesColor(l.s.id),
                opacity: active(l) ? (l.kind === "in" ? 0.42 : 0.18) : 0.06,
                transition: "opacity .2s",
              }}
            />
          ))}
          {left.map(({ s, y0, h }) => (
            <g key={s.id} onPointerEnter={() => setHover(s.id)} onPointerLeave={() => setHover(null)}>
              <rect x={xl} y={y0} width={NW} height={Math.max(h, 1)} rx={2} style={{ fill: seriesColor(s.id) }} />
              <text x={xl - 6} y={y0 + h / 2 - 1} textAnchor="end" className="fill-fg/85 text-[10.5px]">{s.name}</text>
              <text x={xl - 6} y={y0 + h / 2 + 10} textAnchor="end" className="fill-fg/40 text-[9px] tabular">{usdCompact(s.tvlUsd)}</text>
            </g>
          ))}
          {[
            { key: "in", label: "In range", sub: usdCompact(inTotal), n: rIn, cls: "fill-fg/75" },
            { key: "out", label: "Out of range", sub: usdCompact(tvl - inTotal), n: rOut, cls: "fill-fg/25" },
          ].map((r) => (
            <g key={r.key} onPointerEnter={() => setHover(r.key)} onPointerLeave={() => setHover(null)}>
              <rect x={xr} y={r.n.y0} width={NW} height={Math.max(r.n.h, 1)} rx={2} className={r.cls} />
              <text x={xr + NW + 6} y={r.n.y0 + r.n.h / 2 - 1} className="fill-fg/85 text-[10.5px]">{r.label}</text>
              <text x={xr + NW + 6} y={r.n.y0 + r.n.h / 2 + 10} className="fill-fg/40 text-[9px] tabular">{r.sub}</text>
            </g>
          ))}
        </svg>
        {tipLink && (
          <Tip x={50} y={((tipLink.sy + tipLink.ty) / 2 / H) * 100}>
            <span className="flex items-center gap-1.5">
              <Dot color={seriesColor(tipLink.s.id)} /> {tipLink.s.name} → {tipLink.kind === "in" ? "in range" : "out of range"}
            </span>
            <span className="font-medium tabular">{usdCompact(tipLink.usd)}</span>
          </Tip>
        )}
      </div>
    </ChartCard>
  );
}

/* ───────────────────────────── Fee sunburst ───────────────────────────── */

export function FeeSunburst({ strategies }: { strategies: Strategy[] }) {
  const list = bySeries(strategies);
  const fees = (s: Strategy) => (s.tvlUsd * s.scorecard.feeApr) / 100; // annualised USD
  const total = list.reduce((a, s) => a + fees(s), 0);
  const pools = (["A", "B"] as const)
    .map((id) => ({ id, members: list.filter((s) => s.pool.id === id) }))
    .filter((p) => p.members.length)
    .map((p) => ({ ...p, fee: p.members.reduce((a, s) => a + fees(s), 0), tier: p.members[0].pool.feeTier }));
  const [hover, setHover] = useState<string | null>(null);
  const C = 80;

  const inner: { id: string; label: string; a0: number; a1: number; fee: number }[] = [];
  const outer: { s: Strategy; a0: number; a1: number; pool: string }[] = [];
  for (let pi = 0, a = 0; pi < pools.length; pi++) {
    const p = pools[pi];
    const span = total ? (p.fee / total) * Math.PI * 2 : 0;
    inner.push({ id: p.id, label: `Pool ${p.tier.toFixed(2)}%`, a0: a + GAP / 2, a1: a + span - GAP / 2, fee: p.fee });
    for (let si = 0, b = a; si < p.members.length; si++) {
      const s = p.members[si];
      const sp = total ? (fees(s) / total) * Math.PI * 2 : 0;
      outer.push({ s, a0: b + GAP / 2, a1: b + sp - GAP / 2, pool: p.id });
      b += sp;
    }
    a += span;
  }
  const focusS = list.find((s) => s.id === hover);
  const focusP = pools.find((p) => p.id === hover);
  const on = (id: string, pool?: string) => !hover || hover === id || hover === pool || (focusP && pool === focusP.id) || (focusS && focusS.pool.id === id);

  return (
    <ChartCard title="Where fees come from" sub="Annualised fees: pool (inner) → strategy (outer)">
      <div className="flex items-center gap-4">
        <div className="relative shrink-0">
          <svg viewBox="0 0 160 160" className="size-[150px]" role="img" aria-label="Fees by pool and strategy">
            {inner.map((p, i) => (
              <path
                key={p.id}
                d={arcPath(C, C, 34, 52, p.a0, p.a1)}
                onPointerEnter={() => setHover(p.id)}
                onPointerLeave={() => setHover(null)}
                className={i === 0 ? "fill-fg/45" : "fill-fg/22"}
                style={{ opacity: on(p.id) ? 1 : 0.25, transition: "opacity .2s" }}
              />
            ))}
            {outer.map((o) => (
              <path
                key={o.s.id}
                d={arcPath(C, C, 55, 76, o.a0, o.a1)}
                onPointerEnter={() => setHover(o.s.id)}
                onPointerLeave={() => setHover(null)}
                style={{ fill: seriesColor(o.s.id), opacity: on(o.s.id, o.pool) ? 1 : 0.2, transition: "opacity .2s" }}
              />
            ))}
          </svg>
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <p className="text-[15px] font-semibold leading-none tabular">{usdCompact(focusS ? fees(focusS) : focusP ? focusP.fee : total)}</p>
              <p className="mt-0.5 text-[9.5px] text-fg/45">{focusS?.name ?? (focusP ? `Pool ${focusP.tier.toFixed(2)}%` : "per year")}</p>
            </div>
          </div>
        </div>
        <div className="min-w-0 flex-1 space-y-2.5">
          {pools.map((p, i) => (
            <div key={p.id}>
              <button
                className="flex w-full items-center justify-between text-[11.5px]"
                onPointerEnter={() => setHover(p.id)}
                onPointerLeave={() => setHover(null)}
              >
                <span className="flex items-center gap-1.5 text-fg/70">
                  <span className={`size-2 rounded-[3px] ${i === 0 ? "bg-fg/45" : "bg-fg/22"}`} /> Pool {p.tier.toFixed(2)}%
                </span>
                <span className="tabular text-fg/55">{pct(total ? (p.fee / total) * 100 : 0, 0)}</span>
              </button>
              {p.members.map((s) => (
                <div
                  key={s.id}
                  onPointerEnter={() => setHover(s.id)}
                  onPointerLeave={() => setHover(null)}
                  className="ml-3.5 mt-1 flex items-center justify-between text-[12px]"
                  style={{ opacity: on(s.id, p.id) ? 1 : 0.4 }}
                >
                  <span className="flex items-center gap-1.5"><Dot color={seriesColor(s.id)} /> {s.name}</span>
                  <span className="tabular">{usdCompact(fees(s))}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </ChartCard>
  );
}
