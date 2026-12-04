"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { ArrowRight, ArrowRightLeft, BadgeCheck, Bot, Plus, ShieldCheck, Sparkles, Timer, TrendingUp } from "lucide-react";
import { Asset, AssetHalo, BigUsd, Pill } from "@/components/ui/primitives";
import { ActivityRow } from "@/components/screens/Activity";
import { seriesColor } from "@/components/charts/kit";
import { bpsToPct, cn, num, pct, usd, usdCompact } from "@/lib/format";
import { mmss, useCountdown, useStore } from "@/lib/store";
import type { StrategyId } from "@/lib/types";
import { Bar, fadeUp, Panel, StrategyIcon, stagger } from "./ui";

export function Overview() {
  const s = useStore();
  const upgrade = s.strategies.find((x) => x.pendingUpgrade && s.positions.some((p) => p.strategyId === x.id) && !s.optedOut.includes(x.id));
  return (
    <motion.div variants={stagger} initial="initial" animate="animate" className="grid grid-cols-12 gap-6">
      <motion.div variants={fadeUp} className="col-span-12 xl:col-span-8">
        <PortfolioHero />
      </motion.div>
      <motion.div variants={fadeUp} className="col-span-12 xl:col-span-4">
        <ScoutCard />
      </motion.div>

      {upgrade && (
        <motion.div variants={fadeUp} className="col-span-12">
          <UpgradeCard id={upgrade.id} />
        </motion.div>
      )}

      <motion.div variants={fadeUp} className="col-span-12">
        <Positions />
      </motion.div>

      <motion.div variants={fadeUp} className="col-span-12 lg:col-span-6 xl:col-span-4">
        <Market />
      </motion.div>
      <motion.div variants={fadeUp} className="col-span-12 lg:col-span-6 xl:col-span-4">
        <Panel title="Recent activity" sub="Every move, with proof" right={<SeeAll href="/activity" />} className="h-full">
          {s.activity.length ? (
            <div className="divide-y divide-fg/[0.06]">
              {s.activity.slice(0, 4).map((a) => (
                <ActivityRow key={a.id} item={a} compact />
              ))}
            </div>
          ) : (
            <p className="py-8 text-center text-[13px] text-fg/45">No on-chain activity yet.</p>
          )}
        </Panel>
      </motion.div>
      <motion.div variants={fadeUp} className="col-span-12 xl:col-span-4">
        <AutopilotCard />
      </motion.div>
    </motion.div>
  );
}

function SeeAll({ href, label = "View all" }: { href: string; label?: string }) {
  return (
    <Link href={href} className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[13px] font-medium text-accent hover:opacity-80">
      {label} <ArrowRight size={14} />
    </Link>
  );
}

function PortfolioHero() {
  const s = useStore();
  const base = s.totalUsd - s.pnl7dUsd;
  const pnlPct = base > 0 ? (s.pnl7dUsd / base) * 100 : 0;
  const total = s.totalUsd || 1;
  const blended = s.positions.reduce((acc, p) => acc + (p.valueUsd / total) * s.strategy(p.strategyId).scorecard.feeApr, 0);
  return (
    <section className="on-hero relative h-full min-h-[300px] overflow-hidden rounded-[32px] border border-white/15 bg-[linear-gradient(125deg,#2ec2ff_-10%,#1f6bff_30%,#1747d1_58%,#0d2a86_100%)] p-8 shadow-[inset_0_1px_0_rgb(255_255_255/0.35),0_40px_90px_-40px_rgb(31_107_255/0.9)]">
      <div aria-hidden className="absolute inset-0 bg-[radial-gradient(60%_80%_at_0%_0%,rgb(255_255_255/0.25),transparent_60%)]" />
      <div aria-hidden className="absolute -bottom-24 right-10 h-64 w-[520px] rounded-[50%] bg-[radial-gradient(closest-side,rgb(165_232_255/0.45),transparent)] blur-xl" />
      <Asset name="glass-disc" size={300} priority className="absolute -right-6 -top-16 animate-float-slow drop-shadow-[0_30px_50px_rgb(4_10_26/0.5)]" />
      <Asset name="glass-orbit" size={104} className="absolute bottom-6 right-10 animate-float opacity-90 [animation-delay:-2s]" />

      <div className="relative flex h-full flex-col">
        <p className="flex items-center gap-2 text-[13px] font-medium text-white/80">
          {s.mode === "live" ? "Your liquidity · live" : "Your liquidity · demo portfolio"}
        </p>
        <BigUsd value={s.totalUsd} hidden={s.hideBalance} className="mt-2 block text-[64px] font-semibold leading-none text-white [&>span:last-child]:text-white/45" />
        <div className="mt-4 flex flex-wrap items-center gap-2.5 text-[13.5px] text-white/85">
          {s.mode === "live" ? (
            <span>
              {s.positions.length} live position{s.positions.length === 1 ? "" : "s"} · fees compound inside the hook
            </span>
          ) : (
            <>
              <span className="tabular">
                {s.pnl7dUsd >= 0 ? "+" : ""}
                {usd(s.pnl7dUsd)}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[12px] font-semibold tabular">
                <TrendingUp size={12} /> {pct(pnlPct, 2)}
              </span>
              <span className="text-white/60">fees, last 7 days</span>
            </>
          )}
          {s.positions.length > 0 && <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[12px] font-medium tabular">blended {pct(blended)} APR</span>}
        </div>

        <div className="mt-6 flex gap-2.5">
          <button onClick={() => s.openSheet({ kind: "deposit" })} className="flex h-11 items-center gap-2 rounded-2xl bg-white px-5 text-[14px] font-semibold text-[#0d2a86] shadow-[0_10px_30px_-10px_rgb(4_10_26/0.6)] transition hover:bg-white/90 active:scale-[0.98]">
            <Plus size={17} /> Deposit
          </button>
          <button onClick={() => s.openSheet({ kind: "migrate" })} className="flex h-11 items-center gap-2 rounded-2xl bg-white/15 px-5 text-[14px] font-semibold text-white ring-1 ring-white/25 backdrop-blur transition hover:bg-white/25 active:scale-[0.98]">
            <ArrowRightLeft size={16} /> Migrate
          </button>
          <Link href="/autopilot" className="flex h-11 items-center gap-2 rounded-2xl bg-white/15 px-5 text-[14px] font-semibold text-white ring-1 ring-white/25 backdrop-blur transition hover:bg-white/25 active:scale-[0.98]">
            <Bot size={16} /> Autopilot
          </Link>
        </div>

        {/* Allocation */}
        <div className="mt-auto pt-8">
          <div className="flex h-2.5 w-full max-w-[560px] overflow-hidden rounded-full bg-white/15">
            {s.positions.map((p) => (
              <motion.span
                key={p.strategyId}
                initial={{ width: 0 }}
                animate={{ width: `${(p.valueUsd / total) * 100}%` }}
                transition={{ duration: 1, ease: [0.22, 1, 0.36, 1] }}
                className="h-full border-r-2 border-[#1747d1] last:border-r-0"
                style={{ background: seriesColor(p.strategyId) }}
              />
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px] text-white/80">
            {s.positions.map((p) => (
              <span key={p.strategyId} className="flex items-center gap-1.5">
                <span className="size-2 rounded-full ring-1 ring-white/50" style={{ background: seriesColor(p.strategyId) }} />
                {s.strategy(p.strategyId).name}
                <span className="font-semibold tabular text-white">{Math.round((p.valueUsd / total) * 100)}%</span>
              </span>
            ))}
            {!s.positions.length && <span>No positions yet. Deposit to start earning.</span>}
          </div>
        </div>
      </div>
    </section>
  );
}

function ScoutCard() {
  const s = useStore();
  const rec = s.recommendations[0];
  if (!rec)
    return (
      <Panel className="h-full" bodyClassName="flex h-full flex-col items-center justify-center p-8 text-center">
        <AssetHalo>
          <Asset name="glass-pyramid" size={120} className="animate-float" />
        </AssetHalo>
        <BadgeCheck className="mt-3 text-gain" size={26} />
        <p className="mt-2 text-[17px] font-semibold">You&apos;re in the best-scoring strategies</p>
        <p className="mt-1 text-[13px] leading-relaxed text-fg/55">Scout re-reads the on-chain scores every block and will flag a better home here.</p>
      </Panel>
    );
  const from = s.strategy(rec.from);
  const to = s.strategy(rec.to);
  return (
    <div className="relative h-full overflow-hidden rounded-[32px] p-[1px] [background:linear-gradient(135deg,rgb(111_214_255/0.85),rgb(31_107_255/0.2)_40%,rgb(139_92_246/0.7))]">
      <div className="on-hero relative flex h-full flex-col overflow-hidden rounded-[31px] bg-surface p-7 light:bg-[linear-gradient(135deg,#3a80f6,#1f5ee8_55%,#3b2fd0)]">
        <div aria-hidden className="absolute -right-10 -top-10 size-56 rounded-full bg-brand-500/25 blur-3xl" />
        <Asset name="glass-eye" size={130} className="absolute -right-4 -top-2 animate-float opacity-90" />
        <div className="relative flex items-center gap-1.5 text-[12.5px] font-medium text-accent">
          <Sparkles size={14} /> Scout found a better home
        </div>
        <div className="relative mt-4 flex items-center gap-3">
          <StrategyIcon s={from} size={46} />
          <ArrowRight size={18} className="text-fg/45" />
          <StrategyIcon s={to} size={46} />
        </div>
        <p className="relative mt-4 text-[21px] font-semibold leading-snug tracking-tight">
          Move {from.name} → {to.name}
        </p>
        <p className="relative mt-2 text-[13px] leading-relaxed text-fg/60">{rec.reason}</p>
        <div className="relative mt-5 grid grid-cols-2 gap-2">
          <div className="rounded-2xl bg-fg/[0.06] px-3 py-2.5">
            <p className="text-[11px] text-fg/50">Fee APR</p>
            <p className="text-[14px] font-semibold tabular">
              {pct(from.scorecard.feeApr)} → <span className="text-gain">{pct(to.scorecard.feeApr)}</span>
            </p>
          </div>
          <div className="rounded-2xl bg-fg/[0.06] px-3 py-2.5">
            <p className="text-[11px] text-fg/50">Time in range</p>
            <p className="text-[14px] font-semibold tabular">
              {from.scorecard.timeInRange}% → {to.scorecard.timeInRange}%
            </p>
          </div>
        </div>
        <div className="relative mt-auto flex items-center justify-between pt-6">
          <Pill tone="gain" className="px-2.5 py-1 text-[12.5px]">
            est. +{bpsToPct(rec.expectedGainBps)} APR
          </Pill>
          <button onClick={() => s.openSheet({ kind: "migrate", from: rec.from, to: rec.to })} className="btn-brand rounded-2xl px-5 py-2.5 text-[13.5px] font-semibold transition active:scale-[0.98]">
            Review move
          </button>
        </div>
      </div>
    </div>
  );
}

function Positions() {
  const s = useStore();
  return (
    <Panel
      title="Your positions"
      sub="ERC-6909 shares in CuratorHook · click a row for the full scorecard"
      right={
        <button onClick={() => s.openSheet({ kind: "deposit" })} className="flex items-center gap-1 text-[13px] font-medium text-accent hover:opacity-80">
          <Plus size={14} /> Add position
        </button>
      }
      bodyClassName="px-3 pb-3 pt-2"
    >
      {!s.positions.length ? (
        <button
          onClick={() => s.openSheet({ kind: "deposit" })}
          className="m-3 grid h-32 w-[calc(100%-24px)] place-items-center rounded-[22px] border border-dashed border-fg/20 text-[14px] text-fg/55 transition hover:border-fg/35 hover:text-fg/80"
        >
          {s.mode === "live" && s.sync === "loading" ? "Reading your positions…" : "No positions yet · deposit into a strategy"}
        </button>
      ) : (
        <table className="w-full whitespace-nowrap text-left text-[13.5px]">
          <thead>
            <tr className="text-[11.5px] font-medium uppercase tracking-wider text-fg/40">
              <th className="px-3 py-2 font-medium">Strategy</th>
              <th className="px-3 py-2 text-right font-medium">Value</th>
              <th className="px-3 py-2 text-right font-medium">Shares</th>
              <th className="px-3 py-2 text-right font-medium">Fee APR</th>
              <th className="w-[180px] px-3 py-2 font-medium">Time in range</th>
              <th className="px-3 py-2 font-medium">Range (USDC)</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {s.positions.map((p) => {
              const st = s.strategy(p.strategyId);
              return (
                <tr key={p.strategyId} onClick={() => s.openStrategy(p.strategyId)} className="group cursor-pointer">
                  <td className="rounded-l-2xl px-3 py-3 group-hover:bg-fg/[0.04]">
                    <div className="flex items-center gap-3">
                      <StrategyIcon s={st} size={42} />
                      <div>
                        <p className="font-semibold">{st.name}</p>
                        <p className="text-[12px] text-fg/45">
                          Pool {st.pool.feeTier.toFixed(2)}% · {st.policy === "AgentSignal" ? "AI signed" : st.policy === "Volatility" ? "volatility" : "static"}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right group-hover:bg-fg/[0.04]">
                    <p className="font-semibold tabular">{s.hideBalance ? "$••••" : usd(p.valueUsd)}</p>
                    {s.mode !== "live" && (
                      <p className={cn("text-[12px] tabular", p.pnl7dUsd >= 0 ? "text-gain" : "text-loss")}>
                        {p.pnl7dUsd >= 0 ? "+" : ""}
                        {usd(p.pnl7dUsd)} 7d
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right tabular text-fg/75 group-hover:bg-fg/[0.04]">{num(p.shares)}</td>
                  <td className="px-3 py-3 text-right font-semibold tabular group-hover:bg-fg/[0.04]">{pct(st.scorecard.feeApr)}</td>
                  <td className="px-3 py-3 group-hover:bg-fg/[0.04]">
                    <div className="flex items-center gap-2">
                      <Bar value={st.scorecard.timeInRange} color={seriesColor(st.id)} className="w-28 shrink-0" />
                      <span className="w-9 text-right text-[12px] tabular text-fg/60">{st.scorecard.timeInRange}%</span>
                    </div>
                  </td>
                  <td className="px-3 py-3 tabular text-fg/70 group-hover:bg-fg/[0.04]">
                    {num(st.rangeLower)} – {num(st.rangeUpper)}
                  </td>
                  <td className="rounded-r-2xl px-3 py-3 text-right group-hover:bg-fg/[0.04]">
                    <div className="flex justify-end gap-1.5 opacity-70 transition group-hover:opacity-100">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          s.openSheet({ kind: "deposit", strategyId: st.id });
                        }}
                        className="rounded-xl bg-fg/[0.07] px-3 py-1.5 text-[12.5px] font-medium hover:bg-fg/[0.12]"
                      >
                        Add
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          s.openSheet({ kind: "migrate", from: st.id });
                        }}
                        className="rounded-xl bg-brand-600/25 px-3 py-1.5 text-[12.5px] font-medium text-accent hover:bg-brand-600/35"
                      >
                        Migrate
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          s.openSheet({ kind: "withdraw", strategyId: st.id });
                        }}
                        className="rounded-xl bg-fg/[0.07] px-3 py-1.5 text-[12.5px] font-medium hover:bg-fg/[0.12]"
                      >
                        Withdraw
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

function Market() {
  const s = useStore();
  const pools = (["A", "B"] as const).map((id) => {
    const st = s.strategies.find((x) => x.pool.id === id)!;
    const tvl = s.strategies.filter((x) => x.pool.id === id).reduce((a, x) => a + x.tvlUsd, 0);
    return { id, fee: st.pool.feeTier, tvl, guard: s.guard?.[id] };
  });
  return (
    <Panel title="Market" sub="mWETH / mUSDC · v4 pools with the CuratorHook" className="h-full">
      <div className="flex items-end justify-between">
        <div>
          <p className="text-[12px] text-fg/50">mWETH price</p>
          <p className="mt-0.5 text-[30px] font-semibold leading-none tracking-tight tabular">{usd(s.ethUsd)}</p>
        </div>
        <span className="flex items-center gap-1.5 rounded-full bg-gain/12 px-2.5 py-1 text-[12px] font-medium text-gain">
          <ShieldCheck size={13} /> 30-min TWAP guard
        </span>
      </div>
      <div className="mt-5 space-y-3">
        {pools.map((p) => {
          const dev = p.guard ? (p.guard.deviation / p.guard.max) * 100 : 6;
          return (
            <div key={p.id} className="rounded-2xl bg-fg/[0.045] p-3.5">
              <div className="flex items-center justify-between text-[13px]">
                <span className="font-medium">
                  Pool {p.id} · {p.fee.toFixed(2)}%
                </span>
                <span className="text-fg/55 tabular">TVL {usdCompact(p.tvl)}</span>
              </div>
              <div className="mt-2.5 flex items-center gap-2.5">
                <Bar value={Math.max(3, dev)} color={p.guard && !p.guard.ok ? "var(--warn)" : "var(--gain)"} className="flex-1" />
                <span className={cn("text-[12px] tabular", p.guard && !p.guard.ok ? "text-warn" : "text-fg/60")}>
                  {p.guard ? `${p.guard.deviation} / ${p.guard.max} ticks` : "near TWAP"}
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[11.5px] leading-relaxed text-fg/40">Migrations and rebalances revert while spot is too far from the hook&apos;s own TWAP.</p>
    </Panel>
  );
}

function UpgradeCard({ id }: { id: StrategyId }) {
  const s = useStore();
  const st = s.strategy(id);
  const left = useCountdown(st.pendingUpgrade?.etaSeconds);
  return (
    <Panel bodyClassName="relative flex items-center gap-5 overflow-hidden px-6 py-4">
      <AssetHalo className="shrink-0 light:p-1">
        <Asset name="glass-pyramid" size={56} className="opacity-90" />
      </AssetHalo>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[12.5px] font-medium text-warn">
          <Timer size={14} /> Strategy upgrade in <span className="tabular">{mmss(left)}</span>
        </div>
        <p className="mt-0.5 text-[15px] font-semibold">
          {st.name} → {st.pendingUpgrade?.toLabel}
        </p>
        <p className="truncate text-[12.5px] text-fg/55">{st.pendingUpgrade?.summary} Opt out for free until the timelock ends.</p>
      </div>
      <div className="flex shrink-0 gap-2">
        <button onClick={() => s.openStrategy(id)} className="rounded-xl bg-fg/[0.07] px-4 py-2 text-[13px] font-medium hover:bg-fg/[0.12]">
          Details
        </button>
        <button onClick={() => s.optOut(id)} className="rounded-xl bg-fg/90 px-4 py-2 text-[13px] font-semibold text-fg-inv">
          Opt out
        </button>
      </div>
    </Panel>
  );
}

function AutopilotCard() {
  const s = useStore();
  const a = s.autoFollow;
  const rows = [
    ["Move when another strategy beats mine by", `${(a.minImprovementBps / 100).toFixed(2)}% APR`],
    ["Max slippage", `${(a.maxSlippageBps / 100).toFixed(2)}%`],
    ["At most one move every", a.cooldownHours >= 24 ? `${a.cooldownHours / 24}d` : `${a.cooldownHours}h`],
    ["Allowed strategies", `${a.allowed.length} of ${s.strategies.length}`],
  ];
  return (
    <Panel title="Autopilot" sub="Rules stored on-chain, enforced by the hook" right={<SeeAll href="/autopilot" label="Edit rules" />} className="h-full">
      <div className="relative overflow-hidden rounded-[22px] bg-[linear-gradient(140deg,#2ec2ff_-30%,#1f6bff_40%,#0d2a86)] p-4 ring-1 ring-white/15">
        <Asset name="glass-ribbon" size={110} className={cn("absolute -right-4 -top-5 transition duration-700", a.enabled ? "rotate-12" : "opacity-60")} />
        <div className="on-hero relative">
          <p className="text-[11.5px] font-medium uppercase tracking-wider text-white/75">Auto-follow</p>
          <p className="mt-1 max-w-[180px] text-[17px] font-semibold leading-snug text-white">{a.enabled ? "Following the best strategy" : "Moves only when you say"}</p>
          <span className={cn("mt-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold", a.enabled ? "bg-white text-[#0d2a86]" : "bg-white/15 text-white")}>
            <span className={cn("size-1.5 rounded-full", a.enabled ? "bg-gain" : "bg-white/50")} /> {a.enabled ? "On" : "Off"}
          </span>
        </div>
      </div>
      <dl className="mt-4 divide-y divide-fg/[0.06] text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 py-2.5">
            <dt className="text-fg/50">{k}</dt>
            <dd className="font-semibold tabular">{v}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}
