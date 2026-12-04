import type { Metadata } from "next";
import { C, Callout, DocArticle, DocHeader, Section, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: "Core concepts" };

export default function Page() {
  return (
    <DocArticle href="/docs/concepts">
      <DocHeader eyebrow="Using OmegaFI" title="Core concepts" lead="The ideas that make OmegaFI different from a single-manager vault." />

      <Section id="proof-of-alpha" title="Proof of Alpha">
        <p>
          Most products show fee APR. A strategy can earn high fees and still lose money as prices move. OmegaFI compares each strategy against{" "}
          <strong>simply holding the same tokens</strong>, and ranks them on that.
        </p>
        <AlphaEquation />
        <p>
          The <C>CuratorAutopilot</C> writes scorecard checkpoints on a timer. Scores are built from the position as it stands at the TWAP, so the spot price
          at checkpoint time does not enter them. Performance is always measured from the last priced snapshot, so an unpriced checkpoint cannot drop a loss.
        </p>
      </Section>

      <Section id="free-switching" title="Free switching">
        <p>
          Because every strategy lives inside one shared layer, moving between them costs almost nothing. Bad strategies lose their LPs quickly, and good ones
          attract them. That is what makes the competition real.
        </p>
        <p>
          A migration runs inside one v4 <C>unlock</C>. Balances are settled once at the end, which is why migrating moves no tokens. Every pool lives in the
          singleton PoolManager, so even moving between pools of the same pair (0.30% to 0.05%) is one transaction.
        </p>
        <Callout title="Migration is not a free swap">
          A bundle that matches the destination’s token mix moves free. The part that doesn’t is priced at the worse of the current price and the TWAP, and
          pays the pool fee to the LPs already there. A deposit, migrate, withdraw round trip always loses to swapping in the pool.
        </Callout>
      </Section>

      <Section id="volume-map" title="The volume map">
        <p>
          The hook sees every swap, so it records how much traded in each price band over the last 24 to 48 hours. This is data only a hook can produce, and
          any manager can read it.
        </p>
        <p>
          OmegaFI’s own <strong>Volume Seeker</strong> strategy combines it with the pool’s liquidity in each band and places its range where trading per unit
          of liquidity has been highest. That is often not simply where volume is highest, because a crowded band splits its fees among more liquidity.
        </p>
        <p>
          With the SDK: <C>omega.volumeMap(poolId, firstBand, count)</C>. A band <C>b</C> covers ticks <C>[b * tickSpacing, (b + 1) * tickSpacing)</C>.
        </p>
      </Section>

      <Section id="scout-sleeve" title="Scout sleeve">
        <p>
          A strategy can say, before it takes any LPs, that it may place up to <strong>20%</strong> of its funds in another listed strategy of the same pair,
          typically in the pool with the other fee tier, when that is where the fees are. LPs opt in by choosing such a strategy.
        </p>
        <ul>
          <li>Sending the slice out is a migration like any LP’s: no tokens move, and both pools must pass the price guard.</li>
          <li>It comes back when its manager calls it, and anyone can bring it back once it has been out for the strategy’s time limit or has lost more than its stop-loss.</li>
          <li>A manager can recall a sleeve only after it has been out for one cooldown (4 hours). One sleeve at a time, never nested.</li>
          <li>LPs can deposit and withdraw the whole time; their part of the slice goes in and comes out with them.</li>
        </ul>
      </Section>

      <Section id="dynamic-fees" title="Dynamic fees">
        <p>
          In a pool created with a dynamic fee, the hook sets the swap fee from the volatility it measures: <strong>0.05%</strong> when the market is calm,
          rising to at most <strong>1%</strong> when it is moving, which is when LPs lose most to arbitrage. It uses <C>updateDynamicLPFee</C> from{" "}
          <C>afterSwap</C>, without needing a <C>beforeSwap</C> callback.
        </p>
        <p>Volatility is sampled at most once a minute, from the price move since the last sample, so dust trades can’t reset it.</p>
      </Section>

      <Section id="comparison" title="How OmegaFI compares">
        <Table
          head={["", "Arrakis / Gamma", "OmegaFI"]}
          rows={[
            ["Who manages", "One company", "Many managers competing"],
            ["Strategy logic", "Private, off-chain", "Private (signal) or public (rule), the manager’s choice"],
            ["Performance numbers", "Reported by the manager", "Measured on-chain, versus just holding"],
            ["Switching managers", "Withdraw everything and redeposit", "One transaction, no withdrawal"],
            ["Automated switching", "No", "Auto-follow, only on strong evidence"],
            ["Main customer", "Token projects (Arrakis), DEX partners (Gamma)", "Any LP, and any strategist"],
          ]}
        />
        <p>Arrakis and Gamma are managers. OmegaFI is the place where managers like them can compete.</p>
      </Section>
    </DocArticle>
  );
}

function AlphaEquation() {
  const parts = [
    { k: "Fees earned", s: "+", tone: "text-gain" },
    { k: "Impermanent loss", s: "−", tone: "text-loss" },
    { k: "Rebalance costs", s: "−", tone: "text-loss" },
  ];
  return (
    <div className="my-6 rounded-2xl border border-fg/10 bg-fg/[0.02] p-5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-fg/45">What alpha folds together</p>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-[14px]">
        <span className="rounded-lg bg-accent/10 px-3 py-1.5 font-semibold text-accent">Alpha</span>
        <span className="text-fg/40">=</span>
        <span className="rounded-lg border border-fg/10 px-3 py-1.5 text-fg/80">Strategy value</span>
        <span className="text-fg/40">−</span>
        <span className="rounded-lg border border-fg/10 px-3 py-1.5 text-fg/80">Value of just holding</span>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-3">
        {parts.map((p) => (
          <div key={p.k} className="flex items-center gap-2 rounded-xl border border-fg/[0.08] px-3 py-2 text-[13.5px] text-fg/70">
            <span className={`font-mono font-semibold ${p.tone}`}>{p.s}</span> {p.k}
          </div>
        ))}
      </div>
      <p className="mt-3 text-[13px] text-fg/50">All computed on-chain, from the pool’s own swaps and the vault’s own balances.</p>
    </div>
  );
}
