"use client";

import { motion } from "motion/react";
import { useState } from "react";
import { BadgeCheck, Cpu, Plus, Timer } from "lucide-react";
import { Asset, Chip, Pill, Sparkline } from "@/components/ui/primitives";
import { Segmented, seriesColor } from "@/components/charts/kit";
import { AprStrip, FeeSunburst, InRangeRings, KpiTiles, LiquiditySankey, StrategyRadar, TvlDonut } from "@/components/charts/StrategyCharts";
import { cn, num, pct, usdCompact } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { Strategy } from "@/lib/types";
import { Bar, fadeUp, PageHeader, Panel, StrategyIcon, stagger } from "./ui";

const FILTERS = ["All", "Pool 0.30%", "Pool 0.05%", "AI"] as const;
type Filter = (typeof FILTERS)[number];
const keep = (f: Filter, s: Strategy) => f === "All" || (f === "AI" ? s.policy === "AgentSignal" : `Pool ${s.pool.feeTier.toFixed(2)}%` === f);

const VIEWS = [
  { value: "ranking", label: "Ranking" },
  { value: "analytics", label: "Analytics" },
] as const;
type View = (typeof VIEWS)[number]["value"];

export function StrategiesDesk() {
  const [view, setView] = useState<View>("ranking");
  const { strategies, mode } = useStore();
  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow={
          <>
            <BadgeCheck size={14} /> Scores verified on-chain
          </>
        }
        title="Strategies"
        sub="Every strategy is ranked by the fees the hook actually measured from real swaps, not by back-tests or promises."
        right={<Segmented label="View" options={VIEWS} value={view} onChange={setView} className="glass w-[260px] p-1 [&>button]:py-2 [&>button]:text-[13.5px]" />}
      />
      {view === "ranking" ? (
        <Ranking />
      ) : (
        <motion.div variants={stagger} initial="initial" animate="animate" className="grid grid-cols-12 gap-5">
          <motion.div variants={fadeUp} className="col-span-12">
            <KpiTiles strategies={strategies} />
          </motion.div>
          <motion.div variants={fadeUp} className="col-span-12 xl:col-span-6">
            <TvlDonut strategies={strategies} />
          </motion.div>
          <motion.div variants={fadeUp} className="col-span-12 xl:col-span-6">
            <InRangeRings strategies={strategies} />
          </motion.div>
          <motion.div variants={fadeUp} className="col-span-12 xl:col-span-5 [&_svg]:max-h-[340px]">
            <StrategyRadar strategies={strategies} />
          </motion.div>
          <motion.div variants={fadeUp} className="col-span-12 xl:col-span-7">
            <AprStrip strategies={strategies} />
          </motion.div>
          <motion.div variants={fadeUp} className="col-span-12 xl:col-span-7 [&_svg]:max-h-[380px]">
            <LiquiditySankey strategies={strategies} />
          </motion.div>
          <motion.div variants={fadeUp} className="col-span-12 xl:col-span-5">
            <FeeSunburst strategies={strategies} />
          </motion.div>
          <p className="col-span-12 text-center text-[12px] text-fg/35">
            From CuratorHook.scorecard() and checkpoints · {mode === "live" ? "live" : "demo data"}
          </p>
        </motion.div>
      )}
    </div>
  );
}

function Ranking() {
  const s = useStore();
  const [filter, setFilter] = useState<Filter>("All");
  const ranked = [...s.strategies].sort((a, b) => b.scorecard.feeApr - a.scorecard.feeApr);
  const list = ranked.filter((x) => keep(filter, x));
  const mine = (id: Strategy["id"]) => s.positions.some((p) => p.strategyId === id);

  return (
    <>
      {/* Podium */}
      <motion.div variants={stagger} initial="initial" animate="animate" className="grid grid-cols-2 gap-5 xl:grid-cols-4">
        {ranked.map((st, i) => (
          <motion.button
            key={st.id}
            variants={fadeUp}
            whileHover={{ y: -4 }}
            onClick={() => s.openStrategy(st.id)}
            style={{ "--a0": st.accent[0], "--a1": st.accent[1] } as React.CSSProperties}
            className="tint-card tint-solid on-hero group relative h-[230px] overflow-hidden rounded-[28px] p-5 text-left"
          >
            <Asset name={st.asset} size={150} className="absolute -right-8 -top-8 opacity-95 transition duration-700 group-hover:rotate-6 group-hover:scale-105" />
            <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_25%,rgb(3_8_25/0.55))] light:bg-[linear-gradient(180deg,transparent_35%,rgb(20_60_170/0.28))]" />
            <div className="relative flex h-full flex-col">
              <div className="flex items-center gap-2">
                <span className="grid size-7 place-items-center rounded-full bg-white text-[12px] font-bold text-ink-900">{i + 1}</span>
                {st.ai && (
                  <span className="flex items-center gap-1 rounded-full bg-black/25 px-2 py-0.5 text-[11px] font-medium text-ai">
                    <Cpu size={11} /> AI
                  </span>
                )}
                {mine(st.id) && <span className="rounded-full bg-black/25 px-2 py-0.5 text-[11px] font-medium text-fg/85">yours</span>}
              </div>
              <div className="mt-auto">
                <p className="text-[17px] font-semibold italic tracking-wide">{st.name}</p>
                <p className="text-[12px] text-fg/65">{st.tagline}</p>
                <div className="mt-3 flex items-end justify-between gap-3">
                  <div>
                    <p className="text-[32px] font-semibold leading-none tracking-tight tabular">{pct(st.scorecard.feeApr)}</p>
                    <p className="mt-1 text-[11px] text-fg/60">fee APR · {st.scorecard.window}</p>
                  </div>
                  <Sparkline data={st.history} className="h-10 w-24" stroke="#ffffff" strokeLight="#ffffff" />
                </div>
              </div>
            </div>
          </motion.button>
        ))}
      </motion.div>

      {/* Leaderboard */}
      <Panel
        title="Leaderboard"
        sub={`${list.length} strategies · read from CuratorHook.scorecard() at block #${s.block.toLocaleString("en-US")} · ${s.mode === "live" ? "live" : "demo data"}`}
        right={
          <div className="flex gap-2">
            {FILTERS.map((f) => (
              <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
                {f}
              </Chip>
            ))}
          </div>
        }
        bodyClassName="px-3 pb-3 pt-2"
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] whitespace-nowrap text-left text-[13.5px]">
            <thead>
              <tr className="text-[11.5px] uppercase tracking-wider text-fg/40">
                <th className="w-10 px-3 py-2 font-medium">#</th>
                <th className="px-3 py-2 font-medium">Strategy</th>
                <th className="px-3 py-2 font-medium">Policy</th>
                <th className="px-3 py-2 font-medium">Range (USDC)</th>
                <th className="px-3 py-2 text-right font-medium">Fee APR</th>
                <th className="w-[130px] px-3 py-2 font-medium">In range</th>
                <th className="px-3 py-2 text-right font-medium">TVL</th>
                <th className="px-3 py-2 font-medium">Trend</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {list.map((st) => {
                const rank = ranked.indexOf(st) + 1;
                return (
                  <motion.tr
                    key={st.id}
                    layout
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    onClick={() => s.openStrategy(st.id)}
                    className="group cursor-pointer [&>td]:py-3.5 hover:[&>td]:bg-fg/[0.04]"
                  >
                    <td className="rounded-l-2xl px-3 font-semibold text-fg/45 tabular">{rank}</td>
                    <td className="px-3">
                      <div className="flex items-center gap-3">
                        <StrategyIcon s={st} size={44} />
                        <div>
                          <p className="flex items-center gap-1.5 font-semibold">
                            {st.name}
                            {mine(st.id) && <Pill tone="brand">yours</Pill>}
                          </p>
                          <p className="text-[12px] text-fg/45">
                            Pool {st.pool.feeTier.toFixed(2)}% · spacing {st.pool.tickSpacing}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3">
                      <p className="font-mono text-[12px] text-fg/75">{st.policyLabel.split(" · ")[0]}</p>
                      <p className="text-[12px] text-fg/40">{st.policyLabel.split(" · ")[1] ?? ""}</p>
                      {st.pendingUpgrade && (
                        <span className="mt-1 inline-flex items-center gap-1 text-[11.5px] text-warn">
                          <Timer size={11} /> upgrade pending
                        </span>
                      )}
                    </td>
                    <td className="px-3 tabular text-fg/80">
                      {num(st.rangeLower)} – {num(st.rangeUpper)}
                    </td>
                    <td className="px-3 text-right">
                      <p className="text-[15px] font-semibold tabular">{pct(st.scorecard.feeApr)}</p>
                      <p className="text-[11.5px] text-fg/40">{st.scorecard.window}</p>
                    </td>
                    <td className="px-3">
                      <div className="flex items-center gap-2">
                        <Bar value={st.scorecard.timeInRange} color={seriesColor(st.id)} className="w-20 shrink-0" />
                        <span className="w-9 text-right text-[12px] tabular text-fg/60">{st.scorecard.timeInRange}%</span>
                      </div>
                    </td>
                    <td className="px-3 text-right font-medium tabular">{usdCompact(st.tvlUsd)}</td>
                    <td className="px-3">
                      <Sparkline data={st.history} className="h-8 w-20" stroke={st.accent[0]} strokeLight={st.accent[1]} />
                    </td>
                    <td className="rounded-r-2xl px-3 text-right">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          s.openSheet({ kind: "deposit", strategyId: st.id });
                        }}
                        className={cn("btn-brand inline-flex items-center gap-1 rounded-xl px-3.5 py-2 text-[12.5px] font-semibold transition active:scale-95")}
                      >
                        <Plus size={14} /> Deposit
                      </button>
                    </td>
                  </motion.tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
