import { describe, expect, it } from "vitest";
import { BaseError, ContractFunctionRevertedError, zeroAddress, type Address } from "viem";
import { omegaVaultAbi } from "@omegafi/shared";

import { loadConfig } from "../src/config";
import { keeperTick } from "../src/keeper";
import { RateLimiter } from "../src/rateLimit";
import { deployment, fakeChain, vaultError } from "./helpers";

const POOL = `0x${"cd".repeat(32)}`;
const MANAGER: Address = "0x00000000000000000000000000000000000000dd";
const strategy = (id: bigint, over: Record<string, unknown> = {}) => ({
  id,
  poolId: POOL,
  tickLower: -600,
  tickUpper: 600,
  totalShares: 1_000n,
  signer: zeroAddress,
  ...over,
});

function keeperChain(opts: { strategies: ReturnType<typeof strategy>[]; twap: number; last?: bigint; now?: bigint; rebalanceReverts?: boolean }) {
  const chain = fakeChain({
    reads: {
      lastCheckpoint: () => opts.last ?? 9_000n,
      checkpointInterval: () => 3_600,
      leaderboard: () => opts.strategies,
      market: () => ({ twapTick: opts.twap }),
      targetRange: () => [opts.twap - 600, opts.twap + 600],
    },
    simulations: {
      rebalance: () => {
        if (!opts.rebalanceReverts) return undefined;
        const revert = new ContractFunctionRevertedError({ abi: omegaVaultAbi, data: vaultError("RebalanceCooldown"), functionName: "rebalance" });
        throw new BaseError("reverted", { cause: revert });
      },
    },
  });
  chain.releaseReceipt();
  return chain;
}

describe("keeperTick", () => {
  it("does nothing when the checkpoint is not due and every TWAP is in range", async () => {
    // block timestamp is 10 000; last checkpoint 9 000 + interval 3 600 is in the future
    const chain = keeperChain({ strategies: [strategy(1n)], twap: 0 });
    expect(await keeperTick({ omega: chain.omega })).toEqual({ checkpoint: "not-due", rebalanced: [], skipped: [] });
    expect(chain.sent()).toEqual([]);
    expect(chain.simulateContract).not.toHaveBeenCalled();
  });

  it("writes a due checkpoint, simulated first", async () => {
    const chain = keeperChain({ strategies: [], twap: 0, last: 6_400n });
    const report = await keeperTick({ omega: chain.omega });
    expect(report.checkpoint).toBe("sent");
    expect(chain.order.filter((o) => o.includes("checkpoint") && !o.startsWith("read"))).toEqual(["simulate:checkpoint", "write:checkpoint"]);
    expect(chain.writeContract.mock.calls[0]![0].address).toBe(deployment.autopilot);
  });

  it("writes the very first checkpoint (lastCheckpoint = 0)", async () => {
    const chain = keeperChain({ strategies: [], twap: 0, last: 0n });
    expect((await keeperTick({ omega: chain.omega })).checkpoint).toBe("sent");
  });

  it("rebalances a rule strategy whose TWAP left its range, simulated first; upper edge is exclusive", async () => {
    const chain = keeperChain({ strategies: [strategy(1n), strategy(2n, { tickLower: -6000, tickUpper: 6000 })], twap: 600 });
    const report = await keeperTick({ omega: chain.omega });
    expect(report.rebalanced).toEqual([1n]);
    expect(chain.order.filter((o) => o.includes("rebalance"))).toEqual(["simulate:rebalance", "write:rebalance"]);
    const sent = chain.writeContract.mock.calls[0]![0];
    expect([sent.address, sent.functionName, sent.args]).toEqual([deployment.vault, "rebalance", [1n]]);
  });

  it("leaves signal strategies to their managers unless told otherwise", async () => {
    const strategies = [strategy(4n, { signer: MANAGER })];
    const chain = keeperChain({ strategies, twap: -700 });
    const report = await keeperTick({ omega: chain.omega });
    expect(report.rebalanced).toEqual([]);
    expect(report.skipped).toEqual([{ id: 4n, reason: "signal strategy: left to its manager" }]);
    expect(chain.sent()).toEqual([]);

    const opted = keeperChain({ strategies, twap: -700 });
    expect((await keeperTick({ omega: opted.omega, includeSignalStrategies: true })).rebalanced).toEqual([4n]);
  });

  it("sends nothing when the simulation reverts, and reports the vault's reason", async () => {
    const chain = keeperChain({ strategies: [strategy(1n)], twap: 900, rebalanceReverts: true });
    const report = await keeperTick({ omega: chain.omega });
    expect(report).toEqual({ checkpoint: "not-due", rebalanced: [], skipped: [{ id: 1n, reason: "RebalanceCooldown" }] });
    expect(chain.sent()).toEqual([]);
  });

  it("skips empty strategies and ones whose rule would not move them", async () => {
    const chain = keeperChain({
      strategies: [strategy(1n, { totalShares: 0n }), strategy(2n, { tickLower: 300, tickUpper: 1500 })],
      twap: 900,
    });
    // strategy 2 holds the TWAP; make one that does not but whose target equals its range
    chain.state.reads.leaderboard = () => [strategy(1n, { totalShares: 0n }), strategy(3n, { tickLower: 1000, tickUpper: 2200 })];
    chain.state.reads.targetRange = () => [1000, 2200];
    const report = await keeperTick({ omega: chain.omega });
    expect(report.skipped).toEqual([{ id: 3n, reason: "rule picks the current range" }]);
    expect(chain.sent()).toEqual([]);
  });

  it("needs a wallet", async () => {
    const chain = fakeChain({}, { wallet: false });
    await expect(keeperTick({ omega: chain.omega })).rejects.toThrow(/wallet/);
  });
});

describe("RateLimiter", () => {
  it("allows `limit` hits per window per key and says when to retry", () => {
    let now = 0;
    const rl = new RateLimiter(2, 10_000, () => now);
    expect(rl.take("a")).toEqual({ ok: true });
    now = 4_000;
    expect(rl.take("a")).toEqual({ ok: true });
    expect(rl.take("a")).toEqual({ ok: false, retryAfterSec: 6 });
    expect(rl.take("b")).toEqual({ ok: true });
    now = 10_001;
    expect(rl.take("a")).toEqual({ ok: true }); // the first hit has aged out
    expect(rl.take("a")).toEqual({ ok: false, retryAfterSec: 4 });
  });
});

describe("loadConfig", () => {
  const addrs = {
    VAULT_ADDRESS: deployment.vault,
    HOOK_ADDRESS: deployment.hook,
    AUTOPILOT_ADDRESS: deployment.autopilot,
    LENS_ADDRESS: deployment.lens,
  };

  it("reads addresses and defaults from the environment", () => {
    const c = loadConfig({ CHAIN_ID: "31337", ...addrs });
    expect(c.addresses).toEqual(deployment);
    expect(c.rpcUrl).toBe("http://127.0.0.1:8545");
    expect([c.port, c.host, c.keeper, c.allowLocalWebhooks, c.relayerPrivateKey, c.apiKey]).toEqual([8787, "127.0.0.1", false, false, undefined, undefined]);
  });

  it("parses flags and numbers", () => {
    const key = `0x${"1f".repeat(32)}`;
    const c = loadConfig({ CHAIN_ID: "31337", ...addrs, RELAYER_PRIVATE_KEY: key, KEEPER: "1", ALLOW_LOCAL_WEBHOOKS: "1", PORT: "9000", RELAY_RATE_LIMIT: "3" });
    expect([c.keeper, c.allowLocalWebhooks, c.port, c.relayRateLimit, c.relayerPrivateKey]).toEqual([true, true, 9000, 3, key]);
  });

  it("never puts a malformed private key into the error message", () => {
    const leaked = "0xdeadbeefNOT-A-KEY-BUT-SECRET";
    try {
      loadConfig({ CHAIN_ID: "31337", ...addrs, RELAYER_PRIVATE_KEY: leaked });
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as Error).message).toContain("RELAYER_PRIVATE_KEY");
      expect((e as Error).message).not.toContain("SECRET");
    }
  });

  it("fails clearly on missing addresses, bad numbers, and a keeper without a key", () => {
    // a chain with no synced deployment, whatever has been deployed locally or to testnet
    expect(() => loadConfig({ CHAIN_ID: "424242", RPC_URL: "http://127.0.0.1:1" })).toThrow(/VAULT_ADDRESS/);
    expect(() => loadConfig({ CHAIN_ID: "31337", ...addrs, VAULT_ADDRESS: "0x12" })).toThrow(/VAULT_ADDRESS/);
    expect(() => loadConfig({ CHAIN_ID: "31337", ...addrs, PORT: "eighty" })).toThrow(/PORT/);
    expect(() => loadConfig({ CHAIN_ID: "31337", ...addrs, KEEPER: "1" })).toThrow(/RELAYER_PRIVATE_KEY/);
    expect(() => loadConfig({ CHAIN_ID: "5", ...addrs })).toThrow(/RPC_URL/);
  });
});
