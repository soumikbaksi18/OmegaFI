// Read-only check of a live deployment through the app's own read layer. Sends no transactions.
//   pnpm dlx tsx@4 scripts/check-deployment.ts            (Unichain Sepolia)
//   CHAIN_ID=31337 pnpm dlx tsx@4 scripts/check-deployment.ts   (local anvil)

import { createPublicClient, http, type PublicClient } from "viem";
import { foundry, unichainSepolia } from "viem/chains";
import { getDeployment } from "@omegafi/shared";
import { fetchLive } from "../src/lib/live/read";

async function main() {
  const chain = Number(process.env.CHAIN_ID ?? unichainSepolia.id) === foundry.id ? foundry : unichainSepolia;
  const dep = getDeployment(chain.id);
  if (!dep) throw new Error(`no deployment synced for chain ${chain.id}`);
  const client = createPublicClient({ chain, transport: http(process.env.RPC_URL) }) as PublicClient;
  const snap = await fetchLive(client, dep);
  console.log(`chain ${chain.id} · block ${snap.block} · ETH $${snap.ethUsd.toFixed(2)} · price guard open: A ${snap.pools.A.guardOk}, B ${snap.pools.B.guardOk}`);
  for (const s of snap.strategies)
    console.log(
      `  ${s.name.padEnd(9)} pool ${s.pool.id} ${s.pool.feeTier}% · $${Math.round(s.rangeLower)}–$${Math.round(s.rangeUpper)} · TVL $${Math.round(s.tvlUsd).toLocaleString()} · ${s.policyLabel}`,
    );
}

main().catch((e) => {
  console.error(e?.shortMessage ?? e);
  process.exit(1);
});
