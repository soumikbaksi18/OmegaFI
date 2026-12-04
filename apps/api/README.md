# @omegafi/api

The hosted extras for OmegaFI: a REST view of the contracts, a gasless relayer for managers' signed ranges,
webhooks, and an optional keeper. One small Node process (Hono + viem), no database.

Nothing here is required to use OmegaFI. The contracts verify every signature and validate every range
themselves; this server only saves managers from holding gas and from polling the chain.

## The relayer cannot alter a manager's decision

A manager signs `(chain, autopilot, strategy id, nonce, tickLower, tickUpper, deadline)`. The autopilot recovers
the signer from exactly those values, so a relayer that changed any of them would produce a transaction the
contract rejects with `BadSignature`. The relayer can decline to relay, or be slow; it cannot move a range,
pick a different strategy, extend a deadline or replay an old signal (the nonce advances with every applied
signal). If this server is down, anyone else, including the manager, can submit the same signature.

The code keeps to that as well. `POST /signals` parses the body into one frozen object (`parseSignal` in
`src/relayer.ts`) and passes that same object to the signer check, the dry run, the simulation and the
transaction. There is no code path that builds or adjusts a range. The tests post tampered ranges and assert
that nothing is simulated or sent.

The optional keeper follows the same rule: by default it never touches a strategy that has a signer (see
[Keeper](#keeper)).

## Run it

```sh
pnpm install                                   # repo root
cp apps/api/.env.example apps/api/.env         # then edit
cd apps/api && node --env-file=.env --import tsx src/index.ts
```

`pnpm --filter @omegafi/api start` runs the same entry point but does not read `.env`; export the variables
yourself. `pnpm --filter @omegafi/api dev` restarts on change.

| Variable | Default | Meaning |
|---|---|---|
| `CHAIN_ID` | `1301` | Chain to serve. `31337` is a local anvil. |
| `RPC_URL` | public RPC for 1301 / 31337 | JSON-RPC endpoint. Required for any other chain. |
| `VAULT_ADDRESS` `HOOK_ADDRESS` `AUTOPILOT_ADDRESS` `LENS_ADDRESS` | from `@omegafi/shared` | Contract addresses. Needed when `@omegafi/shared` has no deployment for the chain. |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | Listen address. |
| `RELAYER_PRIVATE_KEY` | none | Gas account for `POST /signals` and the keeper. Without it both are off. Use a dedicated key holding only gas money. |
| `RELAY_RATE_LIMIT` / `RELAY_RATE_WINDOW_SEC` | `6` / `600` | Correctly signed signals accepted per strategy per window. |
| `IP_RATE_LIMIT` | `60` | Requests per client per minute on the POST endpoints. |
| `TRUST_PROXY` | `0` | `1` to take the client address from `X-Forwarded-For` (only behind your own proxy). |
| `API_KEY` | none | When set, the `/webhooks` endpoints need `Authorization: Bearer <key>`. **Set it in production**: without it anyone who can reach the server can list and delete webhooks. |
| `WEBHOOKS_FILE` | none | JSON file that keeps subscriptions across restarts. It holds the HMAC secrets (written with mode 600). |
| `MAX_WEBHOOKS` | `200` | Most subscriptions held. |
| `ALLOW_LOCAL_WEBHOOKS` | `0` | `1` allows webhook URLs on localhost and private networks. Development only. |
| `KEEPER` | `0` | `1` turns the keeper loop on. |
| `KEEPER_INTERVAL_SEC` | `60` | Seconds between keeper passes. |
| `KEEPER_INCLUDE_SIGNAL_STRATEGIES` | `0` | `1` lets the keeper rule-rebalance strategies that have a signer. |
| `CORS_ORIGIN` | `*` | Allowed browser origin. |
| `CACHE_TTL_MS` | `2000` | How long chain reads are shared between requests. `0` = off. |
| `POLLING_INTERVAL_MS` | viem's default | How often the chain is polled for events. |

At startup the server checks that the RPC reports `CHAIN_ID` and refuses to run otherwise. The private key is
never logged or returned; `/health` shows the relayer's address only.

## Conventions

- JSON in, JSON out. **Every uint256 / bigint is a decimal string** (`"1000000000000000000"`), so nothing loses
  precision. Ticks, fees and other small integers are numbers.
- Field names and shapes of the read endpoints are the contracts' own (`OmegaLens.StrategyView`, `PositionView`,
  `MarketView`). They follow the ABIs in `@omegafi/shared`.
- Errors: `{ "error": "<Code>", "message": "...", ...details }` with a matching HTTP status.

| Status | Codes |
|---|---|
| 400 | `InvalidRequest`, `InvalidUrl`, `ForbiddenUrl`, `BadSignature` (malformed) |
| 401 | `Unauthorized` |
| 403 | `BadSignature` (not the strategy's signer) |
| 404 | `NotFound`, `UnknownStrategy` |
| 409 | `SignalInFlight` |
| 413 | `TooLarge` (bodies over 16 KiB) |
| 422 | `RangeRefused`, `SimulationFailed`, `NoSigner`, `Reverted` |
| 429 | `RateLimited`, `TooManyWebhooks` |
| 502 | `UpstreamError`, `SendFailed` |
| 503 | `RelayerDisabled` |

The examples below use `API=http://127.0.0.1:8787`.

## Read endpoints

### `GET /health`

```sh
curl $API/health
```

```json
{ "ok": true, "webhooks": 0, "chainId": 1301, "blockNumber": "1234567",
  "relayer": "0x…", "relayerBalanceEth": "0.5", "keeper": false, "pendingDeliveries": 0 }
```

### `GET /strategies`

The leaderboard: every strategy with its scorecard (`OmegaLens.leaderboard()`).

```sh
curl $API/strategies
```

```json
{ "strategies": [ { "id": "4", "poolId": "0x…", "currency0": "0x…", "currency1": "0x…", "fee": 500,
    "policyName": "…", "curator": "0x…", "signer": "0x…", "tickLower": -195540, "tickUpper": -194460,
    "totalShares": "…", "lastRebalance": 1764800000,
    "score": { "alphaBps": "12", "feeAprBps": "850", "timeInRangeBps": "9100", "tvl1": "…", "inRange": true, "…": "…" } } ] }
```

### `GET /strategies/:id`

```sh
curl $API/strategies/4
```

`{ "strategy": { … } }`, or `404 UnknownStrategy`.

### `GET /positions/:address`

Every strategy the wallet holds shares in, with token amounts and value in token1.

```sh
curl $API/positions/0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

```json
{ "address": "0x7099…79C8", "positions": [ { "id": "4", "shares": "…", "amount0": "…", "amount1": "…", "value1": "…" } ] }
```

### `GET /markets/:poolId`

Spot tick, TWAP tick, volatility, fee, and whether the price guard is open. `poolId` is the 32-byte pool id
from a strategy.

```sh
curl $API/markets/0x<64 hex>
```

```json
{ "poolId": "0x…", "market": { "sqrtPriceX96": "…", "tick": -195013, "twapTick": -195010, "volTicks": 12, "fee": 500, "withinGuard": true } }
```

### `GET /strategies/:id/would-accept?lower=&upper=`

Dry run for managers: would the vault accept this signed range right now? It runs the vault's own rebalance
code through `OmegaLens.wouldAccept`, so it covers the range rules, the price guard and the cooldown. It does
not check a signature or a deadline.

```sh
curl "$API/strategies/4/would-accept?lower=-195540&upper=-194460"
```

```json
{ "id": "4", "tickLower": -195540, "tickUpper": -194460, "ok": true, "data": "0x" }
{ "id": "4", "tickLower": -195540, "tickUpper": -195480, "ok": false, "reason": "BadRange", "data": "0x…" }
```

`reason` is the vault's custom error name: `BadRange`, `PriceGuard` (with `args: [spot, twap]`),
`RebalanceCooldown`, `PriceUnanchored`, `UnknownStrategy`. An error that is not an OmegaFI one comes back as
`Unknown(0x<selector>)`.

## Relayer

### `POST /signals`

Body: `{ id, tickLower, tickUpper, deadline, signature }`. `id` and `deadline` may be numbers or decimal
strings; `signature` is the 65-byte personal_sign signature of
`autopilot.signalHash(id, tickLower, tickUpper, deadline)`. With the SDK:

```ts
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
const signature = await omega.signRange({ id: 4, tickLower, tickUpper, deadline });
```

```sh
curl -X POST $API/signals -H 'content-type: application/json' -d '{
  "id": "4", "tickLower": -195540, "tickUpper": -194460, "deadline": "1764801000",
  "signature": "0x<130 hex>" }'
```

`202`:

```json
{ "hash": "0x…", "id": "4", "tickLower": -195540, "tickUpper": -194460, "deadline": "1764801000",
  "signer": "0x…", "relayer": "0x…" }
```

`hash` is the transaction the relayer sent. `202` means sent, not mined: watch the hash, or subscribe to the
`Rebalance` webhook.

Before any gas is spent, in this order:

1. **Signer.** The server reads `signalHash` and `signerOf(id)` from the autopilot and recovers the signer.
   Not the strategy's signer: `403 BadSignature`. No signer set: `422 NoSigner`.
2. **One at a time, and not too many.** A relayed transaction for the strategy still pending: `409
   SignalInFlight`. Over the per-strategy limit: `429 RateLimited` with `Retry-After`. Only correctly signed
   requests count towards the limit, so nobody else can use up a manager's budget.
3. **Dry run.** `lens.wouldAccept`. Refused: `422 RangeRefused` with the vault's `reason`.
4. **Simulation** of the exact `rebalanceWithSignal` call from the relayer's account. Reverts (for example
   `SignalExpired`): `422 SimulationFailed` with `reason`.

Only then is the transaction sent, with the values from the request and nothing else.

## Webhooks

Events: `OutOfRange` (hook), `Rebalance`, `Deposit`, `Withdraw`, `Migrate` (vault).

### `POST /webhooks`

Body: `{ url, events: [...], strategyId? }`. Without `strategyId` you get every strategy; for `Migrate` it
matches either side.

```sh
curl -X POST $API/webhooks -H 'content-type: application/json' -H "authorization: Bearer $API_KEY" \
  -d '{ "url": "https://example.com/omegafi", "events": ["OutOfRange", "Rebalance"], "strategyId": 4 }'
```

`201`:

```json
{ "id": "6f1c…", "url": "https://example.com/omegafi", "events": ["OutOfRange", "Rebalance"],
  "strategyId": "4", "secret": "whsec_…", "createdAt": "2026-12-04T10:00:00.000Z" }
```

**`secret` is shown this once.** Store it; it is how you verify deliveries.

Target URLs must be `http(s)`, carry no credentials, and resolve only to public addresses. Loopback, private,
link-local (cloud metadata), CGNAT and reserved ranges are refused with `400 ForbiddenUrl`, both here and again
at connect time for every delivery, so a host that later re-points its DNS at an internal address is refused
too. Redirects are not followed. `ALLOW_LOCAL_WEBHOOKS=1` turns the address checks off for development.

### `GET /webhooks`

```sh
curl $API/webhooks -H "authorization: Bearer $API_KEY"
```

`{ "webhooks": [ { "id", "url", "events", "strategyId", "createdAt" } ] }`. Secrets are never listed.

### `DELETE /webhooks/:id`

```sh
curl -X DELETE $API/webhooks/6f1c… -H "authorization: Bearer $API_KEY"
```

`{ "deleted": true }`, or `404 NotFound`.

### Deliveries

A `POST` to your URL with:

```
content-type: application/json
x-omegafi-event: Rebalance
x-omegafi-delivery: 1301-0x<tx hash>-<log index>
x-omegafi-signature: t=1764800123,v1=<hex>
```

```json
{ "id": "1301-0x…-7", "type": "Rebalance", "chainId": 1301, "strategyIds": ["4"],
  "blockNumber": "1234567", "transactionHash": "0x…", "logIndex": 7,
  "data": { "id": "4", "tickLower": -195540, "tickUpper": -194460, "liquidity": "…", "signal": true } }
```

`data` holds the event's arguments as the contract emitted them:

| Event | `data` |
|---|---|
| `OutOfRange` | `id`, `tick` |
| `Rebalance` | `id`, `tickLower`, `tickUpper`, `liquidity`, `signal` (true: manager-signed) |
| `Deposit` / `Withdraw` | `id`, `user`, `shares`, `amount0`, `amount1` |
| `Migrate` | `user`, `fromId`, `toId`, `sharesIn`, `sharesOut` |

**Verify the signature**: `v1` is the hex HMAC-SHA256 of `` `${t}.${rawBody}` `` under your secret. Use the raw
request body, compare in constant time, and reject old timestamps:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret: string, header: string, rawBody: string): boolean {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

Answer with any `2xx` within 5 seconds. Anything else is retried after 1 s, 5 s, 30 s, 2 min and 10 min (six
attempts in all), each with a fresh timestamp and signature and the same `id`. Deliveries can arrive more than
once or out of order: de-duplicate on `id`.

Limits, stated plainly: the queue is in memory, so retries do not survive a restart; events emitted while the
server is down are not replayed; and events come from polling the chain's head, so a reorg can deliver an event
whose transaction is later dropped. Treat a webhook as a prompt to look at the chain, not as the record.

## Keeper

With `KEEPER=1` (and a relayer key), every `KEEPER_INTERVAL_SEC` the server:

- calls `autopilot.checkpoint()` if `checkpointInterval` has passed since the last one;
- calls `vault.rebalance(id)` for each strategy whose **TWAP** is outside its range, has shares, has no
  signer, and whose rule would pick a different range than it has now.

Each call is simulated first and sent only if the simulation succeeds; `RebalanceCooldown`, `PriceGuard`,
`PriceUnanchored` and the like are logged and retried on a later pass. Both calls are permissionless on-chain,
and the keeper has no privileges: the vault's own rules decide whether anything happens.

`vault.rebalance(id)` applies the strategy's on-chain rule. For a strategy with a signer that would replace the
range its manager chose, so the keeper leaves those alone unless `KEEPER_INCLUDE_SIGNAL_STRATEGIES=1`.

## Tests

```sh
pnpm --filter @omegafi/api typecheck
pnpm --filter @omegafi/api test
```

The unit tests use mocked viem clients and a stub JSON-RPC server; they do not touch a chain or the contracts.
`scripts/e2e-local.ts` is the check against real contracts:

```sh
anvil                                    # terminal 1
pnpm deploy:local                        # repo root
pnpm --filter @omegafi/api e2e:local
```

It deposits through the SDK, signs a range, posts it to an in-process relayer, and checks that the strategy's
range became exactly the signed one, that the relayer paid, that a tampered range was refused, and that a
signed webhook arrived.
