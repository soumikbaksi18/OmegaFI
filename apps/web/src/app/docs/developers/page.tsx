import type { Metadata } from "next";
import { C, Callout, CodeBlock, DocArticle, DocHeader, Section, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: "Developer guide" };

const TREE = `contracts/          Solidity (Foundry)
  src/CuratorHook.sol            the hook: gate, oracle, time in range, volume map, dynamic fees
  src/OmegaVault.sol             funds, shares, migrate, rebalance, vesting, sleeves
  src/libraries/VaultLogic.sol   the vault's logic, as a library
  src/CuratorAutopilot.sol       checkpoints, Proof of Alpha, performance fees, auto-follow, signed instructions, timelocks
  src/ManagerRegistry.sol        listing strategies, bonds
  src/OmegaLens.sol              read-only views and previews
  src/policies/                  rule strategies, including Volume Seeker
  src/periphery/                 V3Importer
  src/reactive/                  Reactive Network automation
  test/                          contract tests; Audit.t.sol replays the independent review's exploits
  script/                        deploy and demo scripts
packages/sdk/       @omegafi/sdk: what a manager's bot imports
packages/shared/    ABIs and types generated from the contracts
apps/api/           @omegafi/api: relayer, webhooks, read API, keeper
apps/web/           Next.js app`;

const QUICK = `import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDeployment } from "@omegafi/shared";
import { createOmegaClient } from "@omegafi/sdk";

const deployment = getDeployment(1301)!;
const publicClient = createPublicClient({ transport: http(process.env.RPC_URL) });
const walletClient = createWalletClient({
  account: privateKeyToAccount(process.env.MANAGER_PRIVATE_KEY as \`0x\${string}\`),
  transport: http(process.env.RPC_URL),
});
const omega = createOmegaClient({ publicClient, walletClient, deployment });

const id = 4n;
const range = await omega.centeredRangeFor(id, 600); // ~600 ticks either side of the TWAP, valid by construction
const result = await omega.proposeAndSubmit({ id, ...range }); // wouldAccept -> sign -> submit
console.log(result.ok ? \`moved in \${result.hash}\` : \`vault would refuse: \${result.reason}\`);`;

const PREVIEW = `const quote = await omega.previewDeposit(id, amount0Max, amount1Max); // { shares, amount0, amount1 }
const out = await omega.previewWithdraw(id, user, shares);            // { amount0, amount1 }
const sharesOut = await omega.previewMigrate(user, fromId, toId, shares);

const verdict = await omega.wouldAccept(id, tickLower, tickUpper);
// { ok: true, data: "0x" }
// { ok: false, reason: "BadRange", data: "0x…" }
// { ok: false, reason: "PriceGuard", args: [spot, twap], data: "0x…" }`;

export default function Page() {
  return (
    <DocArticle href="/docs/developers">
      <DocHeader
        eyebrow="Build"
        title="Developer guide"
        lead="A pnpm monorepo: Foundry contracts, a TypeScript SDK on viem, an optional API server and the Next.js app."
      />

      <Section id="repository" title="Repository">
        <CodeBlock code={TREE} title="layout" />
      </Section>

      <Section id="tests" title="Run the tests">
        <CodeBlock lang="sh" code={`cd contracts && forge test`} />
        <p>
          <C>Audit.t.sol</C> and <C>Audit2.t.sol</C> replay every exploit from the independent review and check that each one fails. The SDK and API have
          their own unit tests:
        </p>
        <CodeBlock
          lang="sh"
          code={`pnpm --filter @omegafi/api typecheck
pnpm --filter @omegafi/api test`}
        />
      </Section>

      <Section id="local-chain" title="Local end to end">
        <CodeBlock
          lang="sh"
          code={`anvil                                   # terminal 1
pnpm deploy:local                       # deploys and seeds OmegaFI
pnpm --filter @omegafi/api e2e:local    # deposit, signed range, relayer, webhook`}
        />
        <p>
          The end-to-end script deposits through the SDK, signs a range, posts it to an in-process relayer, and checks that the strategy’s range became
          exactly the signed one, that the relayer paid, that a tampered range was refused, and that a signed webhook arrived. Point the web app at the local
          chain with <C>pnpm dev:local</C>.
        </p>
      </Section>

      <Section id="sdk" title="The SDK">
        <p>
          <C>@omegafi/sdk</C> is TypeScript source on viem and nothing else (no build step; run it with <C>tsx</C> or a bundler). ABIs and addresses come
          from <C>@omegafi/shared</C>. <C>walletClient</C> is optional: reads, previews and events work without one.
        </p>
        <CodeBlock code={QUICK} title="quick start" />
        <Table
          head={["Call", "Returns"]}
          rows={[
            [<C key="c">omega.leaderboard()</C>, "every strategy with its scorecard"],
            [<C key="c">omega.strategy(id)</C>, "one strategy: pool, range, signer, shares, pending changes, scorecard"],
            [<C key="c">omega.positions(user)</C>, "the wallet’s shares, token amounts and value in every strategy"],
            [<C key="c">omega.market(poolId)</C>, <C key="r">{"{ sqrtPriceX96, tick, twapTick, volTicks, fee, withinGuard }"}</C>],
            [<C key="c">omega.targetRange(id)</C>, "the range the strategy’s on-chain rule would pick now"],
            [<C key="c">omega.scorecard(id)</C>, "alpha versus holding, fee APR, time in range, TVL"],
            [<C key="c">omega.evidence(from, to, minEdgeBps)</C>, "the auto-follow test: edge, likelihood ratio, samples, confirmed"],
            [<C key="c">omega.volumeMap(poolId, first, count)</C>, "token1 volume per price band over the last 24 to 48 hours"],
            [<C key="c">omega.guard()</C>, <C key="r">{"{ twapWindow, maxDeviation, cooldown }"}</C>],
          ]}
        />
        <p>Previews run the vault’s real code and roll it back. They are free <C>eth_call</C>s and change nothing:</p>
        <CodeBlock code={PREVIEW} title="previews" />
      </Section>

      <Section id="web-app" title="Deploy the web app">
        <p>
          Import the repository into Vercel and set <strong>Root Directory</strong> to <C>apps/web</C>. Vercel detects Next.js, and pnpm from{" "}
          <C>packageManager</C>, and installs the whole workspace from the root lockfile, so <C>@omegafi/shared</C> resolves. Node 22 or later.
        </p>
        <Table
          head={["Variable", "Required", "Value"]}
          rows={[
            [<C key="v">NEXT_PUBLIC_CHAIN_ID</C>, "No", "1301 (Unichain Sepolia) is the default"],
            [<C key="v">NEXT_PUBLIC_RPC_URL</C>, "No, recommended", "Your own Unichain Sepolia RPC. The public one rate-limits and caps log queries at 1,000 blocks"],
          ]}
        />
        <CodeBlock lang="sh" code={`pnpm install --frozen-lockfile && pnpm build   # check a deploy locally first`} />
        <Callout title="Contract addresses need no configuration">
          They are built in through <C>@omegafi/shared</C>. The pitch deck is served at <a href="/slides">/slides</a>, with a PDF download; regenerate the PDF
          with <C>pnpm --filter web pdf:pitch</C>.
        </Callout>
      </Section>
    </DocArticle>
  );
}
