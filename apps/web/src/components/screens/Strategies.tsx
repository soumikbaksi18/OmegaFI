"use client";

import { motion } from "motion/react";
import { useState } from "react";
import { BadgeCheck, Cpu, Timer } from "lucide-react";
import { Screen } from "@/components/shell/AppShell";
import { Asset, Chip, Meter, Pill, ScreenGlow, Sparkline, ThemeToggle } from "@/components/ui/primitives";
import { Segmented } from "@/components/charts/kit";
import { AprStrip, FeeSunburst, InRangeRings, KpiTiles, LiquiditySankey, StrategyRadar, TvlDonut } from "@/components/charts/StrategyCharts";
import { pct, usdCompact } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { Strategy } from "@/lib/types";

const FILTERS = ["All", "Pool 0.30%", "Pool 0.05%", "AI"] as const;
type Filter = (typeof FILTERS)[number];
const keep = (f: Filter, s: Strategy) =>
  f === "All" || (f === "AI" ? s.policy === "AgentSignal" : `Pool ${s.pool.feeTier.toFixed(2)}%` === f);

const VIEWS = [
  { value: "ranking", label: "Ranking" },
  { value: "analytics", label: "Analytics" },
] as const;
type View = (typeof VIEWS)[number]["value"];

export function Strategies() {
  const [filter, setFilter] = useState<Filter>("All");
  const [view, setView] = useState<View>("ranking");
  const { openStrategy, positions, strategies, mode } = useStore();
  const list = [...strategies].sort((a, b) => b.scorecard.feeApr - a.scorecard.feeApr).filter((s) => keep(filter, s));

  return (
    <Screen>
      <ScreenGlow />
      <div className="on-hero">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight">Strategies</h1>
          <p className="mt-1 text-[13px] text-fg/55">Ranked by fees the hook actually measured.</p>
        </div>
        <ThemeToggle />
      </div>
      <Pill tone="brand" className="mt-2">
        <BadgeCheck size={12} /> scores verified on-chain
      </Pill>

      <Segmented label="View" options={VIEWS} value={view} onChange={setView} className="glass mt-4 p-1 [&>button]:py-1.5 [&>button]:text-[13px]" />
      {view === "ranking" && (
        <div className="no-scrollbar -mx-5 mt-3 flex gap-2 overflow-x-auto px-5">
          {FILTERS.map((f) => (
            <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
              {f}
            </Chip>
          ))}
        </div>
      )}
      </div>

      {view === "analytics" ? (
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="mt-5 space-y-3">
          <KpiTiles strategies={strategies} />
          <TvlDonut strategies={strategies} />
          <InRangeRings strategies={strategies} />
          <AprStrip strategies={strategies} />
          <StrategyRadar strategies={strategies} />
          <LiquiditySankey strategies={strategies} />
          <FeeSunburst strategies={strategies} />
          <p className="pt-2 text-center text-[11px] text-fg/35">
            From CuratorHook.scorecard() and checkpoints · {mode === "live" ? "live" : "demo data"}
          </p>
        </motion.div>
      ) : (
      <>
      <div className="mt-5 space-y-3">
        {list.map((s, i) => {
          const mine = positions.some((p) => p.strategyId === s.id);
          return (
            <motion.button
              key={s.id}
              layout
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.05 }}
              whileTap={{ scale: 0.985 }}
              onClick={() => openStrategy(s.id)}
              className="glass relative w-full overflow-hidden rounded-[26px] p-4 text-left"
            >
              <div
                aria-hidden
                className="absolute -right-10 -top-10 size-40 rounded-full opacity-40 blur-2xl"
                style={{ background: `radial-gradient(closest-side, ${s.accent[0]}, transparent)` }}
              />
              <div className="relative flex items-start gap-3">
                <div className="relative grid size-14 shrink-0 place-items-center rounded-2xl bg-ink-900">
                  <Asset name={s.asset} size={52} />
                  <span className="absolute -left-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-white text-[10px] font-bold text-ink-900 light:bg-brand-600 light:text-white">
                    {i + 1}
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[16px] font-semibold">{s.name}</span>
                    {s.ai && <Cpu size={13} className="text-ai" />}
                    {mine && <Pill tone="neutral">yours</Pill>}
                  </div>
                  <p className="truncate text-[12px] text-fg/55">{s.tagline}</p>
                  <p className="mt-0.5 text-[11px] text-fg/35">
                    Pool {s.pool.feeTier.toFixed(2)}% · TVL {usdCompact(s.tvlUsd)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[22px] font-semibold leading-none tabular">{pct(s.scorecard.feeApr)}</p>
                  <p className="mt-1 text-[11px] text-fg/45">fee APR · {s.scorecard.window}</p>
                  <Sparkline data={s.history} className="ml-auto mt-1.5 h-7 w-20" stroke={s.accent[0]} strokeLight={s.accent[1]} />
                </div>
              </div>
              <div className="relative mt-3 grid grid-cols-[1fr_auto] items-end gap-4">
                <div>
                  <p className="text-[11px] text-fg/45">Time in range</p>
                  <Meter value={s.scorecard.timeInRange} />
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-fg/45">Volatility</p>
                  <p className="text-[14px] font-medium tabular">{s.scorecard.volTicks} ticks</p>
                </div>
              </div>
              {s.pendingUpgrade && (
                <div className="relative mt-3 flex items-center gap-1.5 rounded-xl bg-warn/10 px-2.5 py-1.5 text-[11.5px] text-warn">
                  <Timer size={12} /> Upgrade to {s.pendingUpgrade.toLabel} pending · LPs can opt out
                </div>
              )}
            </motion.button>
          );
        })}
      </div>
      <p className="mt-5 text-center text-[11px] text-fg/35">Scores read from CuratorHook.scorecard() · {mode === "live" ? "live" : "demo data"}</p>
      </>
      )}
    </Screen>
  );
}
