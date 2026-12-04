import type { Metadata } from "next";
import { C, Callout, CodeBlock, DocArticle, DocHeader, Section, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: "Architecture" };

const LENS = `OmegaLens
├── leaderboard()                              every strategy and its scorecard, in one call
├── positions(user)                            a wallet's shares, token amounts and value in every strategy
├── market(poolId)                             price, average price, volatility, and whether the price guard is open
├── targetRange(id)                            the range a strategy's rule would pick right now
├── previewDeposit(id, amount0, amount1)       shares you would get and tokens you would pay (no approval needed)
├── previewWithdraw(id, user, shares)          tokens you would get
├── previewMigrate(user, from, to, shares)     shares you would get, after any fee on the swapped part
├── wouldAccept(id, lower, upper)              whether a manager's range passes the vault's checks, and if not, why
└── wouldRebalance(id)                         whether a rule rebalance would go through right now`;

export default function Page() {
  return (
    <DocArticle href="/docs/architecture">
      <DocHeader
        eyebrow="Protocol"
        title="Architecture"
        lead="Two contracts form the shared layer: the vault holds the funds and checks every decision; the hook guards the pools and measures every strategy on every swap."
      />

      <Section id="contracts" title="Contracts">
        <Table
          head={["Contract", "Role"]}
          rows={[
            ["CuratorHook", "The gate and the measuring instrument. Lets only the vault add liquidity, refuses donations, keeps the price oracle, and records each strategy’s time in range on every swap. Holds no funds."],
            [
              "OmegaVault",
              <>
                The shared layer that holds all funds. Deposits, withdrawals, migrations, rebalances, fee vesting and sleeves, and validates every range a manager
                asks for. LP shares are ERC-6909 tokens here. Most logic lives in the <C key="v">VaultLogic</C> library, called in the vault’s own context, because
                one contract cannot exceed 24 KB.
              </>,
            ],
            ["CuratorAutopilot", "Measurement and automation: checkpoints, Proof of Alpha scorecards, performance fees, the auto-follow test, relaying signed manager instructions, and timelocked strategy upgrades."],
            ["ManagerRegistry", "Owns the vault. Managers list strategies here with a bond; governance approves pools and sets the guard parameters."],
            ["Policies", "Rule strategies. Each is a small public contract that picks a range from the market state: full range, fixed width, volatility-adjusted, and Volume Seeker."],
            ["V3Importer", "Moves a Uniswap v3 position into a strategy in one transaction. No privileges."],
            ["OmegaReactive / OmegaKeeper", "Keeper-less automation through Reactive Network. No privileges."],
            ["OmegaLens", "Read-only helper. Holds no money and has no privileges."],
          ]}
        />
      </Section>

      <Section id="lens" title="OmegaLens">
        <p>
          A lens contract answers “what would happen if…” without sending a transaction. Apps and bots call it for free with <C>eth_call</C>. The web app,
          the SDK and managers all read from it.
        </p>
        <CodeBlock code={LENS} title="OmegaLens" />
        <Callout tone="tip" title="Quotes match execution exactly">
          A preview doesn’t re-implement the vault’s maths. It runs the vault’s real code through <C>OmegaVault.simulate</C>, which executes the operation,
          then rolls everything back and returns only the result. The tests check this equality for deposits, withdrawals and migrations.{" "}
          <C>simulate</C> always reverts, so it can never change state, whoever calls it.
        </Callout>
      </Section>

      <Section id="hook-callbacks" title="Hook callbacks">
        <p>
          OmegaFI uses four of v4’s hook callbacks, set in <C>getHookPermissions()</C> in <C>CuratorHook</C>:
        </p>
        <Table
          head={["Callback", "When Uniswap calls it", "What OmegaFI does"]}
          rows={[
            [<C key="c">afterInitialize</C>, "Once, when a pool is created", "Starts the hook’s own price oracle for that pool, and sets the starting fee of a dynamic-fee pool"],
            [<C key="c">beforeAddLiquidity</C>, "Whenever someone tries to add liquidity", "Reverts for everyone except the vault, so all liquidity in OmegaFI pools goes through strategies"],
            [
              <C key="c">afterSwap</C>,
              "After every trade",
              <>
                Updates the average price and volatility, time in range for every strategy, the volume map and a dynamic-fee pool’s fee; emits{" "}
                <C key="o">OutOfRange</C> when a strategy stops earning
              </>,
            ],
            [<C key="c">beforeDonate</C>, "Whenever someone tries to donate", "Always reverts. A donation pays “fees” without trading, which could fake a strategy’s performance"],
          ]}
        />
        <p>
          A v4 hook’s permissions are encoded in the last bits of its address, so the hook address is mined to match exactly these four. The deploy script
          does this with <C>HookMiner</C>. <C>beforeRemoveLiquidity</C> isn’t needed: outsiders can’t add liquidity, so they have none to remove.
        </p>
      </Section>

      <Section id="v4-features" title="v4 core features">
        <Table
          head={["Feature", "What OmegaFI uses it for"]}
          rows={[
            [<><C key="u">unlock</C> and flash accounting</>, "Every deposit, withdrawal, migration and rebalance runs inside one unlock. Balances settle once at the end, which is why migrating moves no tokens."],
            ["ERC-6909 claims", <>Idle tokens and collected fees stay inside the PoolManager as claims (<C key="m">mint</C> / <C key="b">burn</C>) instead of being transferred out.</>],
            ["Position salt", <>Each strategy owns its own position, keyed by <C key="s">salt = strategy id</C>, so many strategies can share one pool.</>],
            [<>The vault calls <C key="m">modifyLiquidity</C> and <C key="s">swap</C></>, "Adding and removing liquidity, and the swap during a rebalance. The hook measures a rebalance swap the same way as a trader’s."],
            ["Singleton PoolManager", "Every pool lives in one contract, so migrating between pools of the same pair (0.30% to 0.05%) is still one transaction."],
            [<>Dynamic fees (<C key="d">updateDynamicLPFee</C>)</>, <>The hook sets the fee from measured volatility, without a <C key="b">beforeSwap</C> callback.</>],
          ]}
        />
      </Section>

      <Section id="gas" title="Gas cost">
        <p>
          The hook is kept small on purpose, because its code runs on every swap. A strategy’s time in range is written to storage only when the price crosses
          one of its range edges, not on every trade.
        </p>
        <GasChart />
        <p>
          Measured in the contract gas test with every storage slot cold, eight strategies in the pool. The higher figure is the first swap of each minute,
          when the oracle stores a new observation.
        </p>
      </Section>
    </DocArticle>
  );
}

const GAS = [
  { label: "Pool with no hook", gas: 126_686, note: "baseline" },
  { label: "OmegaFI pool, 8 strategies", gas: 171_081, note: "+44,395" },
  { label: "…with a new oracle observation", gas: 194_830, note: "+68,144" },
];

/** One series, three bars: direct labels, no legend needed. */
function GasChart() {
  const max = 200_000;
  return (
    <figure className="my-6 rounded-2xl border border-fg/10 p-5">
      <figcaption className="mb-4 flex items-baseline justify-between gap-3">
        <span className="text-[14px] font-semibold text-fg">Gas for one swap</span>
        <span className="text-[12px] text-fg/45">gas units</span>
      </figcaption>
      <div className="space-y-4">
        {GAS.map((g, i) => (
          <div key={g.label} title={`${g.label}: ${g.gas.toLocaleString("en-US")} gas`}>
            <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[13px]">
              <span className="text-fg/75">{g.label}</span>
              <span className="font-mono text-fg">
                {g.gas.toLocaleString("en-US")} <span className="text-fg/45">{i > 0 && `(${g.note})`}</span>
              </span>
            </div>
            <div className="h-3 rounded-full bg-fg/[0.06]">
              <div className={i === 0 ? "h-full rounded-full bg-fg/30" : "h-full rounded-full bg-accent"} style={{ width: `${(g.gas / max) * 100}%`, opacity: i === 2 ? 0.7 : 1 }} />
            </div>
          </div>
        ))}
      </div>
    </figure>
  );
}
