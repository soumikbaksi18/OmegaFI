import type { Metadata } from "next";
import { C, Callout, CodeBlock, DocArticle, DocHeader, Section, Steps, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: "For managers" };

const BOT = `import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { DEFAULT_CHAIN_ID, getDeployment } from "@omegafi/shared";
import { centeredRange, createOmegaClient, type MarketView, type TickRange } from "@omegafi/sdk";

const { RPC_URL, MANAGER_PRIVATE_KEY, STRATEGY_ID, CHAIN_ID } = process.env;
const deployment = getDeployment(Number(CHAIN_ID ?? DEFAULT_CHAIN_ID))!;
const id = BigInt(STRATEGY_ID!);
const publicClient = createPublicClient({ transport: http(RPC_URL) });
const walletClient = createWalletClient({ account: privateKeyToAccount(MANAGER_PRIVATE_KEY as Hex), transport: http(RPC_URL) });
const omega = createOmegaClient({ publicClient, walletClient, deployment });

/** Your edge goes here. This one: half width of 30x recent volatility, re-centred once the TWAP nears an edge. */
function chooseRange(m: MarketView, current: TickRange, spacing: number, maxDeviation: number): TickRange | undefined {
  const quarter = (current.tickUpper - current.tickLower) / 4;
  const comfortable = m.twapTick - current.tickLower > quarter && current.tickUpper - m.twapTick > quarter;
  if (comfortable) return undefined; // still well inside: every rebalance costs LPs a swap
  return centeredRange(m.twapTick, Math.max(300, m.volTicks * 30), spacing, { maxDeviation });
}

async function run(why: string) {
  const [strategy, raw, guard] = await Promise.all([omega.strategy(id), omega.vaultStrategy(id), omega.guard()]);
  const market = await omega.market(strategy.poolId);
  const range = chooseRange(market, strategy, raw.key.tickSpacing, guard.maxDeviation);
  if (!range) return;
  const verdict = await omega.wouldAccept(id, range.tickLower, range.tickUpper);
  if (!verdict.ok) return console.log(\`[\${why}] vault would refuse: \${verdict.reason}\`);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const signature = await omega.signRange({ id, ...range, deadline });
  const hash = await omega.submitRange({ id, ...range, deadline, signature });
  console.log(\`[\${why}] moved to [\${range.tickLower}, \${range.tickUpper}) in \${hash}\`);
}

omega.watch({ id, onOutOfRange: (log) => run(\`out of range at tick \${log.args.tick}\`) });
setInterval(() => run("timer"), 5 * 60_000);
void run("start");`;

export default function Page() {
  return (
    <DocArticle href="/docs/managers">
      <DocHeader
        eyebrow="Using OmegaFI"
        title="For managers"
        lead="Bring a strategy, not a vault. Keep your logic private, build a track record nobody can fake, and get paid only for real results."
      />

      <Section id="two-kinds" title="Signal and rule strategies">
        <p>Managers build strategies in one of two ways:</p>
        <Table
          head={["", "Signal strategy", "Rule strategy"]}
          rows={[
            ["Where the logic runs", "Off-chain, private (AI, quant model, anything)", "On-chain, as a small public contract"],
            ["What goes on-chain", "Only signed ranges", "The rule itself"],
            ["Best for", "Professional managers protecting their edge", "Simple, transparent strategies"],
          ]}
        />
        <p>
          Rule strategies live in <C>contracts/src/policies/</C>: full range, fixed width, volatility-adjusted, and Volume Seeker. The public can list only
          with rule contracts that governance has approved.
        </p>
      </Section>

      <Section id="listing" title="Listing a strategy">
        <p>
          Strategies are listed in <C>ManagerRegistry</C>, which owns the vault.
        </p>
        <Steps
          items={[
            { title: "Post a bond", body: "In ETH. Until it is returned, governance can slash it." },
            { title: "Choose the setup", body: "Name an approved pool, a rule contract and your performance fee: at most 20% of new alpha, fixed for good." },
            { title: "Seed it", body: "You are the strategy’s curator, and you make the first deposit. Nobody else can deposit into an unseeded strategy." },
            { title: "Retire when done", body: "The bond comes back 7 days after you ask to retire. Retiring delists the strategy and frees its slot; LPs still in it can withdraw or migrate out." },
          ]}
        />
        <Callout tone="warn">The vault has room for 16 strategies (8 per pool), because scoring loops over every strategy.</Callout>
      </Section>

      <Section id="getting-paid" title="Getting paid">
        <p>
          Managers are paid a performance fee only for real results: a share of the alpha their strategy produces over simply holding, counted against a{" "}
          <strong>high-water mark</strong> so the same ground is never paid for twice. No alpha, no fee. The fee is fixed when the strategy is listed and
          capped at 20%. Scorecards show alpha after that fee.
        </p>
      </Section>

      <Section id="signed-ranges" title="Signed ranges">
        <p>
          With a signal strategy, the only thing you publish is a signed range: “put this strategy’s liquidity between tick X and tick Y”.
        </p>
        <Steps
          items={[
            { title: "Register a key", body: <>The curator registers your signing key (<C>autopilot.setSigner</C>). You never hold LP funds.</> },
            { title: "Sign", body: <>Sign <C>(strategy id, tickLower, tickUpper, deadline)</C>. Signing is free and sends nothing.</> },
            { title: "Submit, or let anyone submit", body: "You, or a relayer that pays the gas. The contract checks the signature, so whoever submits it cannot change your range." },
            { title: "The vault decides", body: "It checks the range against public limits, and applies it or refuses it." },
          ]}
        />
        <p>The vault’s limits on a signed range (default guard):</p>
        <Table
          head={["Rule", "Error if broken"]}
          first={false}
          rows={[
            ["Both ticks are multiples of the pool’s tick spacing, inside the usable ticks, lower < upper", <C key="e">BadRange</C>],
            ["At most 40,000 ticks wide", <C key="e">BadRange</C>],
            [<>The pool’s TWAP is at least <C key="c">max(100, width / 4)</C> ticks from each edge</>, <C key="e">BadRange</C>],
            ["Spot price within 100 ticks of the 30-minute TWAP", <C key="e">PriceGuard(spot, twap)</C>],
            ["The pool has liquidity at the current price", <C key="e">PriceUnanchored</C>],
            ["One rebalance per cooldown: 4 hours while the TWAP is in range, 10 minutes once it is out", <C key="e">RebalanceCooldown</C>],
          ]}
        />
        <Callout title="You don’t have to re-implement any of this">
          <C>wouldAccept</C> asks the vault itself, for free. Once a strategy has LPs, a new signing key takes effect only after a 2-day public delay.
          Removing a signer is immediate.
        </Callout>
      </Section>

      <Section id="manager-bot" title="A manager bot in ~40 lines">
        <p>
          <C>packages/sdk/examples/manager-bot.ts</C> is a complete signal-strategy manager. It watches for <C>OutOfRange</C>, picks a range, dry-runs it
          with <C>wouldAccept</C>, then signs and submits. Shortened here:
        </p>
        <CodeBlock code={BOT} title="packages/sdk/examples/manager-bot.ts" />
        <CodeBlock lang="sh" code={`RPC_URL=... MANAGER_PRIVATE_KEY=0x... STRATEGY_ID=4 pnpm example:bot`} />
        <p>
          The key must be the strategy’s signer (<C>autopilot.signerOf(id)</C>) and, in this example, also pays gas. To pay no gas, replace{" "}
          <C>submitRange</C> with a POST to a relayer (see <a href="/docs/api#relay">POST /signals</a>).
        </p>
      </Section>

      <Section id="integration" title="Integration points">
        <Table
          head={["Surface", "What it gives you"]}
          rows={[
            ["Contracts", "The source of truth. Set a signing key and submit signed ranges. Anyone can relay a signed range, so you never need to hold gas."],
            ["OmegaLens", "Free reads: preview exactly what an action would do, read the leaderboard, check whether a range would be accepted."],
            [
              "Events",
              <>
                The hook emits <C>OutOfRange</C> (“your range stopped earning”); the vault emits deposits, withdrawals, migrations and rebalances.
              </>,
            ],
            [<C key="s">@omegafi/sdk</C>, "TypeScript on viem: leaderboard and markets, dry-run a range, sign and submit it, deposit, withdraw, migrate, subscribe to events."],
            [<C key="a">@omegafi/api</C>, "A gasless relayer, signed webhooks, read endpoints and an optional keeper. Helpful, never required."],
            [
              "Reactive Network",
              <>
                <C>OmegaReactive</C> listens for <C>OutOfRange</C> and asks <C>OmegaKeeper</C> to rebalance. Built and tested locally; not yet run on Reactive’s
                network.
              </>,
            ],
          ]}
        />
      </Section>
    </DocArticle>
  );
}
