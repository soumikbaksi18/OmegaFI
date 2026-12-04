# OmegaFI

**A marketplace for liquidity managers, built on a Uniswap v4 hook.**
Managers compete to grow LPs' money. The contracts measure who is really winning, on-chain. LPs can move between managers in one transaction, without withdrawing.

---

## Who it's for

A Uniswap pool has two kinds of participants. **Traders** swap one token for another. **Liquidity providers (LPs)** deposit the tokens that traders swap against, and earn a fee on every swap. One wallet can do both, but they are different roles.

OmegaFI serves two groups:

| User | Who they are | What they get from OmegaFI |
|---|---|---|
| **LPs** (main customer) | People and funds who deposit tokens to earn trading fees | Their money is actively managed, they see honest performance numbers, and they can switch managers in one click |
| **Managers** | Quants, trading teams, AI agents and existing LP managers | LP capital without building a vault, a track record nobody can fake, and fees for real results |

**Traders are not OmegaFI users.** They swap on Uniswap as usual. They benefit indirectly, because well-placed liquidity gives them better prices and less slippage. Their swaps are what pay LPs.

## The main pain point

> **LPs can't tell which liquidity manager is actually making them money, and once they've chosen one, leaving is expensive.**

So most LPs either manage their ranges themselves and lose money, or hand their funds to a manager they can't verify and can't cheaply leave. OmegaFI fixes both halves: **verified performance**, and **switching in one transaction**.

---

## The problem in detail

Providing liquidity on Uniswap means depositing two tokens (say ETH and USDC) so traders can swap against them. Every swap pays a fee, and those fees go to the liquidity providers (LPs).

Since Uniswap v3, LPs choose a **price range**. A narrow range earns far more fees per dollar, but only while the price stays inside it. When the price moves out, the money stops earning and has to be moved by hand.

This creates four problems:

1. **Ranges need constant care.** Most people can't watch prices all day, so their positions drift out of range and earn nothing. Studies of Uniswap v3 found that roughly half of LPs would have done better just holding their tokens.
2. **Managers can't be verified.** LPs hand their money to managers such as Arrakis or Gamma. Those managers run their strategies privately and report their own performance numbers.
3. **Switching managers is expensive.** Leaving one manager for another means withdrawing, swapping, re-depositing, and paying gas and slippage each time. So people stay with bad managers, and managers face little real competition.
4. **Good strategists have no way in.** A quant with a strong model has to build and secure an entire vault before anyone can deposit with them.

## The solution

OmegaFI is **one shared layer that holds all the liquidity**, with **many managers running strategies on top of it**.

```
                        LPs deposit once
                              │
        ┌─────────────────────▼─────────────────────┐
        │   OmegaFI shared layer (vault + hook)      │
        │  holds all funds · measures performance    │
        │  checks every manager action · moves LPs   │
        └──────┬──────────────┬──────────────┬──────┘
               │              │              │
          Strategy A     Strategy B     Strategy C   ← run by different managers
               │              │              │
        ┌──────▼──────────────▼──────────────▼──────┐
        │        Uniswap v4 pools (PoolManager)      │
        └────────────────────────────────────────────┘
```

- **Managers** send decisions ("put the liquidity between price X and Y"). They never hold LP money.
- **The shared layer** is two contracts. The **vault** holds the funds and checks every decision against public safety limits. The **hook** guards the pools and records each strategy's real performance on every swap.
- **LPs** pick a strategy, can see how every strategy really performs, and can switch between strategies in one transaction.

## How it works

### For LPs

1. **Deposit** into any strategy and receive shares. Each strategy is first seeded by its curator, so no outside LP is ever the first one into an empty pool.
2. **Compare** strategies on an honest scoreboard. Every number is computed on-chain from the pool's own swaps and the vault's own balances, not reported by the manager.
3. **Switch** to another strategy in one transaction (`migrate`). Nothing is withdrawn and no tokens leave the system. The part of your position that already matches the new strategy's token mix moves for free. Only the part that has to change mix pays the normal pool fee, and that fee goes to the LPs already in the strategy you join.
4. **Automate** with auto-follow (optional). Set a rule such as "move me if another strategy beats mine by 2% a year, and the move costs me at most 0.5%". OmegaFI moves you only when a statistical test over the on-chain history confirms the other strategy keeps winning. One lucky day never moves anyone.
5. **Leave** at any time. Your principal is never locked, and withdrawals work even when everything else is paused by the price guard.
6. **Bring a Uniswap v3 position** with the importer: one transaction empties it, deposits what fits the strategy's token mix, and refunds the rest.

**Loyalty reward (fee vesting):** the fees you earn unlock over 7 days, counted from when you entered OmegaFI. If you withdraw before then, the part still locked stays in the strategy for the LPs who remain. Switching strategies inside OmegaFI keeps your clock running and forfeits nothing. Only fees are ever at stake: a withdrawal always returns your principal. You're free to move inside OmegaFI, and rewarded for staying in it.

### For managers

Managers build strategies in one of two ways:

| | Signal strategy | Rule strategy |
|---|---|---|
| **Where the logic runs** | Off-chain, private (AI, quant model, anything) | On-chain, as a small public contract |
| **What goes on-chain** | Only signed ranges | The rule itself |
| **Best for** | Professional managers protecting their edge | Simple, transparent strategies |

**Integration points:**

- **Contracts (source of truth):** set a signing key and submit signed ranges. Anyone can relay a signed range, so a manager never needs to hold gas. Once a strategy has LPs, a new signing key takes effect only after a 2-day public delay.
- **Listing a strategy (`ManagerRegistry`):** post a bond in ETH, name an approved pool, a rule contract and your performance fee (at most 20% of new alpha, fixed for good), and you are the strategy's curator. You seed it with the first deposit. The bond comes back 7 days after you ask to retire; until then governance can slash it.
- **OmegaLens (free reads):** preview exactly what an action would do before sending it, read the leaderboard, and check whether a range would be accepted. See [Contracts](#contracts).
- **Events:** the contracts announce what matters. The hook emits `OutOfRange` ("your range stopped earning"); the vault emits deposits, withdrawals, migrations and rebalances.
- **SDK (`@omegafi/sdk`, TypeScript on viem):** read the leaderboard and markets, dry-run a range, sign and submit it, deposit, withdraw and migrate, and subscribe to events. `packages/sdk/examples/manager-bot.ts` is a complete manager bot in about 40 lines.
- **API server (`@omegafi/api`):** a gasless relayer (managers sign, the relayer pays gas), signed webhooks for OmegaFI events, read endpoints and an optional keeper loop. It helps but is never required. The contracts verify every signature and validate every range, so the relayer can't alter a manager's decision; it checks the signer before spending gas.
- **Automation without servers:** `OmegaReactive` (on Reactive Network) listens for the hook's `OutOfRange` events and asks `OmegaKeeper` to rebalance the strategy once the vault allows it, and to write scorecard checkpoints on a timer. The keeper has no privileges: the vault's own rules decide whether anything happens. Built and tested locally; not yet run on Reactive's network.

**Why managers join:** they keep their strategy private, build a track record nobody can fake, and reach LPs without building or securing a vault. They are paid a performance fee only for real results: a share of the alpha their strategy produces over simply holding, counted against a high-water mark so the same ground is never paid for twice. Scorecards show alpha after that fee.

### Why LPs can trust strategies they can't see

LPs don't need to read a manager's code. They rely on three things:

1. **Public limits.** Every range a manager sends is checked by the vault. It must be properly aligned, within a maximum width, and hold the pool's average price at least a quarter of the range's width from either edge. The pool price must be calm at that moment, and a strategy can only be moved once per cooldown. A bad or hacked manager can only choose among safe options, and only so often.
2. **Public results.** Performance is measured on-chain by OmegaFI's contracts, not reported by the manager.
3. **Free exit.** Strategy changes are announced 2 days ahead, and LPs can always leave or switch.

## What makes OmegaFI different

**Proof of Alpha: strategies are ranked by whether they beat just holding.**
Most products show fee APR. A strategy can earn high fees and still lose money as prices move. OmegaFI compares each strategy against simply holding the same tokens, and ranks them on that. Fees, impermanent loss and rebalancing costs all end up in that one number, and it is computed on-chain.

**Free switching creates real competition.**
Because every strategy lives inside one shared layer, moving between them costs almost nothing. Bad strategies lose their LPs quickly, and good ones attract them.

**The volume map: data only a hook can produce.**
The hook sees every swap, so it records how much traded in each price band over the last 24 to 48 hours. Any manager can read it. OmegaFI's own Volume Seeker strategy combines it with the pool's liquidity in each band and places its range where trading per unit of liquidity has been highest. That is often not simply where volume is highest, because a crowded band splits its fees among more liquidity.

**Scout sleeve: a slice in the pair's other fee tier, with a safety net.**
A strategy can say, before it takes any LPs, that it may place up to 20% of its funds in another listed strategy of the same pair, typically in the pool with the other fee tier, when that is where the fees are. LPs opt in by choosing such a strategy. Sending the slice out is a migration like any LP's: no tokens move, and both pools must pass the price guard. The slice comes back when its manager calls it, and anyone can bring it back once it has been out for the strategy's time limit or has lost more than its stop-loss. LPs can deposit and withdraw the whole time; their part of the slice goes in and comes out with them.

**Dynamic fees.**
In a pool created with a dynamic fee, the hook sets the swap fee from the volatility it measures: 0.05% when the market is calm, rising to at most 1% when it is moving, which is when LPs lose most to arbitrage.

## How OmegaFI compares

| | Arrakis / Gamma | OmegaFI |
|---|---|---|
| Who manages | One company | Many managers competing |
| Strategy logic | Private, off-chain | Private (signal) or public (rule), the manager's choice |
| Performance numbers | Reported by the manager | Measured on-chain, versus just holding |
| Switching managers | Withdraw everything and redeposit | One transaction, no withdrawal |
| Automated switching | No | Auto-follow, only on strong evidence |
| Main customer | Token projects (Arrakis), DEX partners (Gamma) | Any LP, and any strategist |

Arrakis and Gamma are managers. OmegaFI is the place where managers like them can compete.

## Contracts

| Contract | Role |
|---|---|
| **CuratorHook** | The gate and the measuring instrument. Lets only the vault add liquidity, refuses donations, keeps the price oracle, and records each strategy's time in range on every swap. Holds no funds. |
| **OmegaVault** | The shared layer that holds all funds. Runs deposits, withdrawals, migrations, rebalances, fee vesting and sleeves, and validates every range a manager asks for. LP shares are ERC-6909 tokens here. Most of its logic lives in the `VaultLogic` library, which the vault calls in its own context, because one contract cannot exceed 24 KB. |
| **CuratorAutopilot** | Measurement and automation on top: checkpoints, Proof of Alpha scorecards, performance fees, the auto-follow test, relaying signed manager instructions, and timelocked strategy upgrades. |
| **ManagerRegistry** | Owns the vault. Managers list strategies here with a bond; governance approves pools and sets the guard parameters. |
| **Policies** | Rule strategies. Each is a small public contract that picks a range from the market state: full range, fixed width, volatility-adjusted, and Volume Seeker. |
| **V3Importer** | Moves a Uniswap v3 position into a strategy in one transaction. No privileges. |
| **OmegaReactive / OmegaKeeper** | Keeper-less automation through Reactive Network. No privileges. |
| **OmegaLens** | Read-only helper. It holds no money and has no privileges. |

### OmegaLens

A lens contract answers "what would happen if…" without sending a transaction. Apps and bots call it for free with `eth_call`. The web app, the SDK and managers all read from it.

```
OmegaLens
├── leaderboard()                              every strategy and its scorecard, in one call
├── positions(user)                            a wallet's shares, token amounts and value in every strategy
├── market(poolId)                             price, average price, volatility, and whether the price guard is open
├── targetRange(id)                            the range a strategy's rule would pick right now
├── previewDeposit(id, amount0, amount1)       shares you would get and tokens you would pay (no approval needed)
├── previewWithdraw(id, user, shares)          tokens you would get
├── previewMigrate(user, from, to, shares)     shares you would get, after any fee on the swapped part
├── wouldAccept(id, lower, upper)              whether a manager's range passes the vault's checks, and if not, why
└── wouldRebalance(id)                         whether a rule rebalance would go through right now
```

**Quotes match execution exactly.** A preview doesn't re-implement the vault's maths. It runs the vault's real code through `OmegaVault.simulate`, which executes the operation, then rolls everything back and returns only the result. So when the Migrate button says you'll get 1,234.56 shares, that is what the same transaction gives you, to the wei, as long as nothing changes in between. The tests check this equality for deposits, withdrawals and migrations.

`simulate` always reverts, so it can never change state, whoever calls it.

## Uniswap v4 features used

### Hook callbacks

OmegaFI uses four of v4's hook callbacks, set in `getHookPermissions()` in `CuratorHook`:

| Callback | When Uniswap calls it | What OmegaFI does |
|---|---|---|
| `afterInitialize` | Once, when a pool is created | Starts the hook's own price oracle for that pool, and sets the starting fee of a dynamic-fee pool |
| `beforeAddLiquidity` | Whenever someone tries to add liquidity | Reverts for everyone except the vault, so all liquidity in OmegaFI pools goes through strategies |
| `afterSwap` | After every trade | Updates the average price and volatility, updates time in range for every strategy, adds the trade to the volume map, updates the fee of a dynamic-fee pool, and emits `OutOfRange` when a strategy stops earning |
| `beforeDonate` | Whenever someone tries to donate to the pool | Always reverts. A donation pays "fees" without any trading, which could be used to fake a strategy's performance |

A v4 hook's permissions are encoded in the last bits of its address, so the hook address is mined to match exactly these four. The deploy script does this with `HookMiner`.

The hook is kept small on purpose, because its code runs on every swap. A strategy's time in range is written to storage only when the price crosses one of its range edges, not on every trade. In the gas test, with every storage slot cold, a swap through an OmegaFI pool with eight strategies costs about 33,000 gas more than the same swap in a pool with no hook, or about 57,000 more on the first swap of each minute, when the oracle stores a new observation. Each extra strategy adds about 1,500.

### v4 core features

| Feature | What OmegaFI uses it for |
|---|---|
| `unlock` and flash accounting | Every deposit, withdrawal, migration and rebalance runs inside one `unlock`. Balances are settled once at the end, which is why migrating between strategies moves no tokens. |
| ERC-6909 claims (`mint` / `burn` on the PoolManager) | Idle tokens and collected fees stay inside the PoolManager as claims instead of being transferred out. |
| Position salt | Each strategy owns its own position, keyed by `salt = strategy id`, so many strategies can share one pool. |
| The vault calls `modifyLiquidity` and `swap` itself | Adding and removing liquidity, and the swap during a rebalance. The hook sees these like any other action, so a rebalance swap is measured by the oracle the same way a trader's swap is. |
| Singleton PoolManager | Every pool lives in one contract, so migrating between pools of the same pair (for example 0.30% to 0.05%) is still one transaction. |
| Dynamic fees (`updateDynamicLPFee`) | In dynamic-fee pools the hook sets the fee from measured volatility, without needing a `beforeSwap` callback. |

LP shares are also ERC-6909 tokens, issued by the vault, with one token id per strategy.

`beforeRemoveLiquidity` isn't needed: outsiders can't add liquidity, so they have none to remove.

## Safety

Each rule below is enforced on-chain and has a test in `contracts/test/`.

| Risk | What stops it |
|---|---|
| Minting shares without paying for them | Every amount is range-checked before it is stored. A fuzz test checks that no deposit, whatever limits it passes, can take out more than it put in. |
| Faking a strategy's fees with a donation | The hook refuses all donations (`beforeDonate`). Fees can only come from real swaps. |
| Pushing the pool price, then acting on it | The hook keeps its own time-weighted average price (TWAP). Deposits, migrations and rebalances are refused while the current price is more than 1% (100 ticks) from the 30-minute TWAP. |
| Acting on a price nobody is trading at | With no liquidity at the current price, both the price and the TWAP can be moved for free. Migrations and rebalances are refused in that state, and a scorecard checkpoint records the strategy as unpriced. |
| Being the first one into an empty pool at a made-up price | A strategy is seeded by its curator. Nobody else can make the first deposit or migrate into an unseeded strategy. |
| Forcing a rebalance by pushing a strategy out of range for one block | Outsiders can rebalance a strategy only after the TWAP itself has left its range. |
| Using migration as a free swap | A bundle that matches the destination's token mix moves free. The part that doesn't is priced at the worse of the current price and the TWAP, and pays the pool fee to the LPs already there. A deposit, migrate, withdraw round trip always loses to swapping in the pool. |
| Diluting the LPs of the strategy someone migrates into | Same rule: neither a pushed price nor a stale TWAP can buy the newcomer more shares. |
| A rebalance dumping tokens into an empty or thin pool | The rebalance swap can't trade further than the guard band from the TWAP, and is skipped when there is no other liquidity. Whatever can't be swapped fairly waits as idle balance. |
| A manager (or stolen manager key) picking a harmful range | The vault validates every signed range: aligned, bounded width, and holding the TWAP at least a quarter of the range's width from either edge. |
| A curator handing signing power to a new key without warning | Once a strategy has LPs, a new signer waits out the same 2-day delay as a policy change. Removing a signer is immediate. |
| A manager churning a strategy to bleed it through swap costs | One rebalance per cooldown (4 hours while the strategy is in range, 10 minutes once it is out). In the worst-case test, a hostile signer who is also the main counterparty in the pool costs LPs 0.73% in a day. |
| A stranger calling auto-follow at a bad moment | The user sets the most a move may cost. It is checked at the TWAP, on the value going in and the value coming out. |
| One lucky (or bought) interval triggering auto-follow | The switch needs at least four intervals of shared history and a likelihood-ratio test that a single outlier cannot pass, however large. |
| Moving a user into a strategy that is about to change | Strategies with a pending policy or signer change are never follow targets. |
| One unsettled pool stalling everyone's scorecards | A checkpoint never fails because of one pool; that pool's strategies simply get no score for the interval. |
| Resetting the volatility estimate with dust trades | Volatility is sampled at most once a minute, from the price move since the last sample, not per trade. |
| Jumping in for a fee payout and straight out again | Fees vest over 7 days from entry. Leaving early leaves the locked part to the LPs who stay. Migrating or transferring shares carries the clock, so neither is a way round it. |
| A curator paying themselves without results | The performance fee is a share of alpha over simply holding, above a high-water mark, fixed when the strategy is listed and capped at 20%. No alpha, no fee; the same ground is never paid twice. |
| A rule that parks a strategy away from the price, or flips it between lopsided ranges | Every range, whether a rule or a signer chose it, must hold the TWAP at least a quarter of its width from either edge. The public can list only with rule contracts governance has approved. |
| Moving value between two pools that disagree on the price | Each pool is checked against its own history, and the two pools' TWAPs are checked against each other. If they differ by more than the guard band, no migration or sleeve moves between them. |
| Erasing a bad interval from a strategy's record | Performance is always measured from the last priced snapshot, so an unpriced checkpoint cannot drop a loss. Scores are built from the position as it stands at the TWAP, so the spot price at checkpoint time does not enter them. |
| A sleeve nobody agreed to, or one that never comes back | A strategy can use a sleeve only on terms set before it had any LPs: at most 20% of its funds, a time limit and a stop-loss, after which anyone can recall it. The stop-loss follows the sleeve's size as LPs come and go. One sleeve at a time, never nested. |
| A sleeve dipping into another strategy for its fees and leaving | A manager can recall a sleeve only after it has been out for one cooldown (4 hours). |
| Filling every strategy slot, then taking the bonds back | Retiring delists the strategy: its slot is free again and it has no curator from then on. LPs still in it can withdraw or migrate out. |
| Being locked in | Withdrawals are pro-rata in kind and are never blocked, not even by the price guard or by a sleeve being out: a leaving LP's part of the sleeve comes out with them. |
| A quote that differs from execution | Previews run the vault's own code and roll it back. |

### Independent review

Two separate review passes attacked the contracts and wrote working exploits. All of them are fixed, and each exploit now lives in the test suite as a test that replays the attack and checks that it fails.

| Round | Found | Worst of them | Regression tests |
|---|---|---|---|
| 1 | 6 | Critical: unlimited shares for 2 wei, through an unchecked number conversion in `deposit` | `contracts/test/Audit.t.sol` |
| 2 (vesting, performance fees, registry, sleeve, dynamic fees) | 6 | High: a sleeve sent into a pool with a different price lost LP funds to the target's owner | `contracts/test/Audit2.t.sol` |

These were automated adversarial reviews, not a professional audit. The second round also listed suspicions it could not prove; the ones that still apply are under Known limits. The fixes for round 2 have not themselves been reviewed again.

### Known limits

These are real and we would rather state them than have a reader find them:

- **A rebalance's own swap can be sandwiched** for at most the guard band (1%) on the amount swapped, once per cooldown. That is the price of rebalancing on-chain; the band and the cooldown bound it.
- **A hostile manager can still waste money, slowly.** A signer the LPs accepted can rebalance once per cooldown, and each rebalance pays swap costs. The worst case measured in the tests is 0.73% a day. It shows up in the strategy's alpha, and LPs can leave at any time.
- **Scores can be bought by someone who owns the strategy.** Wash trading, or migrating into your own strategy and paying yourself the fee, raises a strategy's measured alpha. It costs the faker in proportion to how much of the strategy other people hold, so it is cheap only for a strategy nobody else is in. Auto-follow never moves a user into a strategy smaller than their own position, and needs the lead to hold for several intervals. Curator bonds (planned) add a cost on top.
- **Thin pools are weakly anchored.** The price guard compares the pool with its own recent history. In a pool with very little liquidity, moving both is cheap. Depositors should set `minShares` from a price they trust, which the lens preview makes easy; a second check against an external price feed is a natural addition.
- **A strategy alone in its pool can't re-centre once it is out of range.** There is no price to re-centre on, so the vault leaves the position where it is until the price returns or other liquidity arrives. Pools are meant to hold several strategies.
- **The statistics are a guide, not a guarantee.** The 5% false-switch rate assumes independent, roughly normal intervals and a single look at the data. Real markets are messier.
- **Room for 16 strategies.** Scoring loops over every strategy, so the vault caps them at 16 (8 per pool). A slot comes back when a strategy is retired or delisted.
- **A rule contract is code someone else wrote.** The vault checks every range a rule returns, and only approved rules can be listed by the public, but a rule with hidden state can still change its answer between rebalances inside what the vault allows.
- **Vesting age can be banked.** The vesting clock is a share-weighted average, so a small stake held for a long time makes a later top-up look older than it is. Suspected by the review, not exploited; the gain is one early exit.
- **Volatility can be nudged.** Someone willing to pay swap fees for a round trip inside one minute can raise the measured volatility, and with it a dynamic pool's fee, for a while.
- **Slashing is a governance decision.** The contracts enforce the rules above automatically. Taking a manager's bond for misconduct is a judgement made by the registry's owner, not by code.
- **A sleeve can be stuck out while prices are unsettled.** Recalling it is a migration, so it waits for the price guard like any other. LPs are not stuck: they can withdraw throughout.
- **The owner is trusted** to approve pools, list house strategies and set the guard parameters. In production that key should be a timelocked multisig.
- **Not audited.** The contracts have unit, fuzz and regression tests, and one automated adversarial review. They have not had a professional audit.

## Live on Unichain Sepolia

OmegaFI is deployed on Unichain Sepolia (chain ID 1301), from block 69504545. These are test contracts with test tokens; nothing here has real value.

| Contract | Address | What it is |
|---|---|---|
| CuratorHook | [`0xCeF26bA42B6f816197933680fff1b878E09f5860`](https://unichain-sepolia.blockscout.com/address/0xCeF26bA42B6f816197933680fff1b878E09f5860) | The hook: liquidity gate, donation block, oracle, time in range, volume map |
| OmegaVault | [`0xe08e41B19106ff0Ae677baC1F93b3C6941318F53`](https://unichain-sepolia.blockscout.com/address/0xe08e41B19106ff0Ae677baC1F93b3C6941318F53) | Holds the funds; LP shares. **Approve tokens to this address** |
| CuratorAutopilot | [`0x658Affc86a876e41B71e71925979b5712060092A`](https://unichain-sepolia.blockscout.com/address/0x658Affc86a876e41B71e71925979b5712060092A) | Scoring, auto-follow, signed ranges, timelocks, performance fees |
| OmegaLens | [`0x6F809824d300409d2B17D668a4ef0Ff69Aa46864`](https://unichain-sepolia.blockscout.com/address/0x6F809824d300409d2B17D668a4ef0Ff69Aa46864) | Read-only views and exact previews |
| ManagerRegistry | [`0xAD759bE50A11Bd24F3A2be364782bC2F891a9702`](https://unichain-sepolia.blockscout.com/address/0xAD759bE50A11Bd24F3A2be364782bC2F891a9702) | Owns the vault; managers list strategies here |
| StaticWidthPolicy | [`0x3135Ee6298b7c0af63149D0aEFbC56EAfF7b7B34`](https://unichain-sepolia.blockscout.com/address/0x3135Ee6298b7c0af63149D0aEFbC56EAfF7b7B34) | Rule for Wide, Tight and AI Pilot |
| VolatilityPolicy | [`0x476B51428b7E640091C1a74E988DC562aa5759a7`](https://unichain-sepolia.blockscout.com/address/0x476B51428b7E640091C1a74E988DC562aa5759a7) | Rule for Adaptive |
| VolumeSeekerPolicy | [`0xFcB5f44428A969582bb05F49630eFa0c37b79aA2`](https://unichain-sepolia.blockscout.com/address/0xFcB5f44428A969582bb05F49630eFa0c37b79aA2) | Rule for Volume Seeker |
| FullRangePolicy | [`0xbe47011f62eb9b884e961f31475127c3A837AC62`](https://unichain-sepolia.blockscout.com/address/0xbe47011f62eb9b884e961f31475127c3A837AC62) | Deployed; no listed strategy uses it |
| mWETH | [`0x7A93F3c00d3e47ba99CF437EF45946676f090829`](https://unichain-sepolia.blockscout.com/address/0x7A93F3c00d3e47ba99CF437EF45946676f090829) | Test token, 18 decimals, public `mint` |
| mUSDC | [`0x72fe9FA76D7080e3f269571681e979B0Cd951585`](https://unichain-sepolia.blockscout.com/address/0x72fe9FA76D7080e3f269571681e979B0Cd951585) | Test token, 6 decimals, public `mint` |
| DemoSwapper | [`0x550A3dBA35A7F480fc3eE68d670Bc697E11a5Eea`](https://unichain-sepolia.blockscout.com/address/0x550A3dBA35A7F480fc3eE68d670Bc697E11a5Eea) | Simple swapper for demo volume |
| Uniswap v4 PoolManager | [`0x00B036B58a818B1BC34d502D3fE730Db729e62AC`](https://unichain-sepolia.blockscout.com/address/0x00B036B58a818B1BC34d502D3fE730Db729e62AC) | Uniswap's own deployment |

| Pool | Fee | Tick spacing | Pool ID |
|---|---|---|---|
| A | 0.30% | 60 | `0xb433685fdc6ea6570c4c564f09a96fae174939ec68878395fa849004de98e735` |
| B | 0.05% | 10 | `0x99ca11fb4ce7f92afadb8575e6292eb1095a9c5cc978bbc959c7acc6fa2612bb` |

| Strategy | ID | Pool | Rule | Performance fee |
|---|---|---|---|---|
| Wide | 1 | A | Fixed width, ±3,000 ticks | none |
| Tight | 2 | A | Fixed width, ±600 ticks | none |
| Adaptive | 3 | B | Volatility-adjusted, ±600 to ±4,000 ticks | 10% of new alpha |
| AI Pilot | 4 | B | Signed ranges, ±400 ticks fallback; may use a sleeve of up to 20% | 10% of new alpha |
| Volume Seeker | 5 | A | 10 bands, placed by the hook's volume map | 10% of new alpha |

Scorecard checkpoints are 5 minutes apart on this deployment. The same addresses are in `contracts/deployments/1301.json`, and the web app, SDK and API read them from `@omegafi/shared`.

**Not deployed here:** the v3 importer and the Reactive Network contracts. Without the Reactive contracts nothing rebalances or checkpoints by itself: run `contracts/script/02_Churn.s.sol`, or the API's keeper loop, to keep the scores moving. The contracts' source is not yet verified on the block explorer.

**Try it:** `pnpm dev`, connect a wallet on Unichain Sepolia, press **Faucet** for 1 mWETH + 5,000 mUSDC, and deposit. Or mint from the command line:

```
cast send 0x7A93F3c00d3e47ba99CF437EF45946676f090829 "mint(address,uint256)" <your wallet> 1000000000000000000 --rpc-url https://sepolia.unichain.org --private-key <key>   # 1 mWETH
cast send 0x72fe9FA76D7080e3f269571681e979B0Cd951585 "mint(address,uint256)" <your wallet> 5000000000 --rpc-url https://sepolia.unichain.org --private-key <key>            # 5,000 mUSDC
```

## Status

Everything below is built. "Tested" says how far each part has been exercised. The core contracts are live on Unichain Sepolia (see above).

| Part | Tested |
|---|---|
| CuratorHook: liquidity gate, donation block, TWAP and volatility oracle, time in range, volume map, dynamic fees | Contract tests |
| OmegaVault: deposits, withdrawals, ERC-6909 shares, zero-transfer migration with mismatch pricing | Contract tests, fuzz tests |
| Rebalancing: rule-based and manager-signed, range validation, cooldown, bounded swap | Contract tests |
| Rule strategies: full range, fixed width, volatility-adjusted, Volume Seeker | Contract tests |
| Proof of Alpha scorecards, evidence-based auto-follow with a per-user loss limit | Contract tests |
| Timelocks on policy and signer changes | Contract tests |
| OmegaLens: leaderboard, positions, market, exact previews, `wouldAccept` | Contract tests; previews also checked end to end on a local chain |
| Fee vesting | Contract tests |
| ManagerRegistry: open listing with bonds; performance fees on alpha | Contract tests |
| Scout sleeve | Contract tests, fuzz test |
| v3 position import (`V3Importer`) | Against a stand-in for v3's position manager, not a live v3 deployment |
| Reactive Network automation (`OmegaReactive`, `OmegaKeeper`) | Locally, with real OmegaFI event logs; not yet run on Reactive's network |
| Manager SDK (`@omegafi/sdk`) | Unit tests, plus an end-to-end run on a local chain |
| API: relayer, webhooks, read endpoints, keeper loop (`@omegafi/api`) | Unit tests, plus an end-to-end run on a local chain (deposit, signed range, relay, webhook) |
| Deploy script | Run against a local chain and against Unichain Sepolia |
| Web app | Wired to the contracts: reads, faucet, deposit, withdraw, migrate, autopilot rules and activity. Its chain layer is checked end to end on a local chain (`pnpm --filter web smoke:live`); the screens themselves have been built but not click-tested in a browser against a deployment. It shows all five strategies and reads the Unichain Sepolia deployment. Sleeves, performance fees and manager listing have no screens yet. |

## Repository

```
contracts/          Solidity (Foundry)
  src/CuratorHook.sol        the hook: gate, oracle, time in range, volume map, dynamic fees
  src/OmegaVault.sol         funds, shares, migrate, rebalance, vesting, sleeves
  src/libraries/VaultLogic.sol   the vault's logic, as a library
  src/CuratorAutopilot.sol   checkpoints, Proof of Alpha, performance fees, auto-follow, signed instructions, timelocks
  src/ManagerRegistry.sol    listing strategies, bonds
  src/OmegaLens.sol          read-only views and previews
  src/policies/              rule strategies, including Volume Seeker
  src/periphery/             V3Importer
  src/reactive/              Reactive Network automation
  test/                      contract tests; Audit.t.sol replays the independent review's exploits
  script/                    deploy and demo scripts
packages/sdk/       @omegafi/sdk: what a manager's bot imports
apps/api/           @omegafi/api: relayer, webhooks, read API, keeper
apps/web/           Next.js app
packages/shared/    ABIs and types generated from the contracts
```

Run the contract tests:

```
cd contracts && forge test
```

Run everything end to end on a local chain:

```
anvil                                   # terminal 1
pnpm deploy:local                       # deploys and seeds OmegaFI
pnpm --filter @omegafi/api e2e:local    # deposit, signed range, relayer, webhook
```

### Deploying the web app (Vercel)

Import the repository into Vercel and set **Root Directory** to `apps/web`. Vercel detects Next.js, and pnpm from `packageManager`, and installs the whole workspace from the root lockfile, so `@omegafi/shared` resolves. Node 22 or later.

| Variable | Required | Value |
|---|---|---|
| `NEXT_PUBLIC_CHAIN_ID` | No | `1301` (Unichain Sepolia) is the default |
| `NEXT_PUBLIC_RPC_URL` | No, recommended | Your own Unichain Sepolia RPC. The public one rate-limits and caps log queries at 1,000 blocks |

Check a deploy locally first: `pnpm install --frozen-lockfile && pnpm build` from the repository root.

The pitch deck is served at `/slides`, with a PDF download. After editing `apps/web/src/components/pitch/slides.ts`, regenerate the PDF with the app running: `pnpm --filter web pdf:pitch`.

## Glossary

- **LP (liquidity provider):** someone who deposits tokens into a pool and earns trading fees.
- **Range:** the price band where an LP's money is active and earning.
- **Hook:** a contract attached to a Uniswap v4 pool that runs custom logic around swaps and liquidity changes.
- **Vault:** the contract that holds LPs' funds and issues their shares.
- **Strategy:** a set of rules for where to place liquidity, run by a manager.
- **Lens:** a read-only contract that previews what an action would do, without sending a transaction.
- **Migrate:** move from one strategy to another inside OmegaFI, without withdrawing.
- **TWAP:** time-weighted average price, the pool's average price over a recent window.
- **Alpha:** how much a strategy beat (or lost to) simply holding the same tokens.
