# OmegaFI

A Uniswap v4 hook that runs a small marketplace of liquidity strategies in each pool it is attached to. It measures every strategy on-chain, ranks them, and can move an LP from one strategy to another in a single transaction without any tokens leaving the PoolManager. Built for UHI11 (Active Management & Curation).

This is a testnet prototype. It has not had a professional audit, and several design questions are open: see [Status](#status) before putting anything of value in it.

## What is in the repo

| Path | What it is |
|---|---|
| `contracts/` | Foundry project: the hook, the autopilot, range policies, deploy scripts, tests |
| `apps/web/` | Next.js app styled as a phone app. Runs on demo data, or live against a deployment |
| `packages/shared/` | Typed ABIs and deployed addresses, generated from `contracts/` |
| `Execution.MD` | The build plan. §3.0 to §3.0.2 describe what is actually built |
| `todos.md` | Open design decisions, with the options for each |

## The contracts

- **`CuratorHook`** holds the money. Each strategy is one position in a pool, owned by the hook, with ERC-6909 shares for its LPs. It does `deposit`, `withdraw`, `migrate` and `rebalance`, keeps a price oracle (TWAP) per pool, and refuses price-sensitive actions when spot is too far from the TWAP. Outsiders cannot add liquidity to its pools.
- **`CuratorAutopilot`** does the rest:
  - **Scorecards:** `scorecard` and `recommend`.
  - **Auto-follow:** each LP's own rules are stored on-chain, and `follow` is checked against them.
  - **Signed ranges:** an off-chain agent signs a range and anyone may submit it.
  - **Upgrades:** a timelock for policy changes and new signers.
- **Policies** (`StaticWidth`, `FullRange`, `Volatility`) turn the pool's TWAP and volatility into a tick range.

## Run it

You need [Foundry](https://getfoundry.sh), Node 20+ and pnpm.

```bash
git submodule update --init --recursive   # contracts/lib
pnpm install

pnpm contracts:test     # 52 Foundry tests
pnpm dev                # the app on demo data, http://localhost:3000
```

Against a local chain:

```bash
anvil                   # in another terminal
pnpm deploy:local       # deploys everything, seeds four strategies, writes the addresses into packages/shared
pnpm dev:local          # the app in live mode against anvil
pnpm --filter web smoke:live   # end-to-end check of the app's read and write layer
```

`pnpm deploy:local` adds the local deployment to `packages/shared/src/deployments.ts`. Run `pnpm sync:contracts` to regenerate that file without it before committing.

Against Unichain Sepolia:

```bash
cast wallet import omegafi-deployer --interactive   # once; the scripts also expect ~/.foundry/omegafi-deployer.pass
pnpm deploy:unichain    # deploy, verify on Blockscout, sync addresses into packages/shared
pnpm churn:unichain     # swap volume and scorecard checkpoints
```

Deploy settings are optional and documented in `contracts/.env.example`; the app's are in `apps/web/.env.example`. After any contract change run `pnpm contracts:build && pnpm sync:contracts` so the app's ABIs match.

## Status

- **Not deployed yet.** `packages/shared/src/deployments.ts` is empty, so the app shows demo data until a deployment is synced.
- **No backend yet.** Nothing rebalances, checkpoints or signs ranges on a timer. `pnpm churn:unichain` is the only automation.
- **Security.** An audit on Dec 4, 2026 reproduced several attacks. The ones with a clear fix are fixed and covered by `test_fixed_*` in `contracts/test/AuditPoC.t.sol`. The rest need design decisions; they are described in `todos.md` and reproduced by `test_open_*` in the same file. In short: the hook trusts its own pool's price, so thin pools are the weak point.
- **Testnet setup.** One key is owner, curator and signer by default, and the test tokens can be minted by anyone.
