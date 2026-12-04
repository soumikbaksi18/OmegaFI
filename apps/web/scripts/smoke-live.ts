// End-to-end check of the app's live layer against a chain with OmegaFI deployed (default: local anvil).
//   pnpm deploy:local   (repo root: anvil must be running)
//   pnpm --filter web smoke:live
// Uses anvil's well-known test account #1 as the user. Never point this at a key that holds real funds.

import { createPublicClient, createWalletClient, http, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { getDeployment } from "@omegafi/shared";
import { fetchActivity, fetchLive } from "../src/lib/live/read";
import { deposit, faucet, migrate, quoteDeposit, setAutoFollow } from "../src/lib/live/write";

const ANVIL_USER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

async function main() {
  const dep = getDeployment(foundry.id);
  if (!dep) throw new Error("no 31337 deployment: run `pnpm deploy:local` at the repo root first");
  const account = privateKeyToAccount(ANVIL_USER_KEY);
  const client = createPublicClient({ chain: foundry, transport: http() }) as PublicClient;
  const wallet = createWalletClient({ chain: foundry, transport: http(), account });
  const ctx = { client, wallet, dep, account: account.address };
  const log = (step: string) => (i: number) => console.log(`  ${step} step ${i}`);

  let snap = await fetchLive(client, dep, account.address);
  console.log(`block ${snap.block} · ETH $${snap.ethUsd.toFixed(2)} · pool A tick ${snap.pools.A.tick} twap ${snap.pools.A.twap} guardOk ${snap.pools.A.guardOk}`);
  for (const s of snap.strategies)
    console.log(
      `  ${s.name.padEnd(9)} pool ${s.pool.id} ${s.pool.feeTier}% · $${Math.round(s.rangeLower)}–$${Math.round(s.rangeUpper)} · TVL $${Math.round(s.tvlUsd).toLocaleString()} · APR ${s.scorecard.feeApr}% (${s.scorecard.window}) · in range ${s.scorecard.timeInRange}% · ${s.policyLabel} · history ${s.history.length} pts`,
    );

  console.log("faucet");
  await faucet(ctx);

  console.log("deposit $2,000 into Tight; quote:", quoteDeposit(snap, "tight", 2000).sharesUi.toFixed(2), "shares");
  const d = await deposit(ctx, snap, "tight", 2000, log("deposit"));
  console.log("  minted", d.shares.toFixed(2), "shares", d.hash);

  snap = await fetchLive(client, dep, account.address);
  console.log("positions:", snap.positions.map((p) => `${p.strategyId} ${p.shares.toFixed(2)} sh $${p.valueUsd.toFixed(2)}`).join(", "));
  console.log("recommendations:", JSON.stringify(snap.recommendations));

  console.log("migrate 50% Tight → Adaptive (cross-pool)");
  const m = await migrate(ctx, snap, "tight", "adaptive", 0.5, 50, log("migrate"));
  console.log("  got", m.sharesOut.toFixed(2), "shares", m.hash);

  console.log("autopilot on: min gain 2%, max slippage 0.5%, one move a day, every strategy but Tight allowed");
  await setAutoFollow(ctx, { enabled: true, minGainBps: 200, maxSlippageBps: 50, cooldownHours: 24, allowed: ["wide", "adaptive", "ai-pilot"] });

  snap = await fetchLive(client, dep, account.address);
  console.log("positions:", snap.positions.map((p) => `${p.strategyId} ${p.shares.toFixed(2)} sh $${p.valueUsd.toFixed(2)}`).join(", "));
  console.log("autoFollow:", snap.autoFollow, "wallet mWETH", snap.wallet && Number(snap.wallet.weth) / 1e18);

  const activity = await fetchActivity(client, dep, snap, account.address);
  console.log("activity:");
  for (const a of activity) console.log(`  [${a.kind}] ${a.title} · ${a.detail} · ${a.day} ${a.time}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
