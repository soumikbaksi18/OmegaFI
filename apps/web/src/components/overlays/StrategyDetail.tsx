"use client";

import { ArrowRightLeft, BadgeCheck, Cpu, Plus, RefreshCw, Share2, Timer, ArrowUpFromLine } from "lucide-react";
import { PushScreen } from "@/components/ui/overlay";
import { Asset, Glass, Meter, Pill } from "@/components/ui/primitives";
import { RangeChart } from "@/components/charts/RangeChart";
import { num, pct, shortAddr, usd, usdCompact } from "@/lib/format";
import { mmss, useCountdown, useStore } from "@/lib/store";

export function StrategyDetail() {
  const s = useStore();
  const id = s.screen;
  return (
    <PushScreen open={id !== null} onBack={() => s.openStrategy(null)} title={id ? s.strategy(id).name : ""}>
      {id && <Body id={id} />}
    </PushScreen>
  );
}

function Body({ id }: { id: NonNullable<ReturnType<typeof useStore>["screen"]> }) {
  const s = useStore();
  const st = s.strategy(id);
  const pos = s.positions.find((p) => p.strategyId === id);
  const best = Math.max(...s.strategies.map((x) => x.scorecard.feeApr));
  const left = useCountdown(st.pendingUpgrade?.etaSeconds);
  const optedOut = s.optedOut.includes(id);

  const controls = [
    { label: "Deposit", icon: Plus, run: () => s.openSheet({ kind: "deposit", strategyId: id }) },
    {
      label: "Migrate",
      icon: ArrowRightLeft,
      run: () => s.openSheet(pos ? { kind: "migrate", from: id } : { kind: "migrate", to: id }),
    },
    { label: "Rebalance", icon: RefreshCw, run: () => s.toast("Rebalancing is automatic", "Anyone can call rebalance() once price leaves the range, spot ≈ TWAP and the pool has liquidity in range", "info") },
    pos
      ? { label: "Withdraw", icon: ArrowUpFromLine, run: () => s.openSheet({ kind: "withdraw", strategyId: id }) }
      : { label: "Share", icon: Share2, run: () => s.toast("Link copied", "Share this strategy's on-chain scorecard", "info") },
  ];

  return (
    <div className="space-y-5 px-5">
      {/* Hero card */}
      <div
        className="tint-card on-hero relative h-[200px] overflow-hidden rounded-[28px] p-5"
        style={{ "--a0": st.accent[0], "--a1": st.accent[1] } as React.CSSProperties}
      >
        <div className="absolute inset-0 bg-[radial-gradient(80%_60%_at_20%_0%,rgb(255_255_255/0.25),transparent)]" />
        <Asset name={st.asset} size={170} className="absolute -right-6 -top-4 animate-float" />
        <div className="relative flex h-full flex-col justify-between">
          <div className="flex items-center gap-2">
            <Pill tone="neutral" className="bg-black/25 text-fg/85">
              Pool {st.pool.feeTier.toFixed(2)}%
            </Pill>
            {st.ai && (
              <Pill tone="neutral" className="bg-black/25 text-ai">
                <Cpu size={11} /> AI
              </Pill>
            )}
          </div>
          <div>
            <p className="text-[12px] text-fg/70">Fee APR · {st.scorecard.window}, measured on-chain</p>
            <p className="text-[40px] font-semibold leading-none tabular">{pct(st.scorecard.feeApr)}</p>
            {st.scorecard.alpha !== undefined && (
              <p className="mt-1.5 text-[12.5px] text-fg/80">
                {st.scorecard.alpha >= 0 ? "+" : ""}
                {st.scorecard.alpha.toFixed(2)}% vs just holding
              </p>
            )}
            <p className="mt-2 font-mono text-[12px] tracking-wider text-fg/70">{st.policyLabel}</p>
          </div>
        </div>
      </div>

      {/* Controls */}
      <section>
        <h3 className="on-hero mb-3 text-[15px] font-medium">Strategy control</h3>
        <div className="grid grid-cols-4">
          {controls.map((c) => (
            <button key={c.label} onClick={c.run} className="flex flex-col items-center gap-1.5 text-[11.5px] text-fg/70">
              <span className="btn-brand grid size-14 place-items-center rounded-full text-white transition active:scale-95">
                <c.icon size={21} />
              </span>
              {c.label}
            </button>
          ))}
        </div>
      </section>

      {/* Your position / TVL tiles */}
      <div className="grid grid-cols-2 gap-3">
        <Glass className="p-3.5">
          <p className="text-[12px] text-fg/60">Time in range</p>
          <p className="mt-2 text-[20px] font-semibold tabular">
            {st.scorecard.timeInRange}% <span className="text-[13px] font-normal text-fg/40">/ 100</span>
          </p>
          <Meter value={st.scorecard.timeInRange} />
        </Glass>
        <Glass className="p-3.5">
          <p className="text-[12px] text-fg/60">vs best strategy</p>
          <p className="mt-2 text-[20px] font-semibold tabular">
            {pct(st.scorecard.feeApr)} <span className="text-[13px] font-normal text-fg/40">/ {pct(best)}</span>
          </p>
          <Meter value={(st.scorecard.feeApr / best) * 100} />
        </Glass>
      </div>

      {/* Range chart */}
      <Glass className="p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-[14px] font-medium">Price vs range · mWETH</h3>
          <Pill tone={st.scorecard.timeInRange > 80 ? "gain" : "warn"}>{st.scorecard.timeInRange > 80 ? "in range" : "often out"}</Pill>
        </div>
        <RangeChart lower={st.rangeLower} upper={st.rangeUpper} accent={st.accent[0]} />
      </Glass>

      {/* Pending upgrade */}
      {st.pendingUpgrade && (
        <Glass className="border-warn/25 p-4">
          <div className="flex items-center gap-2 text-[12.5px] font-medium text-warn">
            <Timer size={14} /> Upgrade to {st.pendingUpgrade.toLabel} · <span className="tabular">{mmss(left)}</span>
          </div>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg/65">{st.pendingUpgrade.summary}</p>
          <button
            disabled={optedOut || !pos}
            onClick={() => s.optOut(id)}
            className="mt-3 w-full rounded-xl bg-fg/90 py-2.5 text-[13px] font-semibold text-fg-inv disabled:bg-fg/10 disabled:text-fg/50"
          >
            {optedOut ? "You opted out" : pos ? "Opt out for free" : "No position to opt out"}
          </button>
        </Glass>
      )}

      {/* AI rationale */}
      {st.ai && (
        <Glass className="p-4">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-[14px] font-medium">
              <Cpu size={15} className="text-ai" /> Last AI signal
            </h3>
            <span className="text-[11.5px] text-fg/45">{st.ai.lastSignal}</span>
          </div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-fg/65">{st.ai.rationale}</p>
          {st.ai.confidence !== undefined && (
            <div className="mt-3 flex items-center gap-2 text-[11.5px] text-fg/55">
              Confidence
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-fg/10">
                <div className="h-full rounded-full bg-violet-400" style={{ width: `${st.ai.confidence * 100}%` }} />
              </div>
              <span className="tabular">{Math.round(st.ai.confidence * 100)}%</span>
            </div>
          )}
          <p className="mt-3 rounded-xl bg-fg/[0.05] p-2.5 text-[11.5px] leading-relaxed text-fg/55">
            A signed range is applied only if the signature and deadline check out, the range is tick-aligned, at most
            40,000 ticks wide and contains the 30-min TWAP, and spot is within the guard band. The rebalance swap cannot
            trade outside that band.
          </p>
        </Glass>
      )}

      {/* Scorecard */}
      <Glass className="p-4">
        <h3 className="mb-2 flex items-center gap-1.5 text-[14px] font-medium">
          <BadgeCheck size={15} className="text-gain" /> Scorecard
        </h3>
        <dl className="divide-y divide-fg/[0.06] text-[13px]">
          {[
            ["Your position", pos ? `${usd(pos.valueUsd)} · ${num(pos.shares)} sh` : "None"],
            ["Share price", usd(st.sharePrice)],
            ["TVL", usdCompact(st.tvlUsd)],
            ["Volatility (EWMA)", `${st.scorecard.volTicks} ticks / swap`],
            ["Range", `${num(st.rangeLower)} – ${num(st.rangeUpper)}`],
            ["Curator", shortAddr(st.curator)],
            ["Read at block", `#${st.scorecard.block.toLocaleString("en-US")}`],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 py-2.5">
              <dt className="text-fg/50">{k}</dt>
              <dd className="text-right font-medium tabular">{v}</dd>
            </div>
          ))}
        </dl>
      </Glass>
    </div>
  );
}
