"use client";

import { motion } from "motion/react";
import { ArrowRight, BadgeCheck, Sparkles } from "lucide-react";
import { Screen } from "@/components/shell/AppShell";
import { Glass, Pill, ScreenGlow, SectionTitle, ThemeToggle } from "@/components/ui/primitives";
import { ScoutHub, type HubNode } from "@/components/scout/ScoutHub";
import { BLOCK, STRATEGIES, strategyById } from "@/lib/mock";
import { bpsToPct, pct } from "@/lib/format";
import { useStore } from "@/lib/store";

const NODES: HubNode[] = [
  { id: "adaptive", label: "Adaptive", asset: "glass-orbit", strategy: "adaptive" },
  { id: "ai-pilot", label: "AI Pilot", asset: "glass-eye", strategy: "ai-pilot" },
  { id: "wide", label: "Wide", asset: "glass-disc", strategy: "wide" },
  { id: "tight", label: "Tight", asset: "glass-panels", strategy: "tight" },
  { id: "v3", label: "Your v3 LP", glyph: "v3" },
  { id: "curator", label: "Curators", asset: "glass-pyramid" },
  { id: "hl", label: "Hyperliquid", glyph: "HL", vision: true },
  { id: "aave", label: "Aave", glyph: "Aa", vision: true },
];

export function Scout() {
  const { recommendations, openSheet, openStrategy } = useStore();
  const top = recommendations[0];
  return (
    <Screen>
      <ScreenGlow tall />
      <div className="on-hero">
      <div className="relative text-center">
        <ThemeToggle className="absolute right-0 top-0" />
        <p className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent">
          <Sparkles size={13} /> Scout
        </p>
        <h1 className="mx-auto mt-1 max-w-[280px] text-[26px] font-semibold leading-tight tracking-tight">Where your liquidity works best</h1>
        <p className="mx-auto mt-1.5 max-w-[290px] text-[12.5px] leading-relaxed text-fg/55">
          The hook scores every strategy from real swaps. Scout reads those scores and ranks your options.
        </p>
      </div>

      <div className="mt-3">
        <ScoutHub nodes={NODES} highlight={top ? [top.from, top.to] : []} />
      </div>

      <div className="mt-6 flex items-center justify-center gap-2 text-[11.5px] text-fg/50">
        <span className="relative flex size-2">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-gain opacity-75" />
          <span className="relative inline-flex size-2 rounded-full bg-gain" />
        </span>
        Scanning {STRATEGIES.length} strategies · block #{BLOCK.toLocaleString("en-US")}
      </div>
      </div>

      <section className="mt-6">
        <SectionTitle title="Recommendations" />
        {recommendations.length === 0 && (
          <Glass className="p-5 text-center text-[13px] text-fg/60">
            <BadgeCheck className="mx-auto mb-2 text-gain" />
            You are already in the best-scoring strategies.
          </Glass>
        )}
        <div className="space-y-3">
          {recommendations.map((r, i) => {
            const from = strategyById(r.from);
            const to = strategyById(r.to);
            return (
              <motion.div key={`${r.from}-${r.to}`} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.5 + i * 0.08 }}>
                <Glass className="p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[15px] font-semibold">
                      <button onClick={() => openStrategy(from.id)} className="hover:text-accent/80">
                        {from.name}
                      </button>
                      <ArrowRight size={15} className="text-fg/40" />
                      <button onClick={() => openStrategy(to.id)} className="text-accent hover:text-accent/80">
                        {to.name}
                      </button>
                    </div>
                    <Pill tone="gain">+{bpsToPct(r.expectedGainBps)} APR</Pill>
                  </div>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-fg/60">{r.reason}</p>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                    {[
                      ["Fee APR", `${pct(from.scorecard.feeApr)} → ${pct(to.scorecard.feeApr)}`],
                      ["In range", `${from.scorecard.timeInRange}% → ${to.scorecard.timeInRange}%`],
                      ["Pool", `${from.pool.feeTier}% → ${to.pool.feeTier}%`],
                    ].map(([k, v]) => (
                      <div key={k} className="rounded-xl bg-fg/[0.05] px-1 py-2">
                        <p className="text-[10px] text-fg/45">{k}</p>
                        <p className="text-[11.5px] font-medium tabular">{v}</p>
                      </div>
                    ))}
                  </div>
                  <button
                    onClick={() => openSheet({ kind: "migrate", from: r.from, to: r.to })}
                    className="btn-brand mt-3 w-full rounded-xl py-2.5 text-[13.5px] font-semibold"
                  >
                    Migrate in one transaction
                  </button>
                </Glass>
              </motion.div>
            );
          })}
        </div>
        <p className="mt-4 text-center text-[11px] leading-relaxed text-fg/35">
          Hyperliquid and Aave are shown for comparison only. Cross-protocol moves are on the roadmap.
        </p>
      </section>
    </Screen>
  );
}
