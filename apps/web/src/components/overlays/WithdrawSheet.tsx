"use client";

import { useEffect, useRef, useState } from "react";
import { CircleCheck } from "lucide-react";
import { Sheet, TxLink, TxSteps, useTxSteps } from "@/components/ui/overlay";
import { Asset, Chip, PrimaryButton } from "@/components/ui/primitives";
import { cn, num, usd } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { StrategyId } from "@/lib/types";

const STEPS = ["Quote from the vault (eth_call)", "Sign one transaction", "Burn shares · tokens to your wallet"];
const FRACTIONS = [0.25, 0.5, 0.75, 1];

export function WithdrawSheet() {
  const s = useStore();
  const open = s.sheet?.kind === "withdraw";
  return (
    <Sheet open={open} onClose={() => s.openSheet(null)} title="Withdraw">
      {open && <Body initial={s.sheet?.kind === "withdraw" ? s.sheet.strategyId : undefined} />}
    </Sheet>
  );
}

function Body({ initial }: { initial?: StrategyId }) {
  const s = useStore();
  const owned = s.positions.map((p) => p.strategyId);
  const [id, setId] = useState<StrategyId | undefined>(initial && owned.includes(initial) ? initial : owned[0]);
  const [fraction, setFraction] = useState(1);
  const live = s.mode === "live";
  const tx = useTxSteps(STEPS, 800, live);
  const committed = useRef(false);
  const [quote, setQuote] = useState<{ weth: number; usdc: number } | null>(null);
  const [receipt, setReceipt] = useState<{ weth: number; usdc: number; forfeitedUsd: number; hash?: string } | null>(null);

  const pos = s.positions.find((p) => p.strategyId === id);
  const st = id ? s.strategy(id) : undefined;
  const out = (pos?.valueUsd ?? 0) * fraction;
  const { quoteWithdraw, withdraw } = s;

  // live: ask the vault what this withdrawal pays right now (it already takes off any fees still vesting)
  useEffect(() => {
    let stale = false;
    if (!id || !pos) return;
    quoteWithdraw(id, fraction)
      .then((q) => !stale && setQuote(q))
      .catch(() => !stale && setQuote(null));
    return () => {
      stale = true;
    };
  }, [id, fraction, pos, quoteWithdraw]);

  // demo: commit once the timed steps finish
  useEffect(() => {
    if (!live && tx.done && !committed.current && id) {
      committed.current = true;
      withdraw(id, fraction).then(setReceipt);
    }
  }, [live, tx.done, id, fraction, withdraw]);

  const start = async () => {
    if (!id) return;
    if (!live) return tx.start();
    tx.set(0);
    try {
      setReceipt(await withdraw(id, fraction, tx.set));
      tx.set(STEPS.length);
    } catch {
      tx.reset(); // the store already showed the error
    }
  };

  if (!st || !pos)
    return <p className="py-8 text-center text-[13.5px] text-fg/60">You have no position to withdraw. Deposit into a strategy first.</p>;

  if (tx.done)
    return (
      <div className="flex flex-col items-center py-4 text-center">
        <Asset name={st.asset} size={110} />
        <CircleCheck className="mt-2 text-gain" size={28} />
        <p className="mt-2 text-[18px] font-semibold">Back in your wallet</p>
        <p className="mt-1 text-[13px] text-fg/60">
          {receipt ? `${receipt.weth.toFixed(4)} mWETH + ${num(receipt.usdc)} mUSDC` : usd(out)} from {st.name}
        </p>
        {receipt && receipt.forfeitedUsd > 0.005 && (
          <p className="mt-2 max-w-[280px] text-[12px] text-fg/50">
            {usd(receipt.forfeitedUsd)} of fees were still vesting and stayed with the LPs who remain.
          </p>
        )}
        <TxLink hash={receipt?.hash} className="mt-3 block" />
        <PrimaryButton className="mt-6" onClick={() => s.openSheet(null)}>
          Done
        </PrimaryButton>
      </div>
    );

  return (
    <div className="space-y-5">
      <div>
        <p className="mb-2 text-[12px] text-fg/50">From</p>
        <div className="no-scrollbar -mx-5 flex gap-2 overflow-x-auto px-5">
          {owned.map((x) => (
            <Chip key={x} active={x === id} onClick={() => setId(x)}>
              {s.strategy(x).name}
            </Chip>
          ))}
        </div>
      </div>

      <div className="rounded-3xl bg-fg/[0.05] p-4">
        <p className="text-[12px] text-fg/50">Amount</p>
        <p className="mt-1 text-[34px] font-semibold tabular">{usd(out)}</p>
        <p className="text-[12px] text-fg/50">of {usd(pos.valueUsd)} in {st.name}</p>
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

      <dl className="space-y-2 text-[13px]">
        {[
          ["You receive", quote ? `${quote.weth.toFixed(4)} mWETH + ${num(quote.usdc)} mUSDC` : live ? "…" : `≈ ${usd(out)} in mWETH + mUSDC`],
          ["Pricing", "pro-rata to holdings · no swap"],
          ["Fee vesting", "fees unlock over 7 days · principal is always yours"],
          ["Price guard", "withdrawals are never paused"],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-fg/50">{k}</dt>
            <dd className="text-right font-medium tabular">{v}</dd>
          </div>
        ))}
      </dl>

      {tx.active !== null ? (
        <div className="rounded-3xl bg-fg/[0.04] p-4">
          <TxSteps steps={STEPS} active={tx.active} />
        </div>
      ) : (
        <PrimaryButton disabled={out <= 0 || (live && s.sync !== "ready")} onClick={start}>
          {live && s.sync !== "ready" ? "Loading chain data…" : "Withdraw"}
        </PrimaryButton>
      )}
    </div>
  );
}
