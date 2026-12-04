import type { Metadata } from "next";
import { Addr, C, Callout, CodeBlock, DocArticle, DocHeader, Ext, Section, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: "Deployments" };

const CONTRACTS: [string, string, string][] = [
  ["CuratorHook", "0xCeF26bA42B6f816197933680fff1b878E09f5860", "The hook: liquidity gate, donation block, oracle, time in range, volume map"],
  ["OmegaVault", "0xe08e41B19106ff0Ae677baC1F93b3C6941318F53", "Holds the funds; LP shares. Approve tokens to this address"],
  ["CuratorAutopilot", "0x658Affc86a876e41B71e71925979b5712060092A", "Scoring, auto-follow, signed ranges, timelocks, performance fees"],
  ["OmegaLens", "0x6F809824d300409d2B17D668a4ef0Ff69Aa46864", "Read-only views and exact previews"],
  ["ManagerRegistry", "0xAD759bE50A11Bd24F3A2be364782bC2F891a9702", "Owns the vault; managers list strategies here"],
  ["StaticWidthPolicy", "0x3135Ee6298b7c0af63149D0aEFbC56EAfF7b7B34", "Rule for Wide, Tight and AI Pilot"],
  ["VolatilityPolicy", "0x476B51428b7E640091C1a74E988DC562aa5759a7", "Rule for Adaptive"],
  ["VolumeSeekerPolicy", "0xFcB5f44428A969582bb05F49630eFa0c37b79aA2", "Rule for Volume Seeker"],
  ["FullRangePolicy", "0xbe47011f62eb9b884e961f31475127c3A837AC62", "Deployed; no listed strategy uses it"],
  ["mWETH", "0x7A93F3c00d3e47ba99CF437EF45946676f090829", "Test token, 18 decimals, public mint"],
  ["mUSDC", "0x72fe9FA76D7080e3f269571681e979B0Cd951585", "Test token, 6 decimals, public mint"],
  ["DemoSwapper", "0x550A3dBA35A7F480fc3eE68d670Bc697E11a5Eea", "Simple swapper for demo volume"],
  ["Uniswap v4 PoolManager", "0x00B036B58a818B1BC34d502D3fE730Db729e62AC", "Uniswap’s own deployment"],
];

const MINT = `# 1 mWETH
cast send 0x7A93F3c00d3e47ba99CF437EF45946676f090829 "mint(address,uint256)" <your wallet> 1000000000000000000 \\
  --rpc-url https://sepolia.unichain.org --private-key <key>

# 5,000 mUSDC
cast send 0x72fe9FA76D7080e3f269571681e979B0Cd951585 "mint(address,uint256)" <your wallet> 5000000000 \\
  --rpc-url https://sepolia.unichain.org --private-key <key>`;

export default function Page() {
  return (
    <DocArticle href="/docs/deployments">
      <DocHeader
        eyebrow="Network"
        title="Deployments"
        lead="OmegaFI is live on Unichain Sepolia. These are test contracts with test tokens; nothing here has real value."
      />

      <Section id="network" title="Network">
        <div className="my-6 grid gap-3 sm:grid-cols-3">
          {[
            ["Chain", "Unichain Sepolia"],
            ["Chain ID", "1301"],
            ["Deployed from block", "69504545"],
          ].map(([k, v]) => (
            <div key={k} className="glass rounded-2xl px-4 py-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-fg/45">{k}</p>
              <p className="mt-1 font-mono text-[16px] text-fg">{v}</p>
            </div>
          ))}
        </div>
        <p>
          Public RPC: <C>https://sepolia.unichain.org</C>. Explorer: <Ext href="https://unichain-sepolia.blockscout.com">unichain-sepolia.blockscout.com</Ext>.
          The same addresses are in <C>contracts/deployments/1301.json</C>, and the web app, SDK and API read them from <C>@omegafi/shared</C>.
        </p>
      </Section>

      <Section id="addresses" title="Contract addresses">
        <Table head={["Contract", "Address", "What it is"]} rows={CONTRACTS.map(([n, a, d]) => [n, <Addr key={a} value={a} />, d])} />
        <Callout title="Approvals">
          Approve tokens to <strong>OmegaVault</strong>, the contract that holds the funds.
        </Callout>
      </Section>

      <Section id="pools" title="Pools">
        <Table
          head={["Pool", "Fee", "Tick spacing", "Pool ID"]}
          rows={[
            ["A", "0.30%", "60", <PoolId key="a" id="0xb433685fdc6ea6570c4c564f09a96fae174939ec68878395fa849004de98e735" />],
            ["B", "0.05%", "10", <PoolId key="b" id="0x99ca11fb4ce7f92afadb8575e6292eb1095a9c5cc978bbc959c7acc6fa2612bb" />],
          ]}
        />
      </Section>

      <Section id="strategies" title="Strategies">
        <Table
          head={["Strategy", "ID", "Pool", "Rule", "Performance fee"]}
          rows={[
            ["Wide", "1", "A", "Fixed width, ±3,000 ticks", "none"],
            ["Tight", "2", "A", "Fixed width, ±600 ticks", "none"],
            ["Adaptive", "3", "B", "Volatility-adjusted, ±600 to ±4,000 ticks", "10% of new alpha"],
            ["AI Pilot", "4", "B", "Signed ranges, ±400 ticks fallback; may use a sleeve of up to 20%", "10% of new alpha"],
            ["Volume Seeker", "5", "A", "10 bands, placed by the hook’s volume map", "10% of new alpha"],
          ]}
        />
        <p>Scorecard checkpoints are 5 minutes apart on this deployment.</p>
      </Section>

      <Section id="not-deployed" title="Not deployed yet">
        <ul>
          <li>
            <strong>The v3 importer</strong> (<C>V3Importer</C>).
          </li>
          <li>
            <strong>The Reactive Network contracts</strong> (<C>OmegaReactive</C>, <C>OmegaKeeper</C>).
          </li>
        </ul>
        <Callout tone="warn" title="Keeping scores moving">
          Without the Reactive contracts nothing rebalances or checkpoints by itself. Run <C>contracts/script/02_Churn.s.sol</C> (<C>pnpm churn:unichain</C>),
          or the API’s <a href="/docs/api#keeper">keeper loop</a>. The contracts’ source is not yet verified on the block explorer.
        </Callout>
      </Section>

      <Section id="try-it" title="Try it">
        <p>
          Run <C>pnpm dev</C>, connect a wallet on Unichain Sepolia, press <strong>Faucet</strong> for 1 mWETH + 5,000 mUSDC, and deposit. Or mint from the
          command line:
        </p>
        <CodeBlock lang="sh" code={MINT} />
      </Section>

      <Section id="status" title="Status">
        <p>Everything below is built. “Tested” says how far each part has been exercised.</p>
        <Table
          head={["Part", "Tested"]}
          rows={[
            ["CuratorHook: gate, donation block, oracle, time in range, volume map, dynamic fees", "Contract tests"],
            ["OmegaVault: deposits, withdrawals, ERC-6909 shares, zero-transfer migration", "Contract tests, fuzz tests"],
            ["Rebalancing: rule-based and manager-signed, validation, cooldown, bounded swap", "Contract tests"],
            ["Rule strategies: full range, fixed width, volatility-adjusted, Volume Seeker", "Contract tests"],
            ["Proof of Alpha scorecards, auto-follow with a per-user loss limit", "Contract tests"],
            ["Timelocks on policy and signer changes", "Contract tests"],
            ["OmegaLens: leaderboard, positions, market, exact previews, wouldAccept", "Contract tests; previews also end to end on a local chain"],
            ["Fee vesting", "Contract tests"],
            ["ManagerRegistry: listing with bonds; performance fees on alpha", "Contract tests"],
            ["Scout sleeve", "Contract tests, fuzz test"],
            ["V3Importer", "Against a stand-in for v3’s position manager"],
            ["Reactive Network automation", "Locally, with real OmegaFI event logs; not yet on Reactive’s network"],
            ["Manager SDK", "Unit tests, plus an end-to-end run on a local chain"],
            ["API: relayer, webhooks, reads, keeper", "Unit tests, plus an end-to-end run on a local chain"],
            ["Deploy script", "Run against a local chain and against Unichain Sepolia"],
            ["Web app", "Wired to the contracts and reading the Unichain Sepolia deployment. Sleeves, performance fees and manager listing have no screens yet."],
          ]}
        />
      </Section>
    </DocArticle>
  );
}

function PoolId({ id }: { id: string }) {
  return (
    <span className="font-mono text-[12px] text-fg/70" title={id}>
      {id.slice(0, 10)}…{id.slice(-8)}
    </span>
  );
}
