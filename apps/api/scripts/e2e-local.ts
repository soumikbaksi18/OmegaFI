// End-to-end check against a local anvil with OmegaFI deployed. NOT part of `pnpm test`.
//
//   anvil                                   (terminal 1)
//   pnpm deploy:local                       (repo root; also syncs the 31337 deployment into @omegafi/shared)
//   pnpm --filter @omegafi/api e2e:local
//
// What it does: an LP deposits into the AI Pilot strategy through the SDK; the strategy's manager signs a new
// range through the SDK (it sends no transaction); the signed range is POSTed to the relayer, which is started
// in-process on a random port (or set API_URL to use a server you started yourself); then the script checks
// that the strategy's range changed to exactly the signed one, that the relayer paid the gas, that a tampered
// range was refused, and that a signed webhook arrived.
//
// Keys default to anvil's well-known test accounts (#0 deployer and signer, #1 LP, #2 relayer). Override with
// E2E_SIGNER_KEY / E2E_LP_KEY / E2E_RELAYER_KEY. Never point this at keys that hold real funds.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createPublicClient, createTestClient, createWalletClient, http, isAddressEqual, parseUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { getDeployment, mockErc20Abi, TOKENS } from "@omegafi/shared";
import { centeredRange, createOmegaClient } from "@omegafi/sdk";

import { loadConfig } from "../src/config";
import { start } from "../src/index";
import { verifySignature } from "../src/webhooks/sign";

const ANVIL_KEYS = {
  signer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  lp: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  relayer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as const;

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8545";

function check(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`CHECK FAILED: ${what}`);
  console.log(`  ok  ${what}`);
}

async function main() {
  const dep = getDeployment(foundry.id);
  if (!dep) throw new Error("no 31337 deployment in @omegafi/shared: run `pnpm deploy:local` at the repo root first");

  const signer = privateKeyToAccount((process.env.E2E_SIGNER_KEY ?? ANVIL_KEYS.signer) as Hex);
  const lp = privateKeyToAccount((process.env.E2E_LP_KEY ?? ANVIL_KEYS.lp) as Hex);
  const relayerKey = (process.env.E2E_RELAYER_KEY ?? ANVIL_KEYS.relayer) as Hex;
  const relayer = privateKeyToAccount(relayerKey);

  const transport = http(RPC_URL);
  const publicClient = createPublicClient({ chain: foundry, transport, pollingInterval: 250 });
  const testClient = createTestClient({ chain: foundry, transport, mode: "anvil" });
  const lpWallet = createWalletClient({ chain: foundry, transport, account: lp });
  const lpOmega = createOmegaClient({ publicClient, walletClient: lpWallet, deployment: dep });
  const managerOmega = createOmegaClient({
    publicClient,
    walletClient: createWalletClient({ chain: foundry, transport, account: signer }),
    deployment: dep,
  });

  const id = BigInt(dep.strategies.aiPilot);
  const before = await lpOmega.strategy(id);
  console.log(`strategy ${id}: range [${before.tickLower}, ${before.tickUpper}), signer ${before.signer}`);
  check(isAddressEqual(before.signer, signer.address), "the signing key is the strategy's signer (autopilot.signerOf)");

  // ---- 1. LP deposit through the SDK
  console.log("deposit");
  const amounts = { [dep.mWETH.toLowerCase()]: parseUnits("1", TOKENS.mWETH.decimals), [dep.mUSDC.toLowerCase()]: parseUnits("4000", TOKENS.mUSDC.decimals) };
  const amount0Max = amounts[before.currency0.toLowerCase()];
  const amount1Max = amounts[before.currency1.toLowerCase()];
  if (amount0Max === undefined || amount1Max === undefined) throw new Error("the strategy's pool is not mWETH/mUSDC");
  for (const [token, amount] of [[before.currency0, amount0Max], [before.currency1, amount1Max]] as const) {
    const hash = await lpWallet.writeContract({ address: token, abi: mockErc20Abi, functionName: "mint", args: [lp.address, amount] });
    await publicClient.waitForTransactionReceipt({ hash });
  }
  const sharesBefore = await lpOmega.sharesOf(lp.address, id);
  const quote = await lpOmega.previewDeposit(id, amount0Max, amount1Max);
  check(quote.shares > 0n, `previewDeposit quotes ${quote.shares} shares`);
  const minShares = (quote.shares * 99n) / 100n;
  const depositHash = await lpOmega.deposit({ id, amount0Max, amount1Max, minShares, approve: true });
  check((await lpOmega.waitForReceipt(depositHash)).status === "success", "deposit mined");
  const minted = (await lpOmega.sharesOf(lp.address, id)) - sharesBefore;
  check(minted >= minShares, `minted ${minted} shares (at least minShares)`);
  console.log(minted === quote.shares ? "  ok  minted shares equal the preview to the wei" : `  note: preview was ${quote.shares}, minted ${minted}`);
  check((await lpOmega.positions(lp.address)).some((p) => p.id === id), "lens.positions lists the new position");

  // ---- 2. the manager picks a range that differs from the current one
  const [raw, guard, market] = await Promise.all([lpOmega.vaultStrategy(id), lpOmega.guard(), lpOmega.market(before.poolId)]);
  const spacing = raw.key.tickSpacing;
  let range = centeredRange(market.twapTick, 600, spacing, { maxDeviation: guard.maxDeviation });
  if (range.tickLower === before.tickLower && range.tickUpper === before.tickUpper) {
    range = centeredRange(market.twapTick, 900, spacing, { maxDeviation: guard.maxDeviation });
  }
  console.log(`signal: twap ${market.twapTick}, new range [${range.tickLower}, ${range.tickUpper})`);

  let verdict = await managerOmega.wouldAccept(id, range.tickLower, range.tickUpper);
  if (!verdict.ok && verdict.reason === "RebalanceCooldown") {
    console.log("  cooldown active: moving anvil's clock forward");
    await testClient.increaseTime({ seconds: guard.cooldown + 1 });
    await testClient.mine({ blocks: 1 });
    verdict = await managerOmega.wouldAccept(id, range.tickLower, range.tickUpper);
  }
  check(verdict.ok, `lens.wouldAccept says the vault takes the range${verdict.ok ? "" : ` (refused: ${verdict.reason})`}`);
  const lopsided = await managerOmega.wouldAccept(id, range.tickLower, range.tickLower + spacing);
  check(!lopsided.ok && lopsided.reason === "BadRange", "wouldAccept decodes BadRange for a range that excludes the TWAP");

  // ---- 3. sign through the SDK: no transaction, no gas
  const deadline = (await publicClient.getBlock()).timestamp + 600n;
  const signerNonceBefore = await publicClient.getTransactionCount({ address: signer.address });
  const signalNonceBefore = await managerOmega.signalNonce(id);
  const signature = await managerOmega.signRange({ id, ...range, deadline });

  // ---- 4. the relayer
  const hits: { signature?: string; body: string }[] = [];
  const receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push({ signature: req.headers["x-omegafi-signature"] as string | undefined, body });
      res.end("ok");
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));

  const running = process.env.API_URL
    ? undefined
    : await start(loadConfig({ CHAIN_ID: String(foundry.id), RPC_URL, PORT: "0", RELAYER_PRIVATE_KEY: relayerKey, ALLOW_LOCAL_WEBHOOKS: "1", POLLING_INTERVAL_MS: "250" }));
  const api = process.env.API_URL ?? `http://127.0.0.1:${running?.port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${api}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  try {
    console.log(`relayer at ${api}`);
    const hook = await post("/webhooks", { url: `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`, events: ["Rebalance"], strategyId: id.toString() });
    check(hook.status === 201 && typeof hook.json.secret === "string", "webhook registered (needs ALLOW_LOCAL_WEBHOOKS=1 on the server)");

    const body = { id: id.toString(), tickLower: range.tickLower, tickUpper: range.tickUpper, deadline: deadline.toString(), signature };
    const tampered = await post("/signals", { ...body, tickUpper: range.tickUpper + spacing });
    check(tampered.status === 403, "a range changed after signing is refused (403) before any transaction");
    check((await lpOmega.strategy(id)).tickUpper === before.tickUpper, "the strategy did not move");

    const relayed = await post("/signals", body);
    check(relayed.status === 202, `relayer accepted the signal${relayed.status === 202 ? "" : `: ${JSON.stringify(relayed.json)}`}`);
    const receipt = await publicClient.waitForTransactionReceipt({ hash: relayed.json.hash as Hex });
    check(receipt.status === "success", "rebalanceWithSignal mined");
    check(isAddressEqual(receipt.from, relayer.address), "the relayer paid the gas");

    const after = await lpOmega.strategy(id);
    check(after.tickLower === range.tickLower && after.tickUpper === range.tickUpper, `the strategy's range is now exactly the signed one [${after.tickLower}, ${after.tickUpper})`);
    check(after.tickLower !== before.tickLower || after.tickUpper !== before.tickUpper, "and it differs from the range before");
    check((await managerOmega.signalNonce(id)) === signalNonceBefore + 1n, "the strategy's signal nonce advanced");
    check((await publicClient.getTransactionCount({ address: signer.address })) === signerNonceBefore, "the manager sent no transaction");

    const replay = await post("/signals", body);
    check(replay.status === 403 || replay.status === 409, `replaying the same signal is refused (${replay.status})`);

    for (let i = 0; i < 40 && hits.length === 0; i++) await new Promise((r) => setTimeout(r, 250));
    const hit = hits[0];
    check(hit !== undefined, "a Rebalance webhook was delivered");
    check(verifySignature(hook.json.secret as string, hit.signature, hit.body), "its HMAC signature verifies");
    const event = JSON.parse(hit.body) as { type: string; data: { tickLower: number; tickUpper: number; signal: boolean } };
    check(event.type === "Rebalance" && event.data.tickLower === range.tickLower && event.data.tickUpper === range.tickUpper && event.data.signal, "and it reports the signed range");
  } finally {
    receiver.close();
    await running?.close();
  }
  console.log("PASS");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
