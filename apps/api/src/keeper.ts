import { isAddressEqual, zeroAddress, type Account, type Hex } from "viem";
import { curatorAutopilotAbi, omegaVaultAbi } from "@omegafi/shared";
import { revertReason, type OmegaClient } from "@omegafi/sdk";

export type KeeperDeps = {
  /** SDK client whose wallet pays for the keeper's transactions. */
  omega: OmegaClient;
  /**
   * Also rebalance strategies that have a signer. Off by default: `vault.rebalance(id)` applies the strategy's
   * on-chain rule, which would replace the range its manager signed. Anyone may do that on-chain once the TWAP
   * has left the range, but this server does not do it to a manager uninvited.
   */
  includeSignalStrategies?: boolean;
  log?: (message: string) => void;
};

export type KeeperReport = {
  checkpoint: "sent" | "not-due" | "skipped";
  rebalanced: bigint[];
  /** Strategies whose TWAP is out of range but which were left alone, and why. */
  skipped: { id: bigint; reason: string }[];
};

const describe = (error: unknown): string =>
  revertReason(error)?.name ?? (error instanceof Error ? error.name : "unknown error");

/**
 * One pass of the keeper: write a scorecard checkpoint if one is due, and rebalance every rule strategy whose
 * TWAP has left its range. Both calls are permissionless; the contracts decide whether anything happens.
 * Every transaction is simulated first and sent only if the simulation succeeds.
 */
export async function keeperTick(deps: KeeperDeps): Promise<KeeperReport> {
  const { omega, log } = deps;
  const wallet = omega.walletClient;
  const account: Account | undefined = wallet?.account;
  if (!wallet || !account) throw new Error("the keeper needs a wallet");
  const { publicClient, addresses } = omega;
  const report: KeeperReport = { checkpoint: "not-due", rebalanced: [], skipped: [] };

  const mined = async (hash: Hex, what: string) => {
    const receipt = await omega.waitForReceipt(hash);
    log?.(`keeper: ${what} ${receipt.status} in ${hash}`);
    return receipt.status === "success";
  };

  // ---- checkpoint, if due
  const autopilot = { address: addresses.autopilot, abi: curatorAutopilotAbi } as const;
  const [last, interval, block] = await Promise.all([
    publicClient.readContract({ ...autopilot, functionName: "lastCheckpoint" }),
    publicClient.readContract({ ...autopilot, functionName: "checkpointInterval" }),
    publicClient.getBlock(),
  ]);
  if (last === 0n || block.timestamp >= last + BigInt(interval)) {
    try {
      const call = { ...autopilot, functionName: "checkpoint" } as const;
      await publicClient.simulateContract({ ...call, account });
      const hash = await wallet.writeContract({ ...call, account, chain: wallet.chain });
      report.checkpoint = (await mined(hash, "checkpoint")) ? "sent" : "skipped";
    } catch (error) {
      report.checkpoint = "skipped";
      log?.(`keeper: checkpoint skipped (${describe(error)})`);
    }
  }

  // ---- rebalance strategies whose TWAP has left their range
  const vault = { address: addresses.vault, abi: omegaVaultAbi } as const;
  const strategies = await omega.leaderboard();
  const twaps = new Map<string, number>();
  for (const s of strategies) {
    if (s.totalShares === 0n) continue;
    let twap = twaps.get(s.poolId);
    if (twap === undefined) {
      twap = (await omega.market(s.poolId)).twapTick;
      twaps.set(s.poolId, twap);
    }
    if (twap >= s.tickLower && twap < s.tickUpper) continue;
    const skip = (reason: string) => void report.skipped.push({ id: s.id, reason });

    if (!deps.includeSignalStrategies && !isAddressEqual(s.signer, zeroAddress)) {
      skip("signal strategy: left to its manager");
      continue;
    }
    try {
      // nothing to gain if the rule would pick the range the strategy already has
      const target = await omega.targetRange(s.id);
      if (target.tickLower === s.tickLower && target.tickUpper === s.tickUpper) {
        skip("rule picks the current range");
        continue;
      }
      const call = { ...vault, functionName: "rebalance", args: [s.id] } as const;
      await publicClient.simulateContract({ ...call, account });
      const hash = await wallet.writeContract({ ...call, account, chain: wallet.chain });
      if (await mined(hash, `rebalance of strategy ${s.id}`)) report.rebalanced.push(s.id);
      else skip("transaction reverted");
    } catch (error) {
      // RebalanceCooldown, PriceGuard, PriceUnanchored, InRange: the vault says not now
      skip(describe(error));
    }
  }
  return report;
}

/** Run `keeperTick` every `intervalSec`, never two at once. Returns a function that stops it. */
export function startKeeper(deps: KeeperDeps, intervalSec: number): () => void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const r = await keeperTick(deps);
      for (const s of r.skipped) deps.log?.(`keeper: strategy ${s.id} out of range, not rebalanced (${s.reason})`);
    } catch (error) {
      deps.log?.(`keeper: pass failed (${describe(error)})`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void run(), intervalSec * 1000);
  void run();
  return () => clearInterval(timer);
}
