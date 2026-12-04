"use client";

import { motion } from "motion/react";
import { useState } from "react";
import { Bot, Check, ShieldCheck } from "lucide-react";
import { Asset, Toggle } from "@/components/ui/primitives";
import { AutopilotSim } from "@/components/charts/AutopilotSim";
import { COOLDOWNS, RuleSlider } from "@/components/screens/Autopilot";
import { cn, pct } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { AutoFollowConfig, StrategyId } from "@/lib/types";
import { fadeUp, PageHeader, Panel, StrategyIcon, stagger } from "./ui";

export function AutopilotDesk() {
  const store = useStore();
  const [cfg, setCfg] = useState<AutoFollowConfig>(store.autoFollow);
  const dirty = JSON.stringify(cfg) !== JSON.stringify(store.autoFollow);
  const set = (patch: Partial<AutoFollowConfig>) => setCfg((c) => ({ ...c, ...patch }));
  const main = [...store.positions].sort((a, b) => b.valueUsd - a.valueUsd)[0];
  const simStart: StrategyId = main?.strategyId ?? [...store.strategies].sort((a, b) => a.scorecard.feeApr - b.scorecard.feeApr)[0]?.id ?? "wide";
  const simValue = store.totalUsd > 1 ? store.totalUsd : 10_000;
  const toggleAllowed = (id: StrategyId) => set({ allowed: cfg.allowed.includes(id) ? cfg.allowed.filter((a) => a !== id) : [...cfg.allowed, id] });

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow={
          <>
            <Bot size={14} /> Autopilot
          </>
        }
        title="Your rules. The hook enforces them."
        sub="Set when OmegaFI may move your liquidity. Anyone can trigger a move, but it reverts unless the hook's own on-chain scores pass your rules."
        right={
          <button
            disabled={!dirty}
            onClick={() => store.setAutoFollow(cfg)}
            className="btn-brand flex h-12 items-center gap-2 rounded-2xl px-6 text-[15px] font-semibold transition active:scale-[0.98] disabled:opacity-40"
          >
            {dirty ? "Save rules on-chain" : (
              <>
                <Check size={17} /> Rules saved
              </>
            )}
          </button>
        }
      />

      <div className="grid grid-cols-12 gap-6">
        <motion.div variants={stagger} initial="initial" animate="animate" className="col-span-12 space-y-4 self-start xl:sticky xl:top-28 xl:col-span-5">
          {/* Hero toggle */}
          <motion.div
            variants={fadeUp}
            className="on-hero relative overflow-hidden rounded-[30px] border border-white/15 bg-[linear-gradient(130deg,#2ec2ff_-20%,#1f6bff_35%,#1747d1_65%,#0d2a86)] p-7 shadow-[inset_0_1px_0_rgb(255_255_255/0.3),0_30px_70px_-30px_rgb(31_107_255/0.8)]"
          >
            <Asset name="glass-ribbon" size={200} className={cn("absolute -right-8 -top-10 transition duration-700", cfg.enabled ? "rotate-12 opacity-100" : "opacity-60")} />
            <div className="relative">
              <p className="text-[12px] font-medium uppercase tracking-[0.14em] text-white/75">Auto-follow</p>
              <p className="mt-1.5 max-w-[260px] text-[26px] font-semibold leading-tight text-white">{cfg.enabled ? "Following the best strategy" : "Moves only when you say"}</p>
              <div className="mt-5 flex items-center gap-3">
                <Toggle on={cfg.enabled} onChange={(v) => set({ enabled: v })} label="Auto-follow" />
                <span className="text-[14px] font-medium text-white/90">{cfg.enabled ? "On" : "Off"}</span>
              </div>
            </div>
          </motion.div>

          <motion.div variants={fadeUp}>
          <motion.div animate={{ opacity: cfg.enabled ? 1 : 0.55 }} className="space-y-4">
            <RuleSlider
              title="Move me when another strategy beats mine by"
              value={cfg.minImprovementBps}
              min={50}
              max={1000}
              step={25}
              format={(v) => `${(v / 100).toFixed(2)}% APR`}
              onChange={(v) => set({ minImprovementBps: v })}
            />
            <RuleSlider
              title="Never accept slippage above"
              value={cfg.maxSlippageBps}
              min={10}
              max={200}
              step={5}
              format={(v) => `${(v / 100).toFixed(2)}%`}
              onChange={(v) => set({ maxSlippageBps: v })}
            />
            <Panel bodyClassName="p-5">
              <p className="text-[13px] text-fg/70">At most one move every</p>
              <div className="mt-3 grid grid-cols-4 gap-2">
                {COOLDOWNS.map((c) => (
                  <button
                    key={c.h}
                    onClick={() => set({ cooldownHours: c.h })}
                    className={cn(
                      "rounded-xl py-2.5 text-[13.5px] font-medium transition",
                      cfg.cooldownHours === c.h ? "btn-brand text-white" : "bg-fg/[0.06] text-fg/70 hover:bg-fg/10",
                    )}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </Panel>
            <Panel bodyClassName="p-5">
              <p className="text-[13px] text-fg/70">Strategies I allow</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {store.strategies.map((s) => {
                  const on = cfg.allowed.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      onClick={() => toggleAllowed(s.id)}
                      aria-pressed={on}
                      className={cn(
                        "flex items-center gap-3 rounded-2xl p-2.5 text-left ring-1 transition",
                        on ? "bg-brand-600/15 ring-brand-300/40" : "bg-fg/[0.04] ring-transparent opacity-70 hover:opacity-100",
                      )}
                    >
                      <StrategyIcon s={s} size={36} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] font-semibold">{s.name}</span>
                        <span className="block text-[11.5px] text-fg/50 tabular">{pct(s.scorecard.feeApr)} APR</span>
                      </span>
                      <span className={cn("grid size-5 place-items-center rounded-full", on ? "btn-brand" : "ring-1 ring-fg/25")}>{on && <Check size={12} />}</span>
                    </button>
                  );
                })}
              </div>
            </Panel>
          </motion.div>
          </motion.div>

          <motion.div variants={fadeUp}>
            <Panel bodyClassName="flex gap-3 p-5">
              <ShieldCheck size={20} className="mt-0.5 shrink-0 text-gain" />
              <p className="text-[13px] leading-relaxed text-fg/65">
                Your switch and threshold live in <span className="font-mono text-accent">CuratorAutopilot</span>. Anyone can call{" "}
                <span className="font-mono text-accent">follow(you)</span>, and it reverts unless the on-chain scores beat yours by your threshold and the cooldown has
                passed. Migrations also check the TWAP guard and a minimum-shares bound.
              </p>
            </Panel>
          </motion.div>
        </motion.div>

        <motion.div variants={fadeUp} initial="initial" animate="animate" className="col-span-12 xl:col-span-7">
          <section className="glass rounded-[30px] p-6">
            <AutopilotSim strategies={store.strategies} cfg={cfg} onPick={set} startValue={simValue} start={simStart} />
          </section>
        </motion.div>
      </div>
    </div>
  );
}
