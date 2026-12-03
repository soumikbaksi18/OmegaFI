"use client";

import { motion } from "motion/react";
import { ArrowRight, BadgeCheck, Gauge, ScanSearch, ShieldCheck, Sparkles } from "lucide-react";
import { Asset, AssetHalo, Pill } from "@/components/ui/primitives";
import { ScoutHub } from "@/components/scout/ScoutHub";
import { NODES } from "@/components/screens/Scout";
import { bpsToPct, pct } from "@/lib/format";
import { useStore } from "@/lib/store";
import { fadeUp, LiveDot, PageHeader, Panel, StrategyIcon, stagger } from "./ui";

const HOW = [
  { icon: ScanSearch, title: "Measure", body: "The hook checkpoints fees, time in range and volatility for every strategy on each swap." },
  { icon: Gauge, title: "Rank", body: "Scout reads those scores and compares them with what your liquidity earns today." },
  { icon: ShieldCheck, title: "Guard", body: "A move only executes if both pools sit near the hook's 30-min TWAP and your slippage rule holds." },
];

export function ScoutDesk() {
  const { recommendations, openSheet, openStrategy, strategies, strategy, block } = useStore();
  const top = recommendations[0];
  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow={
          <>
            <Sparkles size={14} /> Scout
          </>
        }
        title="Where your liquidity works best"
        sub="The hook scores every strategy from real swaps. Scout reads those scores and ranks your options, then moves you in one transaction."
      />

      <div className="grid grid-cols-12 gap-6">
        {/* Hub */}
        <motion.div variants={fadeUp} initial="initial" animate="animate" className="col-span-12 xl:col-span-5">
          <section className="glass relative h-full overflow-hidden rounded-[32px] p-6">
            <div aria-hidden className="absolute inset-0 bg-[radial-gradient(55%_45%_at_50%_45%,rgb(31_107_255/0.35),transparent_70%)] light:bg-[radial-gradient(55%_45%_at_50%_45%,rgb(31_107_255/0.18),transparent_70%)]" />
            <div className="relative flex items-center justify-between">
              <div className="flex items-center gap-2 text-[12.5px] text-fg/60">
                <LiveDot /> Scanning {strategies.length} strategies
              </div>
              <span className="text-[12px] text-fg/40 tabular">block #{block.toLocaleString("en-US")}</span>
            </div>
            <div className="relative grid h-[450px] place-items-center">
              <div className="origin-center scale-[1.22]">
                <ScoutHub nodes={NODES} highlight={top ? [top.from, top.to] : []} />
              </div>
            </div>
            <p className="relative text-center text-[12px] leading-relaxed text-fg/40">
              Hyperliquid and Aave are shown for comparison only. Cross-protocol moves are on the roadmap.
            </p>
          </section>
        </motion.div>

        {/* Recommendations */}
        <motion.div variants={stagger} initial="initial" animate="animate" className="col-span-12 space-y-5 xl:col-span-7">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-[17px] font-semibold tracking-tight">Recommendations</h2>
            <span className="text-[12.5px] text-fg/45">{recommendations.length} found</span>
          </div>

          {recommendations.length === 0 && (
            <motion.div variants={fadeUp}>
              <Panel bodyClassName="flex items-center gap-6 p-8">
                <AssetHalo>
                  <Asset name="glass-pyramid" size={110} className="animate-float" />
                </AssetHalo>
                <div>
                  <p className="flex items-center gap-2 text-[18px] font-semibold">
                    <BadgeCheck className="text-gain" size={20} /> You&apos;re already in the best-scoring strategies
                  </p>
                  <p className="mt-1.5 text-[13.5px] leading-relaxed text-fg/55">Scout keeps watching. When another strategy beats yours by your autopilot threshold it shows up here.</p>
                </div>
              </Panel>
            </motion.div>
          )}

          {recommendations.map((r, i) => {
            const from = strategy(r.from);
            const to = strategy(r.to);
            return (
              <motion.div key={`${r.from}-${r.to}`} variants={fadeUp}>
                <div className={i === 0 ? "rounded-[30px] p-[1px] [background:linear-gradient(135deg,rgb(111_214_255/0.8),rgb(31_107_255/0.15)_40%,rgb(139_92_246/0.6))]" : ""}>
                  <section className="glass relative overflow-hidden rounded-[29px] p-6 [backdrop-filter:blur(24px)]">
                    {i === 0 && <div aria-hidden className="absolute -right-16 -top-16 size-64 rounded-full bg-brand-500/20 blur-3xl" />}
                    <div className="relative flex items-start justify-between gap-6">
                      <div className="flex items-center gap-4">
                        <button onClick={() => openStrategy(from.id)} className="flex items-center gap-3 rounded-2xl p-1 pr-3 text-left transition hover:bg-fg/[0.05]">
                          <StrategyIcon s={from} size={52} />
                          <span>
                            <span className="block text-[11.5px] text-fg/45">From</span>
                            <span className="block text-[16px] font-semibold">{from.name}</span>
                          </span>
                        </button>
                        <span className="grid size-9 place-items-center rounded-full bg-fg/[0.07]">
                          <ArrowRight size={16} className="text-fg/60" />
                        </span>
                        <button onClick={() => openStrategy(to.id)} className="flex items-center gap-3 rounded-2xl p-1 pr-3 text-left transition hover:bg-fg/[0.05]">
                          <StrategyIcon s={to} size={52} />
                          <span>
                            <span className="block text-[11.5px] text-fg/45">To</span>
                            <span className="block text-[16px] font-semibold text-accent">{to.name}</span>
                          </span>
                        </button>
                      </div>
                      <Pill tone="gain" className="px-3 py-1 text-[13px]">
                        +{bpsToPct(r.expectedGainBps)} APR
                      </Pill>
                    </div>
                    <p className="relative mt-4 text-[13.5px] leading-relaxed text-fg/60">{r.reason}</p>
                    <div className="relative mt-5 flex items-center gap-3">
                      <div className="grid flex-1 grid-cols-3 gap-2">
                        {[
                          ["Fee APR", `${pct(from.scorecard.feeApr)} → ${pct(to.scorecard.feeApr)}`],
                          ["Time in range", `${from.scorecard.timeInRange}% → ${to.scorecard.timeInRange}%`],
                          ["Pool fee", `${from.pool.feeTier}% → ${to.pool.feeTier}%`],
                        ].map(([k, v]) => (
                          <div key={k} className="rounded-2xl bg-fg/[0.05] px-3.5 py-2.5">
                            <p className="text-[11px] text-fg/45">{k}</p>
                            <p className="whitespace-nowrap text-[13px] font-semibold tabular">{v}</p>
                          </div>
                        ))}
                      </div>
                      <button
                        onClick={() => openSheet({ kind: "migrate", from: r.from, to: r.to })}
                        className="btn-brand shrink-0 rounded-2xl px-5 py-3.5 text-[14px] font-semibold transition active:scale-[0.98]"
                      >
                        Migrate in one transaction
                      </button>
                    </div>
                  </section>
                </div>
              </motion.div>
            );
          })}

          <motion.div variants={fadeUp} className="grid grid-cols-3 gap-4 pt-1">
            {HOW.map((h, i) => (
              <div key={h.title} className="glass rounded-[24px] p-5">
                <div className="flex items-center gap-2.5">
                  <span className="grid size-9 place-items-center rounded-xl bg-brand-600/25 text-accent">
                    <h.icon size={18} />
                  </span>
                  <span className="text-[11px] font-semibold text-fg/35 tabular">0{i + 1}</span>
                </div>
                <p className="mt-3 text-[14.5px] font-semibold">{h.title}</p>
                <p className="mt-1 text-[12.5px] leading-relaxed text-fg/55">{h.body}</p>
              </div>
            ))}
          </motion.div>
        </motion.div>
      </div>
    </div>
  );
}
