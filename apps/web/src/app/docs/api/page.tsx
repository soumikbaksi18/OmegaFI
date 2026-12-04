import type { Metadata } from "next";
import { C, Callout, CodeBlock, DocArticle, DocHeader, Section, Steps, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: "API and relayer" };

const VERIFY = `import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret: string, header: string, rawBody: string): boolean {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac("sha256", secret).update(\`\${t}.\${rawBody}\`).digest();
  const given = Buffer.from(v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}`;

export default function Page() {
  return (
    <DocArticle href="/docs/api">
      <DocHeader
        eyebrow="Build"
        title="API and relayer"
        lead="The hosted extras: a REST view of the contracts, a gasless relayer for managers’ signed ranges, signed webhooks, and an optional keeper."
      />

      <Section id="what-it-is" title="What the API is">
        <p>
          <C>@omegafi/api</C> is one small Node process (Hono + viem), with no database. <strong>Nothing here is required to use OmegaFI.</strong> The
          contracts verify every signature and validate every range themselves; this server only saves managers from holding gas and from polling the chain.
        </p>
        <ul>
          <li>JSON in, JSON out. Every uint256 / bigint is a decimal string, so nothing loses precision. Ticks and fees are numbers.</li>
          <li>
            Read endpoints use the contracts’ own shapes (<C>OmegaLens.StrategyView</C>, <C>PositionView</C>, <C>MarketView</C>).
          </li>
          <li>
            Errors look like <C>{`{ "error": "<Code>", "message": "..." }`}</C> with a matching HTTP status.
          </li>
        </ul>
      </Section>

      <Section id="cannot-alter" title="The relayer can’t alter a decision">
        <p>
          A manager signs <C>(chain, autopilot, strategy id, nonce, tickLower, tickUpper, deadline)</C>. The autopilot recovers the signer from exactly those
          values, so a relayer that changed any of them would produce a transaction the contract rejects with <C>BadSignature</C>.
        </p>
        <p>
          The relayer can decline to relay, or be slow. It cannot move a range, pick a different strategy, extend a deadline or replay an old signal: the
          nonce advances with every applied signal. If the server is down, anyone else, including the manager, can submit the same signature.
        </p>
      </Section>

      <Section id="run" title="Run it">
        <CodeBlock
          lang="sh"
          code={`pnpm install                                   # repo root
cp apps/api/.env.example apps/api/.env         # then edit
cd apps/api && node --env-file=.env --import tsx src/index.ts`}
        />
        <Table
          head={["Variable", "Default", "Meaning"]}
          rows={[
            [<C key="v">CHAIN_ID</C>, "1301", "Chain to serve. 31337 is a local anvil."],
            [<C key="v">RPC_URL</C>, "public RPC", "JSON-RPC endpoint. Required for any other chain."],
            [<C key="v">HOST / PORT</C>, "127.0.0.1 / 8787", "Listen address."],
            [<C key="v">RELAYER_PRIVATE_KEY</C>, "none", "Gas account for POST /signals and the keeper. Without it both are off. Use a dedicated key holding only gas money."],
            [<C key="v">API_KEY</C>, "none", "When set, /webhooks needs Authorization: Bearer <key>. Set it in production."],
            [<C key="v">RELAY_RATE_LIMIT</C>, "6 per 600 s", "Correctly signed signals accepted per strategy per window."],
            [<C key="v">WEBHOOKS_FILE</C>, "none", "JSON file that keeps subscriptions across restarts (mode 600)."],
            [<C key="v">KEEPER</C>, "0", "1 turns the keeper loop on."],
            [<C key="v">CORS_ORIGIN</C>, "*", "Allowed browser origin."],
          ]}
        />
        <p>
          At startup the server checks that the RPC reports <C>CHAIN_ID</C> and refuses to run otherwise. The private key is never logged or returned.
        </p>
      </Section>

      <Section id="relay" title="POST /signals">
        <p>
          Body: <C>{`{ id, tickLower, tickUpper, deadline, signature }`}</C>. The signature is the personal_sign signature of{" "}
          <C>autopilot.signalHash(id, tickLower, tickUpper, deadline)</C>, which <C>omega.signRange</C> produces.
        </p>
        <CodeBlock
          lang="sh"
          code={`curl -X POST $API/signals -H 'content-type: application/json' -d '{
  "id": "4", "tickLower": -195540, "tickUpper": -194460, "deadline": "1764801000",
  "signature": "0x<130 hex>" }'`}
        />
        <p>Before any gas is spent, in this order:</p>
        <Steps
          items={[
            { title: "Signer", body: <>Recovered and compared with <C>signerOf(id)</C>. Wrong signer: <C>403 BadSignature</C>. None set: <C>422 NoSigner</C>.</> },
            { title: "One at a time, and not too many", body: <>Pending relay for the strategy: <C>409 SignalInFlight</C>. Over the limit: <C>429 RateLimited</C>. Only correctly signed requests count.</> },
            { title: "Dry run", body: <><C>lens.wouldAccept</C>. Refused: <C>422 RangeRefused</C> with the vault’s reason.</> },
            { title: "Simulation", body: <>The exact <C>rebalanceWithSignal</C> call. Reverts: <C>422 SimulationFailed</C>.</> },
          ]}
        />
        <Callout>
          <C>202</C> means sent, not mined. It returns the transaction <C>hash</C>; watch it, or subscribe to the <C>Rebalance</C> webhook.
        </Callout>
      </Section>

      <Section id="reads" title="Read endpoints">
        <Table
          head={["Endpoint", "Returns"]}
          rows={[
            [<C key="e">GET /health</C>, "Chain, block number, relayer address and balance, keeper on/off, pending deliveries"],
            [<C key="e">GET /strategies</C>, "The leaderboard: every strategy with its scorecard"],
            [<C key="e">GET /strategies/:id</C>, <>One strategy, or <C key="c">404 UnknownStrategy</C></>],
            [<C key="e">GET /positions/:address</C>, "Every strategy the wallet holds, with token amounts and value in token1"],
            [<C key="e">GET /markets/:poolId</C>, "Spot tick, TWAP tick, volatility, fee, and whether the price guard is open"],
            [<C key="e">GET /strategies/:id/would-accept?lower=&upper=</C>, <>Would the vault accept this range right now? Gives <C key="r">reason</C> when not</>],
          ]}
        />
        <CodeBlock
          lang="sh"
          code={`curl "$API/strategies/4/would-accept?lower=-195540&upper=-194460"
# { "id": "4", "tickLower": -195540, "tickUpper": -194460, "ok": true, "data": "0x" }`}
        />
      </Section>

      <Section id="webhooks" title="Webhooks">
        <p>
          Events: <C>OutOfRange</C> (hook), <C>Rebalance</C>, <C>Deposit</C>, <C>Withdraw</C>, <C>Migrate</C> (vault). Subscribe with{" "}
          <C>POST /webhooks</C>, list with <C>GET /webhooks</C>, remove with <C>DELETE /webhooks/:id</C>.
        </p>
        <CodeBlock
          lang="sh"
          code={`curl -X POST $API/webhooks -H 'content-type: application/json' -H "authorization: Bearer $API_KEY" \\
  -d '{ "url": "https://example.com/omegafi", "events": ["OutOfRange", "Rebalance"], "strategyId": 4 }'`}
        />
        <Callout tone="warn" title="The secret is shown once">
          Store the <C>secret</C> from the response; it is how you verify deliveries. Target URLs must resolve only to public addresses.
        </Callout>
        <p>
          Each delivery carries <C>x-omegafi-event</C>, <C>x-omegafi-delivery</C> and <C>x-omegafi-signature: t=…,v1=…</C>. <C>v1</C> is the hex
          HMAC-SHA256 of <C>{"`${t}.${rawBody}`"}</C> under your secret:
        </p>
        <CodeBlock code={VERIFY} title="verify.ts" />
        <p>
          Answer with any <C>2xx</C> within 5 seconds. Failures are retried after 1 s, 5 s, 30 s, 2 min and 10 min, with the same <C>id</C>: de-duplicate on
          it. The queue is in memory, so treat a webhook as a prompt to look at the chain, not as the record.
        </p>
      </Section>

      <Section id="keeper" title="Keeper">
        <p>
          With <C>KEEPER=1</C> and a relayer key, every <C>KEEPER_INTERVAL_SEC</C> the server:
        </p>
        <ul>
          <li>
            calls <C>autopilot.checkpoint()</C> if the checkpoint interval has passed;
          </li>
          <li>
            calls <C>vault.rebalance(id)</C> for each strategy whose TWAP is outside its range, has shares, has no signer, and whose rule would pick a
            different range.
          </li>
        </ul>
        <p>
          Each call is simulated first. Both are permissionless on-chain, and the keeper has no privileges: the vault’s own rules decide whether anything
          happens. Strategies with a signer are left alone unless <C>KEEPER_INCLUDE_SIGNAL_STRATEGIES=1</C>.
        </p>
      </Section>

      <Section id="errors" title="Errors">
        <Table
          head={["Status", "Codes"]}
          rows={[
            ["400", "InvalidRequest, InvalidUrl, ForbiddenUrl, BadSignature (malformed)"],
            ["401", "Unauthorized"],
            ["403", "BadSignature (not the strategy’s signer)"],
            ["404", "NotFound, UnknownStrategy"],
            ["409", "SignalInFlight"],
            ["413", "TooLarge (bodies over 16 KiB)"],
            ["422", "RangeRefused, SimulationFailed, NoSigner, Reverted"],
            ["429", "RateLimited, TooManyWebhooks"],
            ["502", "UpstreamError, SendFailed"],
            ["503", "RelayerDisabled"],
          ].map(([s, c]) => [<span key="s" className="font-mono">{s}</span>, <span key="c" className="font-mono text-[13px]">{c}</span>])}
        />
      </Section>
    </DocArticle>
  );
}
