"use client";

import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, CircleCheck, Zap } from "lucide-react";
import { Sheet, TxSteps, useTxSteps } from "@/components/ui/overlay";
import { Asset, AssetHalo, Chip, PrimaryButton } from "@/components/ui/primitives";
import { cn, num, pct, usd } from "@/lib/format";
import { useStore } from "@/lib/store";
import { MIN_MIGRATE_SLIPPAGE_BPS } from "@/lib/live/write";
import type { StrategyId } from "@/lib/types";

const STEPS = ["Simulate migrate (eth_call)", "Sign one transaction", "unlock() → remove · add · settle net", "Mint shares in the new strategy"];
const FRACTIONS = [0.25, 0.5, 0.75, 1];

export function MigrateSheet() {
  const s = useStore();
  const sheet = s.sheet?.kind === "migrate" ? s.sheet : null;
  return (
    <Sheet open={!!sheet} onClose={() => s.openSheet(null)} title="Migrate">
      {sheet && <Body from={sheet.from} to={sheet.to} />}
    </Sheet>
  );
}

function Body(props: { from?: StrategyId; to?: StrategyId }) {
  const s = useStore();
  const owned = s.positions.map((p) => p.strategyId);
  const [from, setFrom] = useState<StrategyId | undefined>(props.from ?? s.recommendations[0]?.from ?? owned[0]);
  const [to, setTo] = useState<StrategyId>(props.to ?? s.recommendations[0]?.to ?? "adaptive");
  const [fraction, setFraction] = useState(1);
  const live = s.mode === "live";
  const tx = useTxSteps(STEPS, 800, live);
  const committed = useRef(false);
  const [receipt, setReceipt] = useState<{ moved: number; shares: number } | null>(null);

  const pos = s.positions.find((p) => p.strategyId === from);
  const src = from ? s.strategy(from) : undefined;
  const dst = s.strategy(to);
  const moved = (pos?.valueUsd ?? 0) * fraction;
  // live migrations compare value across two pools, so the store never quotes tighter than 1.5%
  const slipBps = live ? Math.max(s.autoFollow.maxSlippageBps, MIN_MIGRATE_SLIPPAGE_BPS) : s.autoFollow.maxSlippageBps;
  const sharesOut = (live ? moved : moved * (1 - 0.0004)) / dst.sharePrice;
  // live: the hook refuses to move liquidity while either pool's spot is too far from its TWAP
  const guards = s.guard && src ? [s.guard[src.pool.id], s.guard[dst.pool.id]] : null;
  const guardOk = !guards || guards.every((g) => g.ok);
  const guardText = guards
    ? `${guards.map((g) => `${g.deviation}`).join(" / ")} ticks from TWAP (max ${guards[0].max}) ${guardOk ? "✓" : "✗"}`
    : "both pools near the 30-min TWAP ✓";
  const gain = src ? dst.scorecard.feeApr - src.scorecard.feeApr : 0;
  const samePool = src?.pool.id === dst.pool.id;

  // demo: commit once the timed steps finish
  useEffect(() => {
    if (!live && tx.done && !committed.current && from) {
      committed.current = true;
      s.migrate(from, to, fraction);
    }
  }, [live, tx.done, from, to, fraction, s]);

  const start = async () => {
    if (!from) return;
    setReceipt({ moved, shares: sharesOut });
    if (!live) return tx.start();
    tx.set(0);
    try {
      const r = await s.migrate(from, to, fraction, tx.set);
      setReceipt({ moved, shares: r.shares });
      tx.set(STEPS.length);
    } catch {
      tx.reset();
    }
  };

  if (!owned.length)
    return <p className="py-8 text-center text-[13px] text-fg/60">Deposit into a strategy first. There is nothing to migrate yet.</p>;

  if (tx.done && receipt)
    return (
      <div className="flex flex-col items-center py-3 text-center">
        <motion.div initial={{ scale: 0.4, rotate: -90 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 140, damping: 12 }}>
          <AssetHalo>
            <Asset name="glass-ribbon" size={150} className="animate-float" />
          </AssetHalo>
        </motion.div>
        <CircleCheck className="mt-1 text-gain" size={28} />
        <p className="mt-2 text-[18px] font-semibold">Moved to {dst.name}</p>
        <p className="mt-1 text-[13px] text-fg/60">
          {usd(receipt.moved)} · {num(receipt.shares)} new shares · one transaction
        </p>
        <div className="mt-4 w-full rounded-2xl border border-gain/25 bg-gain/10 p-3 text-[12.5px] text-gain">
          Net ERC-20 transfer: 0. Liquidity moved inside the PoolManager.
        </div>
        <PrimaryButton className="mt-5" onClick={() => s.openSheet(null)}>
          Done
        </PrimaryButton>
      </div>
    );

  const busy = tx.active !== null;

  return (
    <div className="space-y-4">
      {/* From */}
      <div className={cn("rounded-3xl bg-fg/[0.05] p-4", busy && "pointer-events-none opacity-60")}>
        <p className="text-[12px] text-fg/50">From</p>
        <div className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4">
          {owned.map((id) => (
            <Chip
              key={id}
              active={id === from}
              onClick={() => {
                setFrom(id);
                if (id === to) setTo(s.strategies.find((x) => x.id !== id)!.id);
              }}
            >
              {s.strategy(id).name}
            </Chip>
          ))}
        </div>
        {src && (
          <div className="mt-3 flex items-center gap-3">
            <span className="grid size-12 place-items-center rounded-2xl bg-ink-900">
              <Asset name={src.asset} size={44} />
            </span>
            <div className="flex-1">
              <p className="text-[20px] font-semibold tabular">{usd(moved)}</p>
              <p className="text-[12px] text-fg/50">
                of {usd(pos?.valueUsd ?? 0)} · {pct(src.scorecard.feeApr)} APR
              </p>
            </div>
          </div>
        )}
        <div className="mt-3 grid grid-cols-4 gap-2">
          {FRACTIONS.map((f) => (
            <button
              key={f}
              onClick={() => setFraction(f)}
              className={cn("rounded-xl py-1.5 text-[12.5px] font-medium", fraction === f ? "bg-fg text-fg-inv" : "bg-fg/[0.07] text-fg/70")}
            >
              {f === 1 ? "Max" : `${f * 100}%`}
            </button>
          ))}
        </div>
      </div>

      <div className="relative -my-2 flex justify-center">
        <span className="btn-brand z-10 grid size-10 place-items-center rounded-2xl">
          <ArrowDown size={18} />
        </span>
      </div>

      {/* To */}
      <div className={cn("rounded-3xl bg-fg/[0.05] p-4", busy && "pointer-events-none opacity-60")}>
        <p className="text-[12px] text-fg/50">To</p>
        <div className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4">
          {s.strategies.filter((x) => x.id !== from).map((x) => (
            <Chip key={x.id} active={x.id === to} onClick={() => setTo(x.id)}>
              {x.name}
            </Chip>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-3">
          <span className="grid size-12 place-items-center rounded-2xl bg-ink-900">
            <Asset name={dst.asset} size={44} />
          </span>
          <div className="flex-1">
            <p className="text-[20px] font-semibold tabular">{num(sharesOut)} shares</p>
            <p className="text-[12px] text-fg/50">
              {pct(dst.scorecard.feeApr)} APR ·{" "}
              <span className={gain >= 0 ? "text-gain" : "text-loss"}>
                {gain >= 0 ? "+" : ""}
                {gain.toFixed(1)}%
              </span>
            </p>
          </div>
        </div>
      </div>

      <div className="flex items-start gap-2.5 rounded-2xl border border-brand-400/25 bg-brand-500/10 p-3 text-[12.5px] leading-relaxed text-accent">
        <Zap size={16} className="mt-0.5 shrink-0 text-accent" />
        <span>
          <b>Net ERC-20 transfer: 0.</b> Remove, add and settle all happen in one <span className="font-mono">unlock()</span>
          {samePool ? " in the same pool." : ", across both pools, through flash accounting."} Your tokens never leave the PoolManager.
        </span>
      </div>

      <dl className="space-y-1.5 text-[12.5px]">
        {[
          ["Max slippage", `${(slipBps / 100).toFixed(2)}%`],
          ["Min shares out", num(sharesOut * (1 - slipBps / 10_000))],
          ["Price check", guardText],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between">
            <dt className="text-fg/50">{k}</dt>
            <dd className="font-medium tabular">{v}</dd>
          </div>
        ))}
      </dl>

      {busy ? (
        <div className="rounded-3xl bg-fg/[0.04] p-4">
          <TxSteps steps={STEPS} active={tx.active!} />
        </div>
      ) : (
        <PrimaryButton disabled={!from || moved <= 0 || !guardOk || (live && s.sync !== "ready")} onClick={start}>
          {guardOk ? "Migrate in one transaction" : "Price too far from TWAP · try later"}
        </PrimaryButton>
      )}
    </div>
  );
}
