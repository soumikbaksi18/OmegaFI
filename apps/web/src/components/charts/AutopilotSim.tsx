"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp, Pause, Play, RotateCcw } from "lucide-react";
import { cn, pct, usd, usdCompact } from "@/lib/format";
import { cooldownLabel, GAS_USD, simulate, tickLabel, TICK_HOURS, type SimResult } from "@/lib/simulate";
import type { AutoFollowConfig, Strategy, StrategyId } from "@/lib/types";
import { ChartCard, Delta, Dot, MiniLine, Segmented, Tip, polar, seriesColor, signed, signedUsd, strokeArc, toneOf } from "./kit";

const WINDOWS = [
  { value: "7", label: "7 days" },
  { value: "14", label: "14 days" },
  { value: "30", label: "30 days" },
] as const;
type Win = (typeof WINDOWS)[number]["value"];

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const HATCH = "repeating-linear-gradient(135deg, currentColor 0 1.5px, transparent 1.5px 5px)";

export function AutopilotSim({
  strategies,
  cfg,
  onPick,
  startValue,
  start,
}: {
  strategies: Strategy[];
  cfg: AutoFollowConfig;
  onPick: (patch: Partial<AutoFollowConfig>) => void;
  startValue: number;
  start: StrategyId;
}) {
  const [win, setWin] = useState<Win>("30");
  const days = Number(win);
  const sim = useMemo(() => simulate(strategies, cfg, { days, startValue, start }), [strategies, cfg, days, startValue, start]);
  const N = sim.ticks.length;
  const [head, setHead] = useState<number | null>(null); // null = end of window
  const [playing, setPlaying] = useState(false);
  const idx = Math.min(head ?? N - 1, N - 1);
  // Replay runs while the playhead is mid-window; reaching the end (head = null) stops it.
  const running = playing && head !== null;

  useEffect(() => {
    if (!running) return;
    const step = Math.max(1, Math.ceil(N / 140));
    const id = setInterval(() => setHead((h) => (h === null || h + step >= N - 1 ? null : h + step)), 40);
    return () => clearInterval(id);
  }, [running, N]);

  const play = () => {
    if (running) return setPlaying(false);
    if (head === null) setHead(0);
    setPlaying(true);
  };
  const byId = Object.fromEntries(strategies.map((s) => [s.id, s])) as Record<StrategyId, Strategy>;
  const startName = byId[start]?.name ?? start;

  return (
    <div className="space-y-3">
      <div className="flex items-end justify-between gap-3 px-1 pt-2">
        <div>
          <h2 className="text-[15px] font-medium text-fg/90">Simulation</h2>
          <p className="text-[11.5px] text-fg/45">
            {usdCompact(startValue)} starting in {startName} · your rules above, replayed
          </p>
        </div>
        <button
          onClick={play}
          className="glass flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px] font-medium text-fg/85 transition hover:text-fg"
        >
          {running ? <Pause size={13} /> : head === null ? <RotateCcw size={13} /> : <Play size={13} />}
          {running ? "Pause" : head === null ? "Replay" : "Resume"}
        </button>
      </div>

      <div className="glass rounded-2xl px-3 pb-2 pt-2.5">
        <Segmented label="Simulation window" options={WINDOWS} value={win} onChange={(v) => { setWin(v); setHead(null); setPlaying(false); }} />
        <div className="relative mt-2 h-6">
          <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-fg/10" />
          <div className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-[linear-gradient(90deg,var(--color-brand-600),var(--color-brand-300))]" style={{ width: `${(idx / Math.max(1, N - 1)) * 100}%` }} />
          {sim.moves.map((m) => (
            <span key={m.i} className="absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-fg" style={{ left: `${(m.i / Math.max(1, N - 1)) * 100}%`, opacity: m.i <= idx ? 1 : 0.3 }} />
          ))}
          <input
            type="range"
            aria-label="Simulation playhead"
            min={0}
            max={N - 1}
            value={idx}
            onChange={(e) => { setPlaying(false); const v = Number(e.target.value); setHead(v >= N - 1 ? null : v); }}
            className="absolute inset-0 w-full cursor-pointer"
          />
        </div>
        <div className="flex justify-between text-[10px] text-fg/40 tabular">
          <span>{days}d ago</span>
          <span className="text-fg/70">{tickLabel(idx, N)} · {plural(sim.moves.filter((m) => m.i <= idx).length, "move")}</span>
          <span>now</span>
        </div>
      </div>

      {!cfg.enabled && (
        <p className="rounded-xl bg-warn/10 px-3 py-2 text-[11.5px] text-warn">
          Preview: auto-follow is off. This is what it would have done with these rules.
        </p>
      )}

      <EdgeCard sim={sim} idx={idx} startName={startName} />
      <WhatChanged sim={sim} idx={idx} startName={startName} />
      <RuleFunnel sim={sim} idx={idx} />
      <EdgeSplit sim={sim} idx={idx} />
      <InRangeGauge sim={sim} idx={idx} startName={startName} />
      <Leaderboard sim={sim} idx={idx} byId={byId} allowed={cfg.allowed} />
      <SlippageHistogram sim={sim} idx={idx} max={cfg.maxSlippageBps} />
      <RuleSweep strategies={strategies} cfg={cfg} days={days} startValue={startValue} start={start} onPick={onPick} />
      <MovesSheet sim={sim} idx={idx} byId={byId} />
      <p className="px-1 text-center text-[10.5px] leading-relaxed text-fg/35">
        Backtest on a replayed price path shaped by each strategy&apos;s measured APR and range. Checks every {TICK_HOURS}h;
        “better” = trailing 24h APR. Not a promise of future returns.
      </p>
    </div>
  );
}

/* ───────────────────────── derived numbers at the playhead ───────────────────────── */

function at(sim: SimResult, idx: number) {
  const t = sim.ticks[idx];
  const moves = sim.moves.filter((m) => m.i <= idx);
  const cost = moves.reduce((a, m) => a + m.costUsd, 0);
  const slip = moves.reduce((a, m) => a + (m.costUsd - GAS_USD), 0);
  const gas = moves.length * GAS_USD;
  const hours = (idx + 1) * TICK_HOURS;
  const feesA = t.auto - sim.startValue + cost;
  const feesM = t.manual - sim.startValue;
  const annual = (fees: number) => (fees / sim.startValue) * (8760 / hours) * 100;
  const slice = sim.ticks.slice(0, idx + 1);
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  return {
    t,
    moves,
    cost,
    slip,
    gas,
    feesA,
    feesM,
    aprA: annual(feesA),
    aprM: annual(feesM),
    tirA: mean(slice.map((x) => x.tir)),
    tirM: mean(slice.map((x) => x.tirStart)),
    edge: t.auto - t.manual,
    slice,
  };
}

/* ───────────────────────── Metric card: edge over time ───────────────────────── */

function EdgeCard({ sim, idx, startName }: { sim: SimResult; idx: number; startName: string }) {
  const d = at(sim, idx);
  const series = d.slice.map((t) => t.auto - t.manual);
  const [hover, setHover] = useState<number | null>(null);
  const W = 318;
  const H = 96;
  const all = sim.ticks.map((t) => t.auto - t.manual);
  const lo = Math.min(0, ...all);
  const hi = Math.max(0, ...all);
  const x = (i: number) => (i / Math.max(1, sim.ticks.length - 1)) * W;
  const y = (v: number) => H - 6 - ((v - lo) / (hi - lo || 1)) * (H - 14);
  const line = series.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const hv = hover !== null && hover <= idx ? series[hover] : null;
  const annual = (d.edge / sim.startValue) * (8760 / ((idx + 1) * TICK_HOURS)) * 100;

  return (
    <ChartCard
      title="Autopilot vs staying put"
      sub={`Extra value over holding ${startName}, after slippage and gas`}
      right={<Delta value={annual} label={signed(annual, 2, "%/yr")} flat={0.01} />}
    >
      <p className={cn("text-[28px] font-semibold leading-none tracking-tight tabular", d.edge < 0 && "text-loss")}>{signedUsd(hv ?? d.edge, 2)}</p>
      <p className="mt-1 text-[11px] text-fg/45 tabular">
        {hover !== null && hv !== null ? tickLabel(hover, sim.ticks.length) : `${usd(d.t.auto)} vs ${usd(d.t.manual)}`}
      </p>
      <div
        className="relative mt-3"
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.round(((e.clientX - r.left) / r.width) * (sim.ticks.length - 1)));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} className="h-24 w-full overflow-visible" role="img" aria-label="Edge over time">
          <line x1={0} x2={W} y1={y(0)} y2={y(0)} strokeDasharray="2 3" className="stroke-fg/25" />
          <path d={`${line} L${x(series.length - 1)} ${y(0)} L0 ${y(0)} Z`} style={{ fill: d.edge < 0 ? "var(--loss)" : "var(--accent)" }} opacity={0.08} />
          <path d={line} fill="none" strokeWidth={2} strokeLinejoin="round" style={{ stroke: d.edge < 0 ? "var(--loss)" : "var(--accent)" }} />
          {sim.moves.map((m) => (
            <line key={m.i} x1={x(m.i)} x2={x(m.i)} y1={H - 4} y2={H} strokeWidth={1.5} className={m.i <= idx ? "stroke-fg/60" : "stroke-fg/15"} />
          ))}
          {hv !== null && hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="stroke-fg/30" />
              <circle cx={x(hover)} cy={y(hv)} r={4} strokeWidth={2} style={{ fill: hv < 0 ? "var(--loss)" : "var(--accent)", stroke: "var(--surface)" }} />
            </g>
          )}
        </svg>
      </div>
      <p className="mt-1 text-[10.5px] text-fg/40">Ticks along the bottom mark each move.</p>
    </ChartCard>
  );
}

/* ───────────────────────── Since-you-left style metric rows ───────────────────────── */

function WhatChanged({ sim, idx, startName }: { sim: SimResult; idx: number; startName: string }) {
  const d = at(sim, idx);
  const cum = (f: (m: SimResult["moves"][number]) => number) => {
    let acc = 0;
    return d.slice.map((t) => {
      for (const m of d.moves) if (m.i === t.i) acc += f(m);
      return acc;
    });
  };
  const rows = [
    {
      label: "Portfolio value",
      spark: d.slice.map((t) => t.auto),
      value: usdCompact(d.t.auto),
      delta: ((d.t.auto - d.t.manual) / d.t.manual) * 100,
      dl: (v: number) => signed(v, 2, "%"),
      flat: 0.005,
    },
    {
      label: "Fee APR earned",
      spark: d.slice.map((t) => t.signal[t.held]),
      value: pct(d.aprA),
      delta: d.aprA - d.aprM,
      dl: (v: number) => signed(v, 1, " pp"),
      flat: 0.05,
    },
    {
      label: "Time in range",
      spark: running(d.slice.map((t) => t.tir)),
      value: pct(d.tirA, 0),
      delta: d.tirA - d.tirM,
      dl: (v: number) => signed(v, 1, " pp"),
      flat: 0.5,
    },
    {
      label: "Moves made",
      spark: cum(() => 1),
      value: String(d.moves.length),
      delta: 0,
      dl: () => "vs 0",
      flat: 1,
    },
    {
      label: "Slippage paid",
      spark: cum((m) => m.costUsd - GAS_USD),
      value: usd(d.slip),
      delta: -d.slip,
      dl: (v: number) => signedUsd(v, 2),
      flat: 0.005,
    },
    {
      label: "Gas paid",
      spark: cum(() => GAS_USD),
      value: usd(d.gas),
      delta: -d.gas,
      dl: (v: number) => signedUsd(v, 2),
      flat: 0.005,
    },
  ];
  const tones = rows.map((r) => toneOf(r.delta, { flat: r.flat }));
  const count = (t: string) => tones.filter((x) => x === t).length;
  const lineColor = (tone: string) => (tone === "good" ? "var(--gain)" : tone === "bad" ? "var(--loss)" : "color-mix(in srgb, var(--fg) 45%, transparent)");

  return (
    <ChartCard
      title="What changed"
      sub={`Autopilot vs staying in ${startName} · ${tickLabel(idx, sim.ticks.length) === "now" ? "whole window" : `until ${tickLabel(idx, sim.ticks.length)}`}`}
      right={
        <span className="flex shrink-0 items-center gap-2 text-[10.5px] text-fg/55 tabular">
          <span className="flex items-center gap-1"><Dot color="var(--gain)" className="size-1.5" />{count("good")} better</span>
          <span className="flex items-center gap-1"><Dot color="var(--loss)" className="size-1.5" />{count("bad")} worse</span>
          <span className="flex items-center gap-1"><Dot color="color-mix(in srgb, var(--fg) 45%, transparent)" className="size-1.5" />{count("flat")} flat</span>
        </span>
      }
    >
      <div className="divide-y divide-fg/[0.06]">
        {rows.map((r, i) => (
          <div key={r.label} className="grid grid-cols-[1fr_64px_auto_74px] items-center gap-2.5 py-2">
            <span className="truncate text-[12.5px] text-fg/70">{r.label}</span>
            <MiniLine data={r.spark} color={lineColor(tones[i])} className="h-6 w-16" area={false} />
            <span className="text-right text-[12.5px] font-medium tabular">{r.value}</span>
            <span className="flex justify-end">
              <Delta value={r.delta} label={r.dl(r.delta)} flat={r.flat} />
            </span>
          </div>
        ))}
      </div>
    </ChartCard>
  );
}

function running(a: number[]) {
  let acc = 0;
  return a.map((v, i) => (acc += v) / (i + 1));
}

/* ───────────────────────── Rules funnel ───────────────────────── */

function RuleFunnel({ sim, idx }: { sim: SimResult; idx: number }) {
  const slice = sim.ticks.slice(0, idx + 1);
  const counts = sim.stages.map((_, k) => slice.filter((t) => t.stage >= k + 1).length);
  const top = counts[0] || 1;
  let worst = 1;
  for (let k = 1; k < counts.length; k++) {
    const drop = counts[k - 1] ? (counts[k - 1] - counts[k]) / counts[k - 1] : 0;
    const prev = counts[worst - 1] ? (counts[worst - 1] - counts[worst]) / counts[worst - 1] : 0;
    if (drop > prev) worst = k;
  }
  const worstLost = counts[worst - 1] ? ((counts[worst - 1] - counts[worst]) / counts[worst - 1]) * 100 : 0;

  return (
    <ChartCard
      title="Which rule stopped the moves"
      sub="Every checkpoint, filtered by your rules in order"
      right={<span className="text-right"><span className="block text-[20px] font-semibold leading-none tabular">{counts[counts.length - 1]}</span><span className="text-[10px] text-fg/45">moves</span></span>}
      footer={
        counts[0] > 0 && (
          <span className="flex items-center gap-1.5">
            <Dot color="var(--loss)" className="size-1.5" /> Biggest drop: <span className="text-fg/75">{sim.stages[worst]}</span> ({worstLost.toFixed(0)}% lost)
          </span>
        )
      }
    >
      <ol className="space-y-2">
        {sim.stages.map((label, k) => {
          const w = (counts[k] / top) * 100;
          const prevW = k ? (counts[k - 1] / top) * 100 : w;
          const lost = k ? counts[k - 1] - counts[k] : 0;
          const last = k === sim.stages.length - 1;
          return (
            <li key={k}>
              <div className="flex items-baseline justify-between text-[11px]">
                <span className="text-fg/70"><span className="mr-1.5 text-fg/35 tabular">{k + 1}</span>{label}</span>
                <span className="font-medium tabular">{counts[k]}</span>
              </div>
              <div className="relative mt-1 h-2.5 rounded-[4px] bg-fg/[0.05]">
                {k > 0 && prevW > w && (
                  <div className="absolute inset-y-0 rounded-r-[4px] text-loss/45" style={{ left: `${w}%`, width: `${prevW - w}%`, backgroundImage: HATCH }} />
                )}
                <div
                  className={cn("absolute inset-y-0 left-0 rounded-[4px] transition-[width] duration-300", last ? "btn-brand" : "bg-fg/80 light:bg-fg/70")}
                  style={{ width: `${Math.max(w, counts[k] ? 1.5 : 0)}%` }}
                />
              </div>
              {lost > 0 && <p className="mt-0.5 text-right text-[10px] text-loss tabular">↘ {lost}</p>}
            </li>
          );
        })}
      </ol>
    </ChartCard>
  );
}

/* ───────────────────────── Split card: where the edge comes from ───────────────────────── */

function EdgeSplit({ sim, idx }: { sim: SimResult; idx: number }) {
  const d = at(sim, idx);
  const extra = d.feesA - d.feesM;
  const net = extra - d.cost;
  const gross = Math.max(extra, d.cost, 0.0001);
  const parts = [
    { key: "net", label: net >= 0 ? "Kept" : "Net loss", value: net, w: Math.max(0, net) / gross, cls: "btn-brand" },
    { key: "slip", label: "Slippage", value: -d.slip, w: d.slip / gross, cls: "text-[var(--div-neg)]", hatch: true },
    { key: "gas", label: "Gas", value: -d.gas, w: d.gas / gross, cls: "bg-fg/35" },
  ];

  return (
    <ChartCard title="Where the edge comes from" sub="Extra fees earned by moving, minus what moving cost">
      <div className="flex items-baseline justify-between">
        <div>
          <p className="text-[11px] text-fg/50">Extra fees</p>
          <p className="text-[20px] font-semibold leading-tight tabular">{signedUsd(extra, 2)}</p>
        </div>
        <div className="text-right">
          <p className="text-[11px] text-fg/50">Net edge</p>
          <p className={cn("text-[20px] font-semibold leading-tight tabular", net < 0 ? "text-loss" : "text-gain")}>{signedUsd(net, 2)}</p>
        </div>
      </div>
      <div className="mt-3 flex h-3 gap-[2px] overflow-hidden rounded-[4px] bg-fg/[0.05]">
        {parts.map((p) =>
          p.w > 0 ? (
            <div
              key={p.key}
              className={cn("h-full first:rounded-l-[4px] last:rounded-r-[4px]", p.cls)}
              style={{ width: `${Math.min(100, p.w * 100)}%`, backgroundImage: p.hatch ? HATCH : undefined }}
            />
          ) : null,
        )}
      </div>
      <ul className="mt-3 space-y-1.5">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center justify-between text-[12px]">
            <span className="flex items-center gap-2 text-fg/70">
              <span className={cn("h-2.5 w-3.5 rounded-[3px]", p.cls)} style={{ backgroundImage: p.hatch ? HATCH : undefined }} />
              {p.label}
            </span>
            <span className="flex items-center gap-2 tabular">
              <span>{signedUsd(p.value, 2)}</span>
              <span className="w-10 text-right text-[10.5px] text-fg/40">{pct(Math.abs(p.value) / gross * 100, 0)}</span>
            </span>
          </li>
        ))}
      </ul>
    </ChartCard>
  );
}

/* ───────────────────────── Gauge: time in range while following ───────────────────────── */

function InRangeGauge({ sim, idx, startName }: { sim: SimResult; idx: number; startName: string }) {
  const d = at(sim, idx);
  const v = Math.max(0, Math.min(100, d.tirA));
  const W = 240;
  const cx = W / 2;
  const cy = 98;
  const R = 82;
  const A0 = -Math.PI * (2 / 3);
  const A1 = Math.PI * (2 / 3);
  const a = (p: number) => A0 + ((A1 - A0) * p) / 100;
  const status = v >= 85 ? { label: "Healthy", c: "var(--gain)" } : v >= 70 ? { label: "Watch", c: "var(--warn)" } : { label: "Poor", c: "var(--loss)" };
  const [nx, ny] = polar(cx, cy, R - 30, a(v));
  const zones = [
    { from: 0, to: 70, c: "var(--loss)" },
    { from: 70, to: 85, c: "var(--warn)" },
    { from: 85, to: 100, c: "var(--gain)" },
  ];

  return (
    <ChartCard title="Time in range while following" sub="Share of time your liquidity was earning fees">
      <svg viewBox={`0 0 ${W} 168`} className="mx-auto w-[240px] overflow-visible" role="img" aria-label={`Time in range ${v.toFixed(0)}%`}>
        {zones.map((z) => (
          <path key={z.from} d={strokeArc(cx, cy, R + 10, a(z.from) + 0.015, a(z.to) - 0.015)} fill="none" strokeWidth={2.5} strokeLinecap="round" style={{ stroke: z.c }} opacity={0.7} />
        ))}
        <path d={strokeArc(cx, cy, R, A0, A1)} fill="none" strokeWidth={9} strokeLinecap="round" style={{ stroke: "var(--grid)" }} />
        <path d={strokeArc(cx, cy, R, A0, a(Math.max(v, 0.5)))} fill="none" strokeWidth={9} strokeLinecap="round" style={{ stroke: status.c }} />
        {[0, 25, 50, 75, 100].map((t) => {
          const [tx, ty] = polar(cx, cy, R - 21, a(t));
          const [t0x, t0y] = polar(cx, cy, R - 8, a(t));
          const [t1x, t1y] = polar(cx, cy, R - 12, a(t));
          return (
            <g key={t}>
              <line x1={t0x} y1={t0y} x2={t1x} y2={t1y} className="stroke-fg/35" strokeWidth={1.2} />
              <text x={tx} y={ty + 3} textAnchor="middle" className="fill-fg/40 text-[9px] tabular">{t}</text>
            </g>
          );
        })}
        <line x1={cx} y1={cy} x2={nx} y2={ny} strokeWidth={2.5} strokeLinecap="round" className="stroke-fg" />
        <circle cx={cx} cy={cy} r={5} strokeWidth={2.5} className="fill-[var(--surface)] stroke-fg" />
        <text x={cx} y={cy + 50} textAnchor="middle" className="fill-fg text-[30px] font-semibold tabular">
          {v.toFixed(0)}
          <tspan className="fill-fg/45 text-[14px]">%</tspan>
        </text>
      </svg>
      <div className="mt-1 flex items-center justify-center gap-2 text-[11.5px]">
        <span className="flex items-center gap-1.5"><Dot color={status.c} /> {status.label}</span>
        <Delta value={d.tirA - d.tirM} label={`${signed(d.tirA - d.tirM, 1, " pp")} vs ${startName}`} flat={0.5} />
      </div>
    </ChartCard>
  );
}

/* ───────────────────────── Leaderboard ───────────────────────── */

function Leaderboard({ sim, idx, byId, allowed }: { sim: SimResult; idx: number; byId: Record<StrategyId, Strategy>; allowed: StrategyId[] }) {
  const t = sim.ticks[idx];
  const t0 = sim.ticks[0];
  const ids = Object.keys(t.signal) as StrategyId[];
  const rankAt = (tick: typeof t) => [...ids].sort((a, b) => tick.signal[b] - tick.signal[a]);
  const now = rankAt(t);
  const then = rankAt(t0);
  const slice = sim.ticks.slice(0, idx + 1);

  return (
    <ChartCard title="Signal leaderboard" sub={`Trailing 24h APR · ranks vs ${tickLabel(0, sim.ticks.length)}`}>
      <ol className="space-y-1">
        {now.map((id, r) => {
          const change = then.indexOf(id) - r;
          const held = (slice.filter((x) => x.held === id).length / slice.length) * 100;
          const s = byId[id];
          return (
            <li key={id} className={cn("flex items-center gap-2.5 rounded-xl px-2 py-1.5 transition", t.held === id && "bg-fg/[0.06]")}>
              <span className={cn("grid size-5 place-items-center rounded-md text-[10.5px] font-semibold tabular", r === 0 ? "bg-warn/20 text-warn" : "bg-fg/8 text-fg/60")}>{r + 1}</span>
              <span className={cn("w-7 text-[10.5px] font-medium tabular", change > 0 ? "text-gain" : change < 0 ? "text-loss" : "text-fg/35")}>
                {change > 0 ? `↑${change}` : change < 0 ? `↓${-change}` : "–"}
              </span>
              <span className="grid size-7 shrink-0 place-items-center rounded-full text-[10px] font-semibold" style={{ background: `color-mix(in srgb, ${seriesColor(id)} 22%, transparent)`, color: "var(--fg)" }}>
                <Dot color={seriesColor(id)} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 truncate text-[12.5px] leading-tight">
                  {s?.name ?? id}
                  {t.held === id && <span className="rounded-md bg-brand-500/20 px-1.5 text-[9.5px] font-medium text-accent">holding</span>}
                </p>
                <p className="text-[10.5px] text-fg/40 tabular">{allowed.includes(id) ? `held ${held.toFixed(0)}% of the time` : "not on your list"}</p>
              </div>
              <span className="text-[12.5px] font-medium tabular">{pct(t.signal[id])}</span>
            </li>
          );
        })}
      </ol>
    </ChartCard>
  );
}

/* ───────────────────────── Slippage histogram ───────────────────────── */

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0;
  const p = (sorted.length - 1) * q;
  const lo = Math.floor(p);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (p - lo);
}

function SlippageHistogram({ sim, idx, max }: { sim: SimResult; idx: number; max: number }) {
  const quotes = sim.quotes.filter((q) => q.i <= idx);
  const sorted = quotes.map((q) => q.bps).sort((a, b) => a - b);
  const [scale, setScale] = useState<"lin" | "log">("lin");
  const [hover, setHover] = useState<number | null>(null);
  const BIN = 5;
  const top = Math.max(max + 15, Math.ceil((sorted[sorted.length - 1] ?? 0) / BIN) * BIN + BIN);
  const nb = Math.ceil(top / BIN);
  const bins = Array.from({ length: nb }, (_, b) => sorted.filter((v) => v >= b * BIN && v < (b + 1) * BIN).length);
  const peak = Math.max(1, ...bins);
  const h = (c: number) => (scale === "log" ? Math.log10(c + 1) / Math.log10(peak + 1) : c / peak);
  const p = [
    { k: "p50", v: quantile(sorted, 0.5) },
    { k: "p95", v: quantile(sorted, 0.95) },
    { k: "p99", v: quantile(sorted, 0.99) },
  ];
  const W = 318;
  const H = 110;
  const x = (bps: number) => (bps / top) * W;
  const blocked = quotes.filter((q) => q.blocked).length;

  return (
    <ChartCard
      title="Slippage quotes"
      sub={`${plural(quotes.length, "quoted move")} · ${blocked} blocked by your ${(max / 100).toFixed(2)}% cap`}
      right={<Segmented label="Scale" options={[{ value: "lin", label: "Linear" }, { value: "log", label: "Log" }]} value={scale} onChange={setScale} />}
    >
      <div className="grid grid-cols-3 gap-2">
        {p.map((q) => (
          <div key={q.k} className="rounded-xl bg-fg/[0.04] px-2.5 py-2 light:bg-white/60">
            <p className="flex items-center gap-1.5 text-[10.5px] text-fg/50"><span className="h-2.5 w-[2px] rounded bg-fg/50" /> {q.k}</p>
            <p className={cn("text-[15px] font-semibold tabular", q.v > max && "text-loss")}>{quotes.length ? `${q.v.toFixed(0)} bps` : "—"}</p>
          </div>
        ))}
      </div>
      {quotes.length === 0 ? (
        <p className="py-8 text-center text-[12px] text-fg/40">No move reached the slippage check yet.</p>
      ) : (
        <div className="relative mt-4">
          <svg viewBox={`0 0 ${W} ${H + 16}`} className="w-full overflow-visible" role="img" aria-label="Slippage distribution">
            {bins.map((c, b) => {
              const bh = h(c) * (H - 16);
              const over = b * BIN >= max;
              return (
                <g key={b} onPointerEnter={() => setHover(b)} onPointerLeave={() => setHover(null)}>
                  <rect x={x(b * BIN)} y={0} width={W / nb} height={H} fill="transparent" />
                  {c > 0 && (
                    <rect
                      x={x(b * BIN) + 1}
                      y={H - bh}
                      width={Math.max(1, W / nb - 2)}
                      height={bh}
                      rx={2}
                      className={over ? "fill-loss/35" : "fill-[var(--accent)]"}
                      style={{ opacity: hover === null || hover === b ? 1 : 0.45 }}
                    />
                  )}
                </g>
              );
            })}
            <line x1={x(max)} x2={x(max)} y1={0} y2={H} strokeDasharray="3 3" className="stroke-loss" strokeWidth={1.2} />
            <text x={x(max) + 4} y={10} className="fill-loss text-[9.5px] tabular">cap {max} bps</text>
            {p.map((q, i) => {
              // Collapse labels that land on top of each other (e.g. p95 = p99 with few quotes).
              const same = p.slice(i + 1).filter((o) => Math.abs(x(o.v) - x(q.v)) < 22).map((o) => o.k);
              const hidden = p.slice(0, i).some((o) => Math.abs(x(o.v) - x(q.v)) < 22);
              return (
                <g key={q.k}>
                  <line x1={x(q.v)} x2={x(q.v)} y1={16} y2={H} className="stroke-fg/45" strokeWidth={1} />
                  {!hidden && (
                    <text x={x(q.v)} y={H + 12} textAnchor="middle" className="fill-fg/55 text-[9px]">{[q.k, ...same].join(" · ")}</text>
                  )}
                </g>
              );
            })}
            <line x1={0} x2={W} y1={H} y2={H} className="stroke-fg/15" />
          </svg>
          {hover !== null && (
            <Tip x={((hover + 0.5) / nb) * 100} y={10}>
              <span className="tabular">{hover * BIN}–{(hover + 1) * BIN} bps · </span>
              <span className="font-medium tabular">{bins[hover]} quote{bins[hover] === 1 ? "" : "s"}</span>
              {hover * BIN >= max && <span className="text-loss"> · blocked</span>}
            </Tip>
          )}
        </div>
      )}
    </ChartCard>
  );
}

/* ───────────────────────── Rule sweep grid (cohort-grid style) ───────────────────────── */

const SWEEP_MIN = [50, 100, 200, 400, 800];
const SWEEP_CD = [1, 24, 72, 168];

function RuleSweep({
  strategies,
  cfg,
  days,
  startValue,
  start,
  onPick,
}: {
  strategies: Strategy[];
  cfg: AutoFollowConfig;
  days: number;
  startValue: number;
  start: StrategyId;
  onPick: (patch: Partial<AutoFollowConfig>) => void;
}) {
  const grid = useMemo(
    () =>
      SWEEP_MIN.map((m) =>
        SWEEP_CD.map((c) => {
          const r = simulate(strategies, { ...cfg, minImprovementBps: m, cooldownHours: c }, { days, startValue, start });
          const t = r.ticks[r.ticks.length - 1];
          return { edge: ((t.auto - t.manual) / startValue) * 100, moves: r.moves.length };
        }),
      ),
    // the sweep varies the two swept rules itself; re-run only when the others change
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [strategies, cfg.allowed, cfg.maxSlippageBps, days, startValue, start],
  );
  const maxAbs = Math.max(0.0001, ...grid.flat().map((c) => Math.abs(c.edge)));
  const best = grid.flat().reduce((a, c) => (c.edge > a.edge ? c : a), grid[0][0]);
  const fill = (v: number) => {
    const k = Math.round(12 + (Math.abs(v) / maxAbs) * 63);
    return `color-mix(in oklab, ${v >= 0 ? "var(--div-pos)" : "var(--div-neg)"} ${k}%, transparent)`;
  };
  const [hover, setHover] = useState<{ r: number; c: number } | null>(null);

  return (
    <ChartCard
      title="Rule sweep"
      sub="Net edge for every combination · tap a cell to use it"
      footer={
        <span className="flex items-center justify-between gap-3">
          <span>Best: <span className="text-fg/75 tabular">{signed(best.edge, 2, "%")}</span></span>
          <span className="flex items-center gap-1.5 tabular">
            worse
            <span className="h-1.5 w-20 rounded-full" style={{ background: "linear-gradient(90deg, var(--div-neg), color-mix(in srgb, var(--fg) 10%, transparent), var(--div-pos))" }} />
            better
          </span>
        </span>
      }
    >
      <div className="grid grid-cols-[52px_repeat(4,1fr)] gap-[3px] text-[10.5px]">
        <span className="self-end pb-1 text-fg/40">beat by</span>
        {SWEEP_CD.map((c) => (
          <span key={c} className="pb-1 text-center text-fg/50 tabular">{cooldownLabel(c)}</span>
        ))}
        {SWEEP_MIN.map((m, r) => (
          <div key={m} className="contents">
            <span className={cn("flex items-center tabular", cfg.minImprovementBps === m ? "text-fg" : "text-fg/50")}>{(m / 100).toFixed(1)}%</span>
            {SWEEP_CD.map((c, ci) => {
              const cell = grid[r][ci];
              const on = cfg.minImprovementBps === m && cfg.cooldownHours === c;
              return (
                <button
                  key={c}
                  onClick={() => onPick({ minImprovementBps: m, cooldownHours: c })}
                  onPointerEnter={() => setHover({ r, c: ci })}
                  onPointerLeave={() => setHover(null)}
                  aria-label={`Beat by ${(m / 100).toFixed(1)}%, cooldown ${cooldownLabel(c)}: ${signed(cell.edge, 2, "%")}`}
                  className={cn(
                    "relative h-9 rounded-[6px] text-[10.5px] font-medium tabular text-fg transition",
                    on && "ring-2 ring-fg ring-offset-1 ring-offset-[var(--surface)]",
                    hover && hover.r === r && hover.c === ci && "scale-[1.04]",
                  )}
                  style={{ background: Math.abs(cell.edge) < 0.0005 ? "color-mix(in srgb, var(--fg) 6%, transparent)" : fill(cell.edge) }}
                >
                  {signed(cell.edge, 2, "")}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <p className="mt-2 text-[10.5px] text-fg/40 tabular">
        {hover
          ? `${(SWEEP_MIN[hover.r] / 100).toFixed(1)}% · ${cooldownLabel(SWEEP_CD[hover.c])}: ${grid[hover.r][hover.c].moves} moves, ${signed(grid[hover.r][hover.c].edge, 3, "%")} vs staying put`
          : "Columns: cooldown between moves. Values in % of your starting value."}
      </p>
    </ChartCard>
  );
}

/* ───────────────────────── Moves sheet ───────────────────────── */

type SortKey = "i" | "edge" | "slipBps" | "costUsd";

function MovesSheet({ sim, idx, byId }: { sim: SimResult; idx: number; byId: Record<StrategyId, Strategy> }) {
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: "i", dir: -1 });
  const [all, setAll] = useState(false);
  const rows = sim.moves.filter((m) => m.i <= idx).sort((a, b) => (a[sort.k] - b[sort.k]) * sort.dir);
  const shown = all ? rows : rows.slice(0, 6);
  const head = (k: SortKey, label: string, cls = "") => (
    <button
      onClick={() => setSort((s) => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : -1 }))}
      className={cn("flex items-center gap-0.5 text-fg/45 hover:text-fg/80", cls, sort.k === k && "text-fg/80")}
    >
      {label} <ArrowDownUp size={9} />
    </button>
  );

  return (
    <ChartCard title="Simulated moves" sub={`${plural(rows.length, "migration")} · tap a column to sort`}>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-[12px] text-fg/40">No moves with these rules yet. Try a lower beat-by or a shorter cooldown.</p>
      ) : (
        <div className="-mx-1 text-[11.5px]">
          <div className="grid grid-cols-[52px_1fr_44px_32px_50px] gap-2 border-b border-fg/[0.08] px-1 pb-1.5 text-[10px]">
            {head("i", "When")}
            <span className="text-fg/45">Move</span>
            {head("edge", "Edge", "justify-end")}
            {head("slipBps", "Slip", "justify-end")}
            {head("costUsd", "Cost", "justify-end")}
          </div>
          {shown.map((m) => (
            <div key={m.i} className="grid grid-cols-[52px_1fr_44px_32px_50px] items-center gap-2 border-b border-fg/[0.05] px-1 py-1.5 tabular">
              <span className="text-fg/50">{tickLabel(m.i, sim.ticks.length, true)}</span>
              <span className="flex min-w-0 items-center gap-1" title={`${byId[m.from]?.name} → ${byId[m.to]?.name}`}>
                <Dot color={seriesColor(m.from)} className="size-1.5" />
                <span className="text-fg/30">→</span>
                <Dot color={seriesColor(m.to)} className="size-1.5" />
                <span className="truncate">{byId[m.to]?.name}</span>
              </span>
              <span className="text-right text-gain">+{m.edge.toFixed(2)}</span>
              <span className="text-right">{m.slipBps}</span>
              <span className="text-right">${m.costUsd.toFixed(2)}</span>
            </div>
          ))}
          {rows.length > 6 && (
            <button onClick={() => setAll((a) => !a)} className="mt-2 w-full text-center text-[11.5px] font-medium text-accent">
              {all ? "Show fewer" : `Show all ${rows.length}`}
            </button>
          )}
          <p className="mt-2 px-1 text-[10px] text-fg/35">When = time before now · edge in APR points (trailing 24h) · slip in bps · cost = slippage + gas</p>
        </div>
      )}
    </ChartCard>
  );
}
