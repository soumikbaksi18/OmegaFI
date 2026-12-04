"use client";

import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { CircleCheck } from "lucide-react";
import { Sheet, TxLink, TxSteps, useTxSteps } from "@/components/ui/overlay";
import { Asset, AssetHalo, Chip, PrimaryButton } from "@/components/ui/primitives";
import { num, usd } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { StrategyId } from "@/lib/types";

const DEMO_STEPS = ["Simulate deposit", "Approve mWETH & mUSDC", "Deposit · mint ERC-6909 shares"];
const LIVE_STEPS = ["Get test tokens (public mint)", "Approve mWETH & mUSDC", "Deposit · mint ERC-6909 shares"];

export function DepositSheet() {
  const s = useStore();
  const open = s.sheet?.kind === "deposit";
  return (
    <Sheet open={open} onClose={() => s.openSheet(null)} title="Deposit">
      {open && <Body initial={s.sheet?.kind === "deposit" ? s.sheet.strategyId : undefined} />}
    </Sheet>
  );
}

function Body({ initial }: { initial?: StrategyId }) {
  const s = useStore();
  const [id, setId] = useState<StrategyId>(initial ?? "adaptive");
  const [amount, setAmount] = useState("1000");
  const live = s.mode === "live";
  const STEPS = live ? LIVE_STEPS : DEMO_STEPS;
  const tx = useTxSteps(STEPS, 850, live);
  const committed = useRef(false);
  const [minted, setMinted] = useState<number | null>(null);
  const [hash, setHash] = useState<string | undefined>();
  const st = s.strategy(id);
  const value = Number(amount) || 0;
  const quote = s.quoteDeposit(id, value);

  // demo: commit once the timed steps finish
  useEffect(() => {
    if (!live && tx.done && !committed.current) {
      committed.current = true;
      s.deposit(id, value).then((r) => setMinted(r.shares));
    }
  }, [live, tx.done, id, value, s]);

  const start = async () => {
    if (!live) return tx.start();
    tx.set(0);
    try {
      const r = await s.deposit(id, value, tx.set);
      setMinted(r.shares);
      setHash(r.hash);
      tx.set(STEPS.length);
    } catch {
      tx.reset(); // the store already showed the error
    }
  };

  if (tx.done)
    return (
      <div className="flex flex-col items-center py-4 text-center">
        <motion.div initial={{ scale: 0.5, rotate: -30, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ type: "spring", stiffness: 180, damping: 14 }}>
          <AssetHalo>
            <Asset name={st.asset} size={130} className="animate-float" />
          </AssetHalo>
        </motion.div>
        <CircleCheck className="mt-2 text-gain" size={28} />
        <p className="mt-2 text-[18px] font-semibold">You&apos;re in {st.name}</p>
        <p className="mt-1 text-[13px] text-fg/60">
          {usd(value)} deposited · {num(minted ?? quote.shares)} shares minted
        </p>
        <TxLink hash={hash} className="mt-3 block" />
        <PrimaryButton className="mt-6" onClick={() => s.openSheet(null)}>
          Done
        </PrimaryButton>
      </div>
    );

  return (
    <div className="space-y-5">
      <div>
        <p className="mb-2 text-[12px] text-fg/50">Strategy</p>
        <div className="no-scrollbar -mx-5 flex gap-2 overflow-x-auto px-5">
          {s.strategies.map((x) => (
            <Chip key={x.id} active={x.id === id} onClick={() => setId(x.id)}>
              {x.name} · {x.scorecard.feeApr}%
            </Chip>
          ))}
        </div>
      </div>

      <div className="rounded-3xl bg-fg/[0.05] p-4">
        <p className="text-[12px] text-fg/50">Amount (USD)</p>
        <div className="mt-1 flex items-center">
          <span className="text-[34px] font-semibold text-fg/40">$</span>
          <input
            inputMode="decimal"
            aria-label="Amount in USD"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
            className="w-full bg-transparent text-[34px] font-semibold tabular outline-none"
          />
        </div>
        <div className="mt-2 flex gap-2">
          {[500, 1000, 5000].map((v) => (
            <button key={v} onClick={() => setAmount(String(v))} className="rounded-lg bg-fg/[0.07] px-2.5 py-1 text-[12px] text-fg/75 hover:bg-fg/12">
              ${num(v)}
            </button>
          ))}
        </div>
      </div>

      <dl className="space-y-2 text-[13px]">
        {[
          ["You send", `${quote.weth.toFixed(4)} mWETH + ${num(quote.usdc)} mUSDC`],
          ["Shares minted", `≈ ${num(quote.shares)}`],
          ["Range", `${num(st.rangeLower)} – ${num(st.rangeUpper)}`],
          ["Pricing", "pro-rata to holdings · no swap"],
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
        <PrimaryButton disabled={value <= 0 || (live && s.sync !== "ready")} onClick={start}>
          {live && s.sync !== "ready" ? "Loading chain data…" : <>Approve &amp; deposit</>}
        </PrimaryButton>
      )}
    </div>
  );
}
