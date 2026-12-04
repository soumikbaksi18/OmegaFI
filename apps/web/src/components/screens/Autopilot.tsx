"use client";

import { motion } from "motion/react";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Screen } from "@/components/shell/AppShell";
import { Asset, Chip, Glass, PrimaryButton, ScreenGlow, ThemeToggle, Toggle } from "@/components/ui/primitives";
import { AutopilotSim } from "@/components/charts/AutopilotSim";
import { cn } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { AutoFollowConfig, StrategyId } from "@/lib/types";

export const COOLDOWNS = [
  { h: 1, label: "1h" },
  { h: 24, label: "1d" },
  { h: 72, label: "3d" },
  { h: 168, label: "7d" },
];

export function Autopilot() {
  const store = useStore();
  const [cfg, setCfg] = useState<AutoFollowConfig>(store.autoFollow);
  const dirty = JSON.stringify(cfg) !== JSON.stringify(store.autoFollow);
  const set = (patch: Partial<AutoFollowConfig>) => setCfg((c) => ({ ...c, ...patch }));
  // Backtest from the user's biggest position (or a $10k sample in the lowest-APR strategy).
  const main = [...store.positions].sort((a, b) => b.valueUsd - a.valueUsd)[0];
  const simStart: StrategyId =
    main?.strategyId ?? [...store.strategies].sort((a, b) => a.scorecard.feeApr - b.scorecard.feeApr)[0]?.id ?? "wide";
  const simValue = store.totalUsd > 1 ? store.totalUsd : 10_000;
  const toggleAllowed = (id: StrategyId) =>
    set({ allowed: cfg.allowed.includes(id) ? cfg.allowed.filter((a) => a !== id) : [...cfg.allowed, id] });

  return (
    <Screen>
      <ScreenGlow />
      <div className="on-hero">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight">Autopilot</h1>
          <p className="mt-1 text-[13px] text-fg/55">Your rules, checked on-chain on every move, so no bot has to be trusted.</p>
        </div>
        <ThemeToggle />
      </div>

      {/* Hero toggle card */}
      <div className="relative mt-5 overflow-hidden rounded-[28px] border border-fg/15 bg-[linear-gradient(140deg,rgb(111_214_255/0.35),rgb(31_107_255/0.55)_45%,rgb(13_42_134/0.9))] p-5 shadow-[inset_0_1px_0_rgb(255_255_255/0.3)] light:shadow-[inset_0_1px_0_rgb(255_255_255/0.5),0_22px_44px_-20px_rgb(20_60_170/0.7)]">
        <Asset name="glass-ribbon" size={150} className={cn("absolute -right-6 -top-6 transition duration-700", cfg.enabled ? "rotate-12 opacity-100" : "opacity-60")} />
        <div className="relative">
          <p className="text-[12px] font-medium uppercase tracking-wider text-fg/70">Auto-follow</p>
          <p className="mt-1 max-w-[190px] text-[20px] font-semibold leading-snug">
            {cfg.enabled ? "Following the best strategy" : "Moves only when you say"}
          </p>
          <div className="mt-4 flex items-center gap-3">
            <Toggle on={cfg.enabled} onChange={(v) => set({ enabled: v })} label="Auto-follow" />
            <span className="text-[13px] text-fg/80">{cfg.enabled ? "On" : "Off"}</span>
          </div>
        </div>
      </div>
      </div>

      <motion.div animate={{ opacity: cfg.enabled ? 1 : 0.55 }} className="mt-4 space-y-3">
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
        <Glass className="p-4">
          <p className="text-[13px] text-fg/70">At most one move every</p>
          <div className="mt-3 grid grid-cols-4 gap-2">
            {COOLDOWNS.map((c) => (
              <button
                key={c.h}
                onClick={() => set({ cooldownHours: c.h })}
                className={cn(
                  "rounded-xl py-2 text-[13px] font-medium transition",
                  cfg.cooldownHours === c.h ? "btn-brand text-white" : "bg-fg/[0.06] text-fg/70 hover:bg-fg/10",
                )}
              >
                {c.label}
              </button>
            ))}
          </div>
        </Glass>
        <Glass className="p-4">
          <p className="text-[13px] text-fg/70">Strategies I allow</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {store.strategies.map((s) => (
              <Chip key={s.id} active={cfg.allowed.includes(s.id)} onClick={() => toggleAllowed(s.id)}>
                {s.name}
              </Chip>
            ))}
          </div>
        </Glass>
      </motion.div>

      <Glass className="mt-4 flex gap-3 p-4">
        <ShieldCheck size={20} className="mt-0.5 shrink-0 text-gain" />
        <p className="text-[12.5px] leading-relaxed text-fg/65">
          These rules are stored in <span className="font-mono text-accent">CuratorAutopilot</span>. Anyone can call{" "}
          <span className="font-mono text-accent">follow()</span> for you, but it reverts unless every rule above holds:
          slippage is measured against the 30-min TWAP, not the price in the caller&apos;s transaction.
        </p>
      </Glass>

      <PrimaryButton className="mt-5" disabled={!dirty} onClick={() => store.setAutoFollow(cfg)}>
        {dirty ? "Save rules on-chain" : "Rules saved"}
      </PrimaryButton>

      <div className="mt-6">
        <AutopilotSim strategies={store.strategies} cfg={cfg} onPick={set} startValue={simValue} start={simStart} />
      </div>
    </Screen>
  );
}

export function RuleSlider(props: {
  title: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const fill = ((props.value - props.min) / (props.max - props.min)) * 100;
  return (
    <Glass className="p-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[13px] text-fg/70">{props.title}</p>
        <p className="shrink-0 text-[16px] font-semibold tabular">{props.format(props.value)}</p>
      </div>
      <div className="relative mt-4 h-6">
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-fg/10" />
        <div
          className="absolute left-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[linear-gradient(90deg,var(--color-brand-600),var(--color-brand-300))]"
          style={{ width: `${fill}%` }}
        />
        <input
          type="range"
          aria-label={props.title}
          min={props.min}
          max={props.max}
          step={props.step}
          value={props.value}
          onChange={(e) => props.onChange(Number(e.target.value))}
          className="absolute inset-0 w-full cursor-pointer"
        />
      </div>
    </Glass>
  );
}
