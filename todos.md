# Open decisions

Everything from the Dec 4 audit that could be fixed without a product or design call is already fixed in the code. What is left here needs one of us to choose. Each item says what is wrong, why it matters, the ways to fix it, and the one I would pick.

Two groups of tests in `contracts/test/AuditPoC.t.sol` go with this file:

- `test_fixed_*` are regression tests for what was fixed.
- `test_open_*` reproduce the problems below. Each passes while its problem exists, so when an item is implemented its test should start failing.

Run them with `cd contracts && forge test --match-path test/AuditPoC.t.sol -vv`.

Two terms used throughout:

- **Guard:** the hook's check that the pool price (spot) is within `maxDeviation` ticks of its own 30-minute average (the TWAP). The default is 500 ticks, about 5.1%.
- **Dead pool:** a pool where no strategy's range contains the current price, so nothing can be traded in it.

## Summary

Sizes are my estimates.

| # | Decide | Suggested answer | Size | Before the demo? |
|---|---|---|---|---|
| 1 | Where the price comes from when a pool is thin or empty | Full-range backstop strategy in every pool now; external oracle later | 1 hour | Yes |
| 2 | What migrate does with tokens that don't fit the destination | Swap the unfit part at the migrator's cost | 1 day, needs #9 | Decide yes, build if time |
| 3 | How a strategy gets back to the right token mix | Seed the backstop at 30 times the narrow strategies now; range orders later | 1 hour now, 2 days later | The seed, yes |
| 4 | Guard band and TWAP window | 100 to 150 ticks | One owner call | Yes |
| 5 | What strategies are ranked on | Net return against holding; fee APR as a second number | 1 day | Yes, it is the core claim |
| 6 | Limits on signed (AI) ranges | Per-strategy min and max width, max shift, cooldown | Half a day | Only if AI signals stay in |
| 7 | How volatility is measured | Per time, then recalibrate; or relabel Adaptive | Half a day, needs #9 | Only if Adaptive is in the story |
| 8 | Keys and admin powers | Separate signer key now; call the rest "testnet setup" | 30 minutes | Yes |
| 9 | Room in the hook's bytecode | Move the view functions out of the hook | Half a day | Only if 1b, 2, 3a or 7 go in |
| 10 | What gets built in the days left | One keeper script instead of the NestJS backend | Decision only | Yes, first |
| 11 | Demo setup | Capped faucet, demo values, rehearsal on a fresh deployment | Half a day | Yes |

---

## 1. Where the price comes from when a pool is thin or empty

**Problem.** The hook's only price reference is its own pool's TWAP, and outsiders cannot add liquidity. All depth in a pool is at most four strategies. When the market leaves every range the pool is dead: anyone can move its price for free, and 30 minutes later the TWAP agrees with them.

**Why it matters.** This was the worst finding. An attacker walked the price, made a strategy rebalance around the fake price and sold into it, taking 60% of the strategy at no cost. Pool B as the deploy script seeds it (±400 and ±600 ticks) is dead after a 6% move.

**Already done.** `rebalance` and migrating into a strategy now revert with `DeadPool` when nothing is in range (`test_fixed_freePriceWalk_*`). That removes the free attack but fails closed: after such a move nobody can rebalance there, curator included (`test_open_deadPoolStrategiesAreStuck`). LPs can still withdraw. A pool with only dust in range passes the check and is still cheap to push.

**Options.**

- **a. Backstop strategy.** Every pool gets a full-range strategy with real TVL. The pool is never empty, pushing the price costs real money, and rebalance swaps have someone to trade with. No contract change: one `createStrategy` and one seed deposit in `01_DeployOmega.s.sol`. It still relies on arbitrage to keep the price honest.
- **b. External oracle.** Add Chainlink or Pyth as a second guard on rebalance and migrate. This is the real fix for production. The test tokens have no feed, so the demo would need a mock, and the hook has no bytecode room for it (#9).
- **c. Open the pools.** Drop the `beforeAddLiquidity` revert and let outside LPs in. Deeper pools and ordinary arbitrage, but the "fully curated pool" pitch changes.
- **d. Trusted keeper.** Only the curator may rebalance a dead pool, using an off-chain price. Simple, and exactly the trust the pitch says is not needed.

**Suggested.** (a) now, with a full-range strategy added to pool B and to pool A. Put (b) on the roadmap slide.

## 2. What migrate does with tokens that don't fit the destination

**Problem.** `migrate` adds as much of the incoming bundle as fits the destination's range and parks the rest in the destination's idle balance, then mints shares for the full value. A migrator can hand a strategy one-sided inventory and withdraw its working liquidity in exchange.

**Why it matters.**

- **Griefing.** In `test_open_migrateHollowsOutDestination` a strategy lost 83% of its working liquidity for an attacker cost of 1.03 tokens. Its value was unchanged, but it earns on a fraction of its capital, and because it is still in range only the curator can rebalance it.
- **A free swap.** The exchange happens at the pool's price with no fee and no price impact. Anyone holding a stale-price advantage can use it in any size.

**Already done.** The pricing itself: the bundle is now valued at spot and at the TWAP and the lower result wins, so pushing spot no longer mints cheap shares (`test_fixed_migratePushedSpot_*`).

**Options.**

- **a. Pro-rata only.** Accept from the bundle only what matches the destination's current mix and return the rest to the user. Nothing to value, nothing to grief. But a one-sided bundle (the "my strategy is out of range, move me" case) cannot migrate at all, and the headline "net ERC-20 transfer: 0" becomes "leftovers come back to you".
- **b. Swap the unfit part.** Inside `migrate`, swap the leftover to the destination's ratio through the pool, bounded by the guard band, at the migrator's cost. `minSharesOut` protects the migrator. This is what the app's demo mode already assumes ("pool fee on the tiny ratio-fix swap"). It needs bytecode room (#9) and shares the counterparty problem in #3.
- **c. Cap the idle share.** Revert if more than, say, 20% of the bundle would go idle. About 100 bytes. It also blocks many honest migrations, because narrow ranges change their token mix quickly.
- **d. Migration fee.** Charge the pool fee on the unfit part and pay it to the destination's holders. Compensates rather than prevents.

**Suggested.** (b). If there is no time before the demo, leave it as it is and do not claim strategies cannot be griefed.

## 3. How a strategy gets back to the right token mix

**Problem.** To recentre, a strategy swaps roughly half its tokens through its own pool. The only counterparties there are its sibling strategies.

**Why it matters.** After the fixes the swap cannot leave the guard band and will not trade into an empty pool. What remains:

- At the deploy script's proportions (Tight 134 per side, Wide 206) an honest rebalance leaves 60% of the strategy idle and moves the pool 325 ticks (`test_open_rebalanceSwap_deployedProportions`).
- When a strategy is as big as its pool, whoever calls `rebalance` can trade the pool back afterwards and keep 0.6% of the strategy (`test_open_rebalanceSwap_strategyAsBigAsItsPool`).
- Every rebalance pays the pool fee to the siblings, which raises their fee APR at the rebalancer's expense.
- The two swap passes overshoot and swing back when the swap's own price impact is large, which is why so much is left idle. Measured with Tight at 100 per side and Wide (±6000 ticks) at a multiple of that: 10 times leaves 72% idle, 30 times 8%, 100 times under 1%.

**Options.**

- **a. Range orders instead of a swap.** Place what the strategy holds as a base range around the price plus a one-sided range with the surplus, and let traders convert it. No fee, no price impact, nothing to back-run. Needs two positions per strategy, more bookkeeping and bytecode room (#9).
- **b. Size the swap to the depth.** Keep the in-pool swap but cap its impact much tighter than the guard (for example 50 ticks) and let keepers finish over several calls. Small change, slow, still pays siblings.
- **c. Swap elsewhere.** Route to outside liquidity with an oracle minimum. Best execution. Needs a router and an oracle, and the test tokens have no outside market.
- **d. Seed for it.** Make the wide or backstop strategy in each pool at least 30 times the TVL of the narrow ones, so their rebalances have enough depth to complete (figures above). This changes the TVLs the app shows.
- **e. Damp the loop.** Swap only part of the computed amount per pass and run more passes, so it converges instead of swinging. A few lines, more gas per rebalance, and it does not remove the fee or the back-run.

**Suggested.** (d) in the deploy script now, using the backstop from #1 as the deep side, and (a) as the design to present. Add (e) if rebalances still leave too much idle in rehearsal.

## 4. Guard band and TWAP window

**Problem.** Everything guarded trusts spot within 500 ticks (5.1%) of the TWAP. That is loose, especially for the 0.05% pool.

**Why it matters.** The band is still the limit on how far a rebalance swap may trade from the TWAP, how stale a price a migration can use while the market is moving, and what a user can lose inside their slippage setting.

**The trade-off.** A tighter band blocks more often, because the TWAP lags real moves. With the 30-minute window and a 150-tick band, a 4.5% jump blocks rebalancing for about 20 minutes.

**Options.**

- **a.** One global band of 100 to 150 ticks.
- **b.** A guard per pool: tight for 0.05%, looser for 0.30%. Needs storage and bytecode room (#9).
- **c.** Keep 500 for the demo.

**Suggested.** (a) now. It is one owner call, `setGuard(window, maxDeviation)`, with no redeploy. The contract now accepts a window of at least 5 minutes and a deviation of 1 to 500 ticks. For a live demo see #11.

## 5. What strategies are ranked on

**Problem.** `recommend()` and auto-follow rank by gross fee APR.

**Why it matters.**

- **It ranks narrowness.** A narrower range earns more fees per dollar while in range, whatever it loses against holding and on rebalances. On a fresh run of the deploy script `recommend()` returns Tight for all four strategies, so auto-follow herds everyone into the riskiest one.
- **It can be steered.** A donation counts as fees, and whoever holds most of a strategy gets most of it back. In `test_open_donationFlipsRecommendation` it cost 0.40 tokens to have an opted-in user moved into a pool with no volume. The user's slippage limit and allowed list now bound the damage, not the ranking.

**Already done.** Fee APR reads 0 until one checkpoint interval of history exists, so a burst in a fresh window cannot rank a strategy first.

**Options.**

- **a. Net return against holding.** Checkpoint each strategy's holdings per share in both tokens, uncollected fees included. Score = value of today's holdings divided by value of the checkpointed holdings, both at today's TWAP, minus one. That captures fees, rebalance losses and range losses. The inputs already exist in `CuratorAutopilot` (which has 8 KB of room).
- **b. Harden fee APR.** Add a minimum TVL, rank on the median of the per-interval figures so one burst cannot dominate, and read only from checkpoints so nothing done in the current transaction counts.
- **c. Both.** Rank on (a) with the median rule from (b), and show fee APR next to it.

**Suggested.** (c). "Where your liquidity performs best" is the product's main claim, so this is worth a day.

## 6. Limits on signed (AI) ranges

**Problem.** A signed range must be tick-aligned, at most 40,000 ticks wide and contain the TWAP. Nothing limits how narrow it is, how far it moves from the previous range, or how often it changes.

**Why it matters.** The signer can no longer make the strategy swap outside the guard band, and a new signer waits out the upgrade delay. But a bad or mistaken signal can still pick a one-spacing range that is out of range after the next trade, a 40,000-tick range that earns almost nothing, or a new range every block, each paying swap fees.

**Options.** Per-strategy bounds, stored in `CuratorAutopilot` and changed only through the timelock: minimum width, maximum width, maximum shift of the centre per signal, and a cooldown between signals. Checked before the hook is called, so no hook bytecode.

**Suggested.** Do it if AI signals stay in the demo. Starting values for AI Pilot: width 400 to 4,000 ticks, shift at most 400 ticks, cooldown 5 to 15 minutes. The values are the decision.

## 7. How volatility is measured

**Problem.** `volTicks` is an average of the tick move per swap, not per unit of time.

**Why it matters.** The same 200 tokens read 471 as one swap and 16 as 200 swaps, and 40 dust swaps reset it to 0 (`test_open_volatilityDependsOnHowTradesAreSplit`). In the seeded deployment it reads 25. With the multiplier of 3 that gives 75, below the 600-tick floor, so "Adaptive" is a static ±600 range.

**Options.**

- **a. Measure per time.** Use the tick change between oracle observations (at least 60 seconds apart) and recalibrate the multiplier. The oracle library compiles into the hook, so this needs room (#9).
- **b. Relabel.** Keep the code and describe Adaptive as static until volatility spikes.
- **c. Drop Adaptive** and use StaticWidth at a different width.

**Suggested.** (a) if Adaptive is part of the demo story, otherwise (b).

## 8. Keys and admin powers

**Problem.** One key is owner, curator of all four strategies and AI signer (the deploy script's default is `AI_SIGNER = deployer`). Owner actions are instant, and the autopilot can never be replaced (`setAutopilot` works once).

**Why it matters.** The signer key will sit on a server. If it is also the owner key, losing it loses everything. The pitch says LPs do not have to trust anyone.

**Options.**

- Separate keys per role before deploying (`AI_SIGNER` in `contracts/.env`, the `curator` argument of `createStrategy`).
- Owner as a multisig, or behind a timelock.
- A way to replace the autopilot behind a long delay.
- Accept the current setup for the hackathon and say so.

**Suggested.** A separate signer key now. Describe the rest as testnet setup in the README.

## 9. Room in the hook's bytecode

**Problem.** `CuratorHook` is 24,111 bytes. The limit is 24,576, so 465 bytes are left.

**Why it matters.** Options 1b, 2b, 3a and 7a all add code to the hook.

**Options.**

- **a. Lower `optimizer_runs`.** Measured: 200 to 1 frees only 175 bytes. Not enough on its own.
- **b. Move the views out.** `getStrategy`, `oracle` and `allStrategies` can be served from the autopilot or a small lens contract reading the hook's storage.
- **c. Slimmer base contracts.** Replace OpenZeppelin `Ownable` with a minimal owner.
- **d. A third contract** for the rebalance path, called by the hook.

**Suggested.** (b) first, then (c).

## 10. What gets built in the days left

**Problem.** The demo script depends on things that do not exist yet: a keeper (rebalance, checkpoints, auto-follow), the AI agent, a price-path simulator and an indexer (activity history, P&L). `apps/api` has not been started. V3 import and the successor-hook migration, the original thesis in `conversation.MD`, are unbuilt and first on the cut list. `Execution.MD` §3.1 onwards still describes the design from before the build.

**Why it matters.** Code freeze is Dec 10. The churn script only trades back and forth, so every strategy stays 100% in range, nothing rebalances, and no signal is ever sent.

**Options.**

- **a. One keeper script.** A single TypeScript script on a timer, reusing `apps/web/src/lib/live` and viem. It checkpoints, rebalances what is out of range, calls `follow` for a demo wallet, and asks Claude for a range, validates it and submits the signal, writing the rationale to a JSON file the app reads. Replace `02_Churn` with a price-path replay.
- **b. The planned NestJS backend** with Postgres and an indexer.
- **c. Cut AI signals** and keep the keeper only.

**Suggested.** (a), with V3 import on the vision slide only. Then rewrite `Execution.MD` to match what will be shown.

## 11. Demo setup

**Problem and why it matters.**

- **Public mint.** mWETH and mUSDC can be minted by anyone, so pushing a pool off its TWAP is free. That blocks Migrate and Rebalance for everyone until someone pushes it back.
- **Delays.** The upgrade delay is now a deploy setting (`UPGRADE_DELAY`, default 2 days). A new signer waits the same delay once a strategy holds deposits, so the signer has to be set at deploy time.
- **Numbers.** Fee APR depends entirely on scripted volume. The deploy script's churn is large against the TVL and gives hundreds of percent once the first interval has passed.
- **Guard timing.** With a 30-minute TWAP a price shock blocks rebalancing for many minutes, which is too long for a live demo.

**Options.**

- A faucet with a per-address cap and owner-only mint; or a demo on a local fork; or public mint plus a reset script and a spare deployment.
- Demo values: `UPGRADE_DELAY=300`, a shorter `CHECKPOINT_INTERVAL`, smaller churn, and `setGuard(5 minutes, 150)`.

**Suggested.** The capped faucet, the demo values above, and a rehearsal on a fresh deployment the day before.
