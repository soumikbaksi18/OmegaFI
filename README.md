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

**Loyalty reward (vesting, planned):** fees you earn unlock over time, for example over 7 days. If you leave OmegaFI early, your unvested fees go to the LPs who stayed. Switching strategies inside OmegaFI keeps your vesting clock running. You're free to move inside OmegaFI, and rewarded for staying in it.

### For managers

Managers build strategies in one of two ways:

| | Signal strategy | Rule strategy |
|---|---|---|
| **Where the logic runs** | Off-chain, private (AI, quant model, anything) | On-chain, as a small public contract |
| **What goes on-chain** | Only signed ranges | The rule itself |
| **Best for** | Professional managers protecting their edge | Simple, transparent strategies |

**Integration points:**

- **Contracts (source of truth):** set a signing key and submit signed ranges. Anyone can relay a signed range, so a manager never needs to hold gas. Once a strategy has LPs, a new signing key takes effect only after a 2-day public delay. Open registration of new strategies is planned; today the owner lists them.
- **OmegaLens (free reads):** preview exactly what an action would do before sending it, read the leaderboard, and check whether a range would be accepted. See [Contracts](#contracts).
- **Events:** the contracts announce what matters. The hook emits `OutOfRange` ("your range stopped earning"); the vault emits deposits, withdrawals, migrations and rebalances.
- **SDK (TypeScript, planned):** read market data, listen to events, sign and submit ranges. A manager bot fits in a few dozen lines.
- **Hosted extras (planned):** a gasless relayer (managers sign, OmegaFI pays gas), webhooks and a REST API. These help but are never required. The contracts verify every signature and validate every range, so a relayer can't alter a manager's decision.
- **Automation without servers:** `OmegaReactive` (on Reactive Network) listens for the hook's `OutOfRange` events and asks `OmegaKeeper` to rebalance the strategy once the vault allows it, and to write scorecard checkpoints on a timer. The keeper has no privileges: the vault's own rules decide whether anything happens. Built and tested locally; not yet run on Reactive's network.

**Why managers join:** they keep their strategy private, build a track record nobody can fake, and reach LPs without building or securing a vault. A performance fee paid only on real results is planned.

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

**Scout sleeve: extra yield with a safety net (opt-in, planned).**
An LP can allow a small slice of their position, for example 10%, to move temporarily into other pools where fees are currently beating volatility. That slice comes back automatically when the opportunity ends, a time limit passes, or a loss limit is hit. The rest stays in the core strategy.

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
| **OmegaVault** | The shared layer that holds all funds. Runs deposits, withdrawals, migrations and rebalances, and validates every range a manager asks for. LP shares are ERC-6909 tokens here. |
| **CuratorAutopilot** | Measurement and automation on top: checkpoints, Proof of Alpha scorecards, the auto-follow test, relaying signed manager ranges, and timelocked strategy upgrades. |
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
| `afterInitialize` | Once, when a pool is created | Starts the hook's own price oracle for that pool |
| `beforeAddLiquidity` | Whenever someone tries to add liquidity | Reverts for everyone except the vault, so all liquidity in OmegaFI pools goes through strategies |
| `afterSwap` | After every trade | Updates the average price and volatility, updates time in range for every strategy, adds the trade to the volume map, and emits `OutOfRange` when a strategy stops earning |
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

LP shares are also ERC-6909 tokens, issued by the vault, with one token id per strategy.

### Planned

| Addition | Why |
|---|---|
| `beforeSwap` with dynamic fees | Adjust the pool fee to volatility, so LPs earn more in volatile markets. |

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
| Being locked in | Withdrawals are pro-rata in kind and are never blocked, not even by the price guard. |
| A quote that differs from execution | Previews run the vault's own code and roll it back. |

### Independent review

A separate review pass attacked the contracts and produced six working exploits, one of them critical (unlimited shares for 2 wei, through an unchecked number conversion in `deposit`). All six are fixed, and each exploit now lives in `contracts/test/Audit.t.sol` as a test that replays the attack and checks that it fails. This was an automated adversarial review, not a professional audit.

### Known limits

These are real and we would rather state them than have a reader find them:

- **A rebalance's own swap can be sandwiched** for at most the guard band (1%) on the amount swapped, once per cooldown. That is the price of rebalancing on-chain; the band and the cooldown bound it.
- **A hostile manager can still waste money, slowly.** A signer the LPs accepted can rebalance once per cooldown, and each rebalance pays swap costs. The worst case measured in the tests is 0.73% a day. It shows up in the strategy's alpha, and LPs can leave at any time.
- **Scores can be bought by someone who owns the strategy.** Wash trading, or migrating into your own strategy and paying yourself the fee, raises a strategy's measured alpha. It costs the faker in proportion to how much of the strategy other people hold, so it is cheap only for a strategy nobody else is in. Auto-follow never moves a user into a strategy smaller than their own position, and needs the lead to hold for several intervals. Curator bonds (planned) add a cost on top.
- **Thin pools are weakly anchored.** The price guard compares the pool with its own recent history. In a pool with very little liquidity, moving both is cheap. Depositors should set `minShares` from a price they trust, which the lens preview makes easy; a second check against an external price feed is a natural addition.
- **A strategy alone in its pool can't re-centre once it is out of range.** There is no price to re-centre on, so the vault leaves the position where it is until the price returns or other liquidity arrives. Pools are meant to hold several strategies.
- **The statistics are a guide, not a guarantee.** The 5% false-switch rate assumes independent, roughly normal intervals and a single look at the data. Real markets are messier.
- **The owner is trusted** to list strategies and set the guard parameters. In production that key should be a timelocked multisig.
- **Not audited.** The contracts have unit, fuzz and regression tests, and one automated adversarial review. They have not had a professional audit.

## Status

| Part | Status |
|---|---|
| CuratorHook: liquidity gate, donation block, TWAP and volatility oracle, time in range | Built |
| OmegaVault: deposits, withdrawals, ERC-6909 shares, zero-transfer migration | Built |
| Migration priced at the worse of spot and TWAP, with the pool fee on the mismatched part | Built |
| Rebalancing: rule-based and manager-signed, range validation, cooldown, bounded swap | Built |
| Three rule strategies: full range, fixed width, volatility-adjusted | Built |
| 2-day timelock on strategy changes | Built |
| Proof of Alpha scorecards (alpha versus holding, fee APR, time in range) | Built |
| Evidence-based auto-follow with a per-user loss limit | Built |
| OmegaLens: leaderboard, positions, market, exact previews, `wouldAccept` | Built |
| Volume map in the hook, and the Volume Seeker strategy | Built |
| v3 position import (`V3Importer`) | Built; tested against a stand-in for v3's position manager, not a live v3 deployment |
| Reactive Network automation (`OmegaReactive`, `OmegaKeeper`) | Built; tested locally with real OmegaFI event logs, not yet run on Reactive's network |
| Fixes for all six findings of the independent review | Built, with a regression test for each |
| Open manager registration with bonds, performance fees | Planned |
| Fee vesting | Planned |
| Dynamic fees | Planned |
| Scout sleeve | Planned |
| Manager SDK, relayer, webhooks, API | Planned |
| Web app | In progress (currently on mock data) |

## Repository

```
contracts/          Solidity (Foundry)
  src/CuratorHook.sol        the hook: gate, oracle, time in range
  src/OmegaVault.sol         funds, shares, migrate, rebalance
  src/CuratorAutopilot.sol   checkpoints, Proof of Alpha, auto-follow, signed ranges, timelock
  src/OmegaLens.sol          read-only views and previews
  src/policies/              rule strategies, including Volume Seeker
  src/periphery/             V3Importer
  src/reactive/              Reactive Network automation
  test/OmegaFI.t.sol         the main test suite
  test/Audit.t.sol           regression tests for the independent review's findings
  script/                    deploy and demo scripts
apps/web/           Next.js app
packages/shared/    ABIs and types generated from the contracts
```

Run the contract tests:

```
cd contracts && forge test
```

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
