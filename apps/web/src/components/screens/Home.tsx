"use client";

import { motion } from "motion/react";
import { useRouter } from "next/navigation";
import {
  ArrowRightLeft,
  Bell,
  Bot,
  Download,
  Droplet,
  Eye,
  EyeOff,
  Layers,
  Plus,
  ShieldCheck,
  Sparkles,
  Timer,
  TrendingUp,
} from "lucide-react";
import { Screen } from "@/components/shell/AppShell";
import { Asset, AssetHalo, BigUsd, Glass, IconButton, Pill, ScreenGlow, SectionTitle, ThemeToggle } from "@/components/ui/primitives";
import { ActivityRow } from "@/components/screens/Activity";
import { DEMO_ADDRESS } from "@/lib/mock";
import type { StrategyId } from "@/lib/types";
import { bpsToPct, num, pct, shortAddr, usd } from "@/lib/format";
import { mmss, useCountdown, useStore } from "@/lib/store";

const stagger = { animate: { transition: { staggerChildren: 0.06 } } };
const item = {
  initial: { opacity: 0, y: 16 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.55, ease: [0.22, 1, 0.36, 1] as const } },
};

export function Home() {
  const s = useStore();
  const router = useRouter();
  const rec = s.recommendations[0];
  const upgrade = s.strategies.find((x) => x.pendingUpgrade && s.positions.some((p) => p.strategyId === x.id) && !s.optedOut.includes(x.id));
  const base = s.totalUsd - s.pnl7dUsd;
  const pnlPct = base > 0 ? (s.pnl7dUsd / base) * 100 : 0;
  const addr = s.address ?? DEMO_ADDRESS;

  const actions = [
    { label: "Deposit", icon: Plus, run: () => s.openSheet({ kind: "deposit" }) },
    { label: "Migrate", icon: ArrowRightLeft, run: () => s.openSheet({ kind: "migrate" }) },
    { label: "Import v3", icon: Download, run: () => s.toast("Import v3 position", "Arrives with the V3Importer contract (P1)", "info") },
    { label: "Autopilot", icon: Bot, run: () => router.push("/autopilot") },
    { label: "Scout", icon: Sparkles, run: () => router.push("/scout") },
    { label: "Strategies", icon: Layers, run: () => router.push("/strategies") },
    { label: "Faucet", icon: Droplet, run: () => void s.faucet().catch(() => {}) },
    { label: "Curator", icon: ShieldCheck, run: () => s.toast("Curator console", "Propose upgrades & register agents (coming next)", "info") },
  ];

  return (
    <Screen>
      <ScreenGlow />
      <motion.div variants={stagger} initial="initial" animate="animate" className="space-y-6">
        {/* Header */}
        <motion.header variants={item} className="on-hero flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="grid size-11 place-items-center rounded-full bg-[conic-gradient(from_200deg,#2ec2ff,#1f6bff,#8b5cf6,#2ec2ff)] p-[2px]">
              <div className="grid size-full place-items-center rounded-full bg-ink-800 text-[13px] font-semibold uppercase text-white">{addr.slice(2, 4)}</div>
            </div>
            <div>
              <p className="flex items-center gap-1.5 text-[12px] text-fg/60">
                {s.mode === "live" ? (
                  <>
                    <span className={s.sync === "ready" ? "size-1.5 rounded-full bg-gain" : s.sync === "error" ? "size-1.5 rounded-full bg-loss" : "size-1.5 animate-pulse rounded-full bg-warn"} />
                    {s.sync === "error" ? "RPC unreachable" : `${s.chainName} · #${s.block.toLocaleString("en-US")}`}
                  </>
                ) : (
                  "Demo data"
                )}
              </p>
              <p className="text-[15px] font-semibold">{shortAddr(addr)}</p>
            </div>
          </div>
          <div className="flex gap-2">
            <ThemeToggle />
            <IconButton aria-label={s.hideBalance ? "Show balance" : "Hide balance"} onClick={s.toggleHide}>
              {s.hideBalance ? <EyeOff size={18} /> : <Eye size={18} />}
            </IconButton>
            <IconButton aria-label="Notifications" className="relative" onClick={() => router.push("/activity")}>
              <Bell size={18} />
              <span className="absolute right-2.5 top-2.5 size-2 rounded-full bg-gain shadow-[0_0_8px_var(--color-gain)]" />
            </IconButton>
          </div>
        </motion.header>

        {/* Balance */}
        <motion.section variants={item} className="on-hero">
          <p className="text-[13px] text-fg/65">Total liquidity</p>
          <BigUsd value={s.totalUsd} hidden={s.hideBalance} className="mt-1 block text-[42px] font-semibold leading-none" />
          {s.mode === "live" ? (
            // P&L needs deposit history, which the backend indexer will provide
            <p className="mt-3 text-[13px] text-fg/55">
              {s.positions.length} live position{s.positions.length === 1 ? "" : "s"} · fees collect inside the hook
            </p>
          ) : (
            <div className="mt-3 flex items-center gap-2 text-[13px] text-fg/70">
              <span className="tabular">{s.pnl7dUsd >= 0 ? "+" : ""}{usd(s.pnl7dUsd)}</span>
              <Pill tone={s.pnl7dUsd >= 0 ? "gain" : "loss"}>
                <TrendingUp size={11} /> {pct(pnlPct, 2)}
              </Pill>
              <span className="text-fg/40">7d fees</span>
            </div>
          )}
        </motion.section>

        {/* Position cards */}
        <motion.section variants={item} className="on-hero">
          <SectionTitle title="My strategies" action="Add +" onAction={() => s.openSheet({ kind: "deposit" })} />
          <div className="no-scrollbar -mx-5 flex snap-x snap-mandatory scroll-px-5 gap-3 overflow-x-auto px-5 pb-1">
            {!s.positions.length && (
              <button
                onClick={() => s.openSheet({ kind: "deposit" })}
                className="grid h-[148px] w-full place-items-center rounded-[24px] border border-dashed border-fg/20 text-[13px] text-fg/60"
              >
                {s.mode === "live" && s.sync === "loading" ? "Reading your positions…" : "No positions yet · tap to deposit"}
              </button>
            )}
            {s.positions.map((p) => {
              const st = s.strategy(p.strategyId);
              return (
                <motion.button
                  key={p.strategyId}
                  layout
                  whileTap={{ scale: 0.97 }}
                  onClick={() => s.openStrategy(p.strategyId)}
                  style={{ "--a0": st.accent[0], "--a1": st.accent[1] } as React.CSSProperties}
                  className="tint-card relative h-[148px] w-[168px] shrink-0 snap-start overflow-hidden rounded-[24px] p-3.5 text-left"
                >
                  <Asset name={st.asset} size={110} className="absolute -right-5 -top-5 opacity-90" />
                  <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_30%,rgb(3_8_25/0.55))] light:bg-[linear-gradient(180deg,transparent_40%,rgb(20_60_170/0.25))]" />
                  <div className="relative flex h-full flex-col justify-between">
                    <span className="text-[14px] font-semibold italic tracking-wide">{st.name}</span>
                    <div>
                      <p className="text-[10.5px] text-fg/65">Position value</p>
                      <p className="text-[19px] font-semibold tabular">{s.hideBalance ? "$••••" : usd(p.valueUsd)}</p>
                      <div className="mt-1 flex items-center justify-between text-[10.5px] text-fg/65">
                        <span className="tabular">{num(p.shares)} sh</span>
                        <span className="tabular">{pct(st.scorecard.feeApr)} APR</span>
                      </div>
                    </div>
                  </div>
                </motion.button>
              );
            })}
          </div>
        </motion.section>

        {/* Scout recommendation */}
        {rec && (
          <motion.section variants={item}>
            <div className="relative overflow-hidden rounded-[26px] p-[1px] [background:linear-gradient(135deg,rgb(111_214_255/0.8),rgb(31_107_255/0.2)_40%,rgb(139_92_246/0.6))]">
              <div className="on-hero relative overflow-hidden rounded-[25px] bg-surface/95 p-4 light:bg-[linear-gradient(135deg,#3a80f6,#1f5ee8_55%,#3b2fd0)]">
                <Asset name="glass-orbit" size={96} className="absolute -right-3 -top-3 animate-float opacity-80" />
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-accent">
                  <Sparkles size={13} /> Scout found a better home
                </div>
                <p className="mt-2 pr-16 text-[17px] font-semibold leading-snug">
                  Move {s.strategy(rec.from).name} → {s.strategy(rec.to).name}
                </p>
                <p className="mt-1.5 pr-4 text-[12.5px] leading-relaxed text-fg/60">{rec.reason}</p>
                <div className="mt-3.5 flex items-center justify-between">
                  <Pill tone="gain" className="text-[12px]">
                    est. +{bpsToPct(rec.expectedGainBps)} APR
                  </Pill>
                  <button
                    onClick={() => s.openSheet({ kind: "migrate", from: rec.from, to: rec.to })}
                    className="btn-brand rounded-xl px-4 py-2 text-[13px] font-semibold"
                  >
                    Review move
                  </button>
                </div>
              </div>
            </div>
          </motion.section>
        )}

        {/* Quick actions */}
        <motion.section variants={item}>
          <Glass className="p-4">
            <h2 className="mb-3 text-[15px] font-medium">Quick actions</h2>
            <div className="grid grid-cols-4 gap-y-4">
              {actions.map((a) => (
                <button key={a.label} onClick={a.run} className="group flex flex-col items-center gap-1.5 text-[11.5px] text-fg/70">
                  <span className="grid size-11 place-items-center rounded-2xl bg-fg/[0.06] text-fg transition group-hover:bg-brand-600/40 group-active:scale-95">
                    <a.icon size={20} strokeWidth={1.7} />
                  </span>
                  {a.label}
                </button>
              ))}
            </div>
          </Glass>
        </motion.section>

        {/* Pending upgrade */}
        {upgrade && <UpgradeBanner id={upgrade.id} />}

        {/* Activity preview */}
        <motion.section variants={item}>
          <SectionTitle title="Recent activity" action="View all ↗" onAction={() => router.push("/activity")} />
          <Glass className="divide-y divide-fg/[0.06] px-3">
            {s.activity.slice(0, 3).map((a) => (
              <ActivityRow key={a.id} item={a} compact />
            ))}
          </Glass>
        </motion.section>
      </motion.div>
    </Screen>
  );
}

function UpgradeBanner({ id }: { id: StrategyId }) {
  const s = useStore();
  const st = s.strategy(id);
  const left = useCountdown(st.pendingUpgrade?.etaSeconds);
  return (
    <motion.section variants={item}>
      <Glass className="relative overflow-hidden p-4">
        <AssetHalo className="absolute right-4 top-4 light:p-1">
          <Asset name="glass-pyramid" size={60} className="opacity-90" />
        </AssetHalo>
        <div className="flex items-center gap-2 text-[12px] font-medium text-warn">
          <Timer size={14} /> Strategy upgrade in <span className="tabular">{mmss(left)}</span>
        </div>
        <p className="mt-1.5 pr-16 text-[15px] font-semibold">
          {st.name} → {st.pendingUpgrade?.toLabel}
        </p>
        <p className="mt-1 pr-20 text-[12.5px] leading-relaxed text-fg/60">{st.pendingUpgrade?.summary} You can opt out for free until the timelock ends.</p>
        <div className="mt-3 flex gap-2">
          <button onClick={() => s.openStrategy(id)} className="glass rounded-xl px-3.5 py-2 text-[13px] font-medium">
            Details
          </button>
          <button onClick={() => s.optOut(id)} className="rounded-xl bg-fg/90 px-3.5 py-2 text-[13px] font-semibold text-fg-inv">
            Opt out
          </button>
        </div>
      </Glass>
    </motion.section>
  );
}
