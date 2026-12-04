import type { Metadata } from "next";
import { C, Callout, DocArticle, DocHeader, Section, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: "Safety" };

const RULES: [string, string][] = [
  ["Minting shares without paying for them", "Every amount is range-checked before it is stored. A fuzz test checks that no deposit, whatever limits it passes, can take out more than it put in."],
  ["Faking a strategy’s fees with a donation", "The hook refuses all donations (beforeDonate). Fees can only come from real swaps."],
  ["Pushing the pool price, then acting on it", "The hook keeps its own TWAP. Deposits, migrations and rebalances are refused while the price is more than 1% (100 ticks) from the 30-minute TWAP."],
  ["Acting on a price nobody is trading at", "With no liquidity at the current price, migrations and rebalances are refused, and a checkpoint records the strategy as unpriced."],
  ["Being first into an empty pool at a made-up price", "A strategy is seeded by its curator. Nobody else can make the first deposit or migrate into an unseeded strategy."],
  ["Forcing a rebalance with a one-block push", "Outsiders can rebalance a strategy only after the TWAP itself has left its range."],
  ["Using migration as a free swap", "The mismatched part is priced at the worse of spot and TWAP, and pays the pool fee. A deposit, migrate, withdraw round trip always loses to swapping."],
  ["Diluting the LPs of the strategy someone joins", "Same rule: neither a pushed price nor a stale TWAP can buy the newcomer more shares."],
  ["A rebalance dumping tokens into a thin pool", "The swap can’t trade further than the guard band from the TWAP, and is skipped when there is no other liquidity."],
  ["A manager (or stolen key) picking a harmful range", "The vault validates every signed range: aligned, bounded width, and holding the TWAP at least a quarter of the width from either edge."],
  ["Handing signing power to a new key without warning", "Once a strategy has LPs, a new signer waits out a 2-day delay. Removing a signer is immediate."],
  ["Churning a strategy to bleed it through swap costs", "One rebalance per cooldown (4 hours in range, 10 minutes out). Worst-case test, hostile signer as main counterparty: 0.73% in a day."],
  ["A stranger calling auto-follow at a bad moment", "The user sets the most a move may cost, checked at the TWAP on the value going in and coming out."],
  ["One lucky (or bought) interval triggering auto-follow", "At least four intervals of shared history and a likelihood-ratio test a single outlier cannot pass."],
  ["Moving a user into a strategy about to change", "Strategies with a pending policy or signer change are never follow targets."],
  ["One unsettled pool stalling everyone’s scorecards", "A checkpoint never fails because of one pool; that pool’s strategies get no score for the interval."],
  ["Resetting volatility with dust trades", "Volatility is sampled at most once a minute, from the price move since the last sample."],
  ["Jumping in for a fee payout and straight out", "Fees vest over 7 days. Migrating or transferring shares carries the clock."],
  ["A curator paying themselves without results", "The fee is a share of alpha over holding, above a high-water mark, fixed at listing and capped at 20%."],
  ["Moving value between pools that disagree on price", "If the two pools’ TWAPs differ by more than the guard band, no migration or sleeve moves between them."],
  ["Erasing a bad interval from a record", "Performance is measured from the last priced snapshot, so an unpriced checkpoint cannot drop a loss."],
  ["A sleeve nobody agreed to, or one that never comes back", "Terms are set before any LPs: at most 20%, a time limit and a stop-loss, after which anyone can recall it."],
  ["Being locked in", "Withdrawals are pro-rata in kind and never blocked, not by the price guard and not by a sleeve being out."],
  ["A quote that differs from execution", "Previews run the vault’s own code and roll it back."],
];

const LIMITS: [string, string][] = [
  ["A rebalance’s own swap can be sandwiched", "for at most the guard band (1%) on the amount swapped, once per cooldown."],
  ["A hostile manager can still waste money, slowly", "Worst case measured in the tests is 0.73% a day. It shows up in the strategy’s alpha, and LPs can leave at any time."],
  ["Scores can be bought by someone who owns the strategy", "Wash trading raises measured alpha, at a cost proportional to how much other people hold. Auto-follow never moves a user into a strategy smaller than their position."],
  ["Thin pools are weakly anchored", "Depositors should set minShares from a price they trust; the lens preview makes this easy. An external price feed check is a natural addition."],
  ["A strategy alone in its pool can’t re-centre once out of range", "There is no price to re-centre on. Pools are meant to hold several strategies."],
  ["The statistics are a guide, not a guarantee", "The 5% false-switch rate assumes independent, roughly normal intervals and a single look at the data."],
  ["Room for 16 strategies", "Scoring loops over every strategy, so the vault caps them at 16 (8 per pool)."],
  ["A rule contract is code someone else wrote", "A rule with hidden state can still change its answer between rebalances inside what the vault allows."],
  ["Vesting age can be banked", "The clock is a share-weighted average. Suspected by the review, not exploited; the gain is one early exit."],
  ["Volatility can be nudged", "A paid round trip inside one minute can raise measured volatility, and a dynamic pool’s fee, for a while."],
  ["Slashing is a governance decision", "Taking a bond for misconduct is a judgement by the registry’s owner, not by code."],
  ["A sleeve can be stuck out while prices are unsettled", "Recalling it waits for the price guard. LPs can withdraw throughout."],
  ["The owner is trusted", "to approve pools, list house strategies and set guard parameters. In production: a timelocked multisig."],
];

export default function Page() {
  return (
    <DocArticle href="/docs/safety">
      <DocHeader
        eyebrow="Protocol"
        title="Safety"
        lead="Managers choose. The vault decides. A bad or hacked manager can only choose among safe options, and only so often."
      />

      <Section id="rules" title="On-chain rules">
        <p>
          Each rule below is enforced on-chain and has a test in <C>contracts/test/</C>.
        </p>
        <Table head={["Risk", "What stops it"]} rows={RULES} />
      </Section>

      <Section id="review" title="Independent review">
        <p>
          Two separate review passes attacked the contracts and wrote working exploits. All of them are fixed, and each exploit now lives in the test suite as
          a test that replays the attack and checks that it fails.
        </p>
        <Table
          head={["Round", "Found", "Worst of them", "Regression tests"]}
          rows={[
            ["1", "6", "Critical: unlimited shares for 2 wei, through an unchecked number conversion in deposit", <C key="t">Audit.t.sol</C>],
            ["2 · vesting, fees, registry, sleeve, dynamic fees", "6", "High: a sleeve sent into a pool with a different price lost LP funds to the target’s owner", <C key="t">Audit2.t.sol</C>],
          ]}
        />
        <Callout tone="warn" title="Not a professional audit">
          These were automated adversarial reviews. The fixes for round 2 have not themselves been reviewed again. The contracts have unit, fuzz and regression
          tests, but no professional audit.
        </Callout>
      </Section>

      <Section id="known-limits" title="Known limits">
        <p>These are real, and we would rather state them than have a reader find them.</p>
        <div className="my-6 grid gap-3">
          {LIMITS.map(([t, b]) => (
            <div key={t} className="rounded-2xl border border-fg/10 px-4 py-3.5">
              <p className="font-semibold text-fg">{t}</p>
              <p className="mt-1 text-[14px] leading-[1.6] text-fg/60">{b}</p>
            </div>
          ))}
        </div>
      </Section>
    </DocArticle>
  );
}
