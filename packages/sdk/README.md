# @omegafi/sdk

TypeScript SDK for OmegaFI, for a strategy manager's bot and for anything else that talks to the contracts.
Built on [viem](https://viem.sh) and nothing else. ABIs and addresses come from `@omegafi/shared`.

If you are integrating as a manager for the first time, read the next section, then copy
[`examples/manager-bot.ts`](examples/manager-bot.ts).

## What a manager does

You run a **signal strategy**: your logic stays off-chain and private, and the only thing you publish is a
signed range, "put this strategy's liquidity between tick X and tick Y".

1. The curator of your strategy registers your signing key (`autopilot.setSigner`). You never hold LP funds.
2. When you want to move, you **sign** `(strategy id, tickLower, tickUpper, deadline)`. Signing is free and
   sends nothing.
3. **Anyone** can submit that signature: you, or a relayer that pays the gas for you. The contract checks the
   signature, so whoever submits it cannot change your range.
4. The **vault** then checks the range against public limits, and applies it or refuses it.

The vault's limits on a signed range (`OmegaVault`, default guard):

| Rule | Error if broken |
|---|---|
| Both ticks are multiples of the pool's tick spacing, inside the usable ticks, lower < upper | `BadRange` |
| At most 40 000 ticks wide | `BadRange` |
| The pool's TWAP is at least `max(100, width / 4)` ticks from each edge | `BadRange` |
| Spot price within 100 ticks of the 30-minute TWAP | `PriceGuard(spot, twap)` |
| The pool has liquidity at the current price | `PriceUnanchored` |
| One rebalance per cooldown: 4 hours while the TWAP is in your range, 10 minutes once it is out | `RebalanceCooldown` |

You do not have to re-implement any of this: `wouldAccept` asks the vault itself, for free.

## Install

Inside this monorepo:

```jsonc
// package.json
"dependencies": { "@omegafi/sdk": "workspace:*", "@omegafi/shared": "workspace:*", "viem": "^2" }
```

The package is TypeScript source (no build step), so run your code with `tsx`, or a bundler.

## Quick start

```ts
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDeployment } from "@omegafi/shared";
import { createOmegaClient } from "@omegafi/sdk";

const deployment = getDeployment(1301)!; // or { hook, vault, autopilot, lens } addresses of your own
const publicClient = createPublicClient({ transport: http(process.env.RPC_URL) });
const walletClient = createWalletClient({
  account: privateKeyToAccount(process.env.MANAGER_PRIVATE_KEY as `0x${string}`),
  transport: http(process.env.RPC_URL),
});
const omega = createOmegaClient({ publicClient, walletClient, deployment });

const id = 4n;
const range = await omega.centeredRangeFor(id, 600); // ~600 ticks either side of the TWAP, valid by construction
const result = await omega.proposeAndSubmit({ id, ...range }); // wouldAccept -> sign -> submit
console.log(result.ok ? `moved in ${result.hash}` : `vault would refuse: ${result.reason}`);
```

`walletClient` is optional: reads, previews and events work without one. Any viem client fits, for any chain.

Ids accept `bigint` or `number`. Amounts are `bigint`. Ticks are `number`.

## Reads

| Call | Returns |
|---|---|
| `omega.leaderboard()` | every strategy with its scorecard |
| `omega.strategy(id)` | one strategy: pool, range, signer, shares, pending changes, scorecard |
| `omega.positions(user)` | the wallet's shares, token amounts and value in every strategy |
| `omega.market(poolId)` | `{ sqrtPriceX96, tick, twapTick, volTicks, fee, withinGuard }` |
| `omega.targetRange(id)` | `{ tickLower, tickUpper }` the strategy's on-chain rule would pick now |
| `omega.scorecard(id)` | alpha versus holding, fee APR, time in range, TVL |
| `omega.evidence(fromId, toId, minEdgeBps)` | `{ edgeBps, llrE4, samples, confirmed }`: the auto-follow test |
| `omega.followTarget(user, fromId)` | `{ toId, edgeBps, llrE4 }`; `toId` is `0n` when there is nowhere to go |
| `omega.volumeMap(poolId, firstBand, count)` | token1 volume per price band over the last 24 to 48 hours |
| `omega.guard()` | `{ twapWindow, maxDeviation, cooldown }` |
| `omega.vaultStrategy(id)` | the vault's record, including `key.tickSpacing` |
| `omega.signerOf(id)`, `omega.signalNonce(id)`, `omega.sharesOf(user, id)` | |

Return shapes are the contracts' own structs, typed from the ABIs.

A band `b` of the volume map covers ticks `[b * tickSpacing, (b + 1) * tickSpacing)`. To read 20 bands around
the current price: `omega.volumeMap(poolId, Math.floor(tick / spacing) - 10, 20)`.

## Previews

These run the vault's real code and roll it back, so a quote is what the same transaction would do if nothing
changes in between. They are `eth_call`s: free, and they change nothing.

```ts
const quote = await omega.previewDeposit(id, amount0Max, amount1Max); // { shares, amount0, amount1 }; no approval needed
const out = await omega.previewWithdraw(id, user, shares);            // { amount0, amount1 }
const sharesOut = await omega.previewMigrate(user, fromId, toId, shares);

const verdict = await omega.wouldAccept(id, tickLower, tickUpper);
// { ok: true, data: "0x" }
// { ok: false, reason: "BadRange", data: "0x…" }
// { ok: false, reason: "PriceGuard", args: [spot, twap], data: "0x…" }
```

`reason` is the vault's custom error name, decoded from its ABI: `BadRange`, `PriceGuard`, `RebalanceCooldown`,
`PriceUnanchored`, `UnknownStrategy`. An error that is not an OmegaFI one is reported as
`Unknown(0x<selector>)`, with the raw bytes in `data`.

`wouldAccept` covers everything the vault checks. It does not check your signature or deadline; the autopilot
does that when the signal is submitted.

## Manager actions

```ts
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600); // the signal expires after this
const signature = await omega.signRange({ id, tickLower, tickUpper, deadline });

// pay the gas yourself…
const hash = await omega.submitRange({ id, tickLower, tickUpper, deadline, signature });

// …or hand it to a relayer and pay nothing (see apps/api)
await fetch(`${RELAYER}/signals`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ id: id.toString(), tickLower, tickUpper, deadline: deadline.toString(), signature }),
});
```

- **`signRange`** reads `autopilot.signalHash(id, tickLower, tickUpper, deadline)` from the contract and signs
  it with personal_sign (EIP-191). Reading the hash on-chain means the chain id, the autopilot address and the
  strategy's nonce are the contract's own, so they cannot be stale or mistyped. Pass `account` to sign with a
  key other than the wallet client's.
- **`submitRange`** simulates `rebalanceWithSignal` and then sends it. A signal the contracts would refuse
  fails in simulation and costs no gas.
- **`proposeAndSubmit({ id, tickLower, tickUpper, deadline?, ttlSeconds? })`** does `wouldAccept`, then
  `signRange`, then `submitRange`. If the vault would refuse, it returns `{ ok: false, reason }` and signs and
  sends nothing. The default deadline is the latest block's timestamp plus `ttlSeconds` (600).

Things worth knowing:

- **Each signature works once.** The hash includes the strategy's nonce, which goes up by one with every
  applied signal. After a rebalance, sign again.
- **Keep deadlines short.** A signature is a standing order until its deadline or until the nonce moves. If you
  sign a range and do not submit it, anyone who obtains the signature can submit it for you while it is valid.
- **The key must be the strategy's signer** (`omega.signerOf(id)`). Changing the signer of a strategy that has
  LPs takes 2 days (`strategy(id).pendingSigner` / `signerEta`).
- When a call reverts, `revertReason(error)` gives the custom error name even where viem cannot, for example a
  vault `BadRange` that bubbled up through the autopilot.

### Signing offline

`computeSignalHash` reproduces the contract's hash with no RPC call:
`keccak256(abi.encode(chainId, autopilot, id, nonce, tickLower, tickUpper, deadline))`.

```ts
import { computeSignalHash, recoverSignalSigner } from "@omegafi/sdk";

const hash = computeSignalHash({ chainId: 1301, autopilot, id, nonce, tickLower, tickUpper, deadline });
const signature = await account.signMessage({ message: { raw: hash } });
(await recoverSignalSigner(hash, signature)) === account.address; // what the autopilot checks
```

`nonce` is `autopilot.signalNonce(id)`. Sign the raw 32 bytes (`{ raw: hash }`), not the hex string as text.

## Building a range

```ts
import { centeredRange, checkSignedRange, tickToPrice, priceToTick, alignTick } from "@omegafi/sdk";

centeredRange(twapTick, halfWidthTicks, spacing, { maxDeviation }); // -> { tickLower, tickUpper }
```

`centeredRange` returns a range of about `halfWidthTicks` either side of the TWAP that passes the vault's rule
for signed ranges: edges rounded outwards to the tick spacing, and widened where needed so the TWAP is at least
`max(maxDeviation, width / 4)` from each edge. It is never narrower than you asked and at most a few spacings
wider. It throws a `RangeError` if no such range exists (wider than 40 000 ticks, or off the end of the usable
ticks). `omega.centeredRangeFor(id, halfWidthTicks)` fetches the TWAP, spacing and guard for you.

To place a range that is not centred, build it yourself and test it with `checkSignedRange({ tickLower,
tickUpper, twapTick, spacing })`, an offline copy of the vault's range rule. It knows nothing about the price
guard or the cooldown, and the vault is the authority: confirm with `wouldAccept` before signing.

| Helper | |
|---|---|
| `tickToPrice(tick, decimals0, decimals1)` | price of token0 in token1, in whole tokens |
| `priceToTick(price, decimals0, decimals1)` | the tick at or just below that price (not aligned) |
| `alignTick(tick, spacing, "floor" \| "ceil" \| "nearest")`, `floorTick`, `ceilTick`, `isAligned` | rounding is towards negative infinity for `floor`, so negative ticks behave like Uniswap's |
| `minUsableTick(spacing)`, `maxUsableTick(spacing)` | |
| `sqrtPriceX96ToPrice(sqrtPriceX96, decimals0, decimals1)` | approximate, for display |

token0 and token1 are the pool's currencies in address order (`strategy.currency0` / `currency1`). If the token
you think of as the quote is token0, the price you want is `1 / tickToPrice(...)`, and a higher price means a
lower tick.

## Events

```ts
const stop = omega.watch({
  id: 4n, // optional: only this strategy (for migrations: either side)
  onOutOfRange: (log) => console.log("stopped earning at tick", log.args.tick),
  onRebalance: (log) => console.log(log.args.tickLower, log.args.tickUpper, log.args.signal),
  onDeposit: (log) => {},
  onWithdraw: (log) => {},
  onMigrate: (log) => {},
  onCheckpoint: (log) => {},
  onError: (error) => console.error(error),
});
stop(); // unsubscribe
```

Only the handlers you pass are subscribed. `OutOfRange` is emitted by the hook when a swap moves the pool's
spot price out of a strategy's range; `Rebalance`, `Deposit`, `Withdraw` and `Migrate` by the vault;
`CheckpointWritten` by the autopilot. Each `log` is viem's decoded log (`args`, `blockNumber`,
`transactionHash`, …).

`OutOfRange` fires on the spot price. The shorter 10-minute cooldown applies once the TWAP has left the range,
which comes later, so a bot should treat the event as a prompt to re-check, and keep a timer as well: events
are polled from the RPC and are not replayed after a disconnect.

## LP actions

```ts
const quote = await omega.previewDeposit(id, amount0Max, amount1Max);
await omega.deposit({ id, amount0Max, amount1Max, minShares: (quote.shares * 995n) / 1000n, approve: true });

await omega.withdraw({ id, shares });                       // optional: amount0Min, amount1Min, to
// note: fees vest over 7 days from entry; an early withdrawal leaves the unvested part behind.
// previewWithdraw already shows what you would actually receive.
await omega.migrate({ fromId, toId, shares, minSharesOut }); // switch strategy without withdrawing
await omega.setAutoFollow({ enabled: true, minEdgeBps: 200, maxLossBps: 50 });
await omega.follow({ user, fromId });                        // keeper: move an opted-in user, if the evidence is there
```

Each returns the transaction hash after simulating the call; `await omega.waitForReceipt(hash)` waits for it.

**Token approvals go to the vault** (`deployment.vault`), not the hook. `deposit({ approve: true })` approves
whatever allowance is missing, or do it yourself:

```ts
await omega.ensureAllowance(token, amount); // approves the vault only if needed, waits for it to be mined
await omega.approveVault(token);            // unlimited approval
await omega.allowance(token, owner);
```

A strategy's first deposit must come from its curator (`NotSeeded` otherwise). Set `minShares` /
`minSharesOut` from a preview: they are your protection against anything that happens between your quote and
your transaction.

## The example bot

[`examples/manager-bot.ts`](examples/manager-bot.ts) is a complete manager: on `OutOfRange`, and every five
minutes, it reads the market, picks a range with a private function, dry-runs it with `wouldAccept`, signs and
submits.

```sh
RPC_URL=https://sepolia.unichain.org MANAGER_PRIVATE_KEY=0x… STRATEGY_ID=4 pnpm --filter @omegafi/sdk example:bot
```

Replace `chooseRange` with your model. Keep the key in the environment or a secret manager, never in the code.

## Tests

```sh
pnpm --filter @omegafi/sdk typecheck
pnpm --filter @omegafi/sdk test
```

The tests cover the signal hash and signature round trip, the range helpers (including negative ticks), error
decoding and the client's call sequences against mocked viem clients. They do not run against the contracts;
`apps/api/scripts/e2e-local.ts` does that on a local anvil.
