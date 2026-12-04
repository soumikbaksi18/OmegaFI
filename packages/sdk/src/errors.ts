import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Abi, type Hex } from "viem";
import { curatorAutopilotAbi, curatorHookAbi, omegaVaultAbi } from "@omegafi/shared";

export type DecodedRevert = {
  /** Custom error name, e.g. "BadRange", "PriceGuard", "RebalanceCooldown", "PriceUnanchored". */
  name: string;
  /** The error's arguments, e.g. [spot, twap] for PriceGuard. */
  args: readonly unknown[];
};

// The vault first: it is the contract that judges ranges. The others cover errors that bubble through it.
const REVERT_ABIS: readonly Abi[] = [omegaVaultAbi, curatorAutopilotAbi, curatorHookAbi];

/**
 * Decode revert data against the OmegaFI ABIs (vault, then autopilot, then hook). Also understands
 * `Error(string)` and `Panic(uint256)`. Returns undefined for empty data or an error none of them declare
 * (for example one raised inside Uniswap's PoolManager).
 */
export function decodeRevert(data: Hex | undefined): DecodedRevert | undefined {
  if (!data || data.length < 10) return undefined;
  for (const abi of REVERT_ABIS) {
    try {
      const d = decodeErrorResult({ abi, data });
      return { name: d.errorName, args: (d.args ?? []) as readonly unknown[] };
    } catch {
      // not in this ABI
    }
  }
  return undefined;
}

/** A short label for revert data: the decoded name, or `Unknown(0x<selector>)`, or `EmptyRevert`. */
export function revertName(data: Hex | undefined): string {
  if (!data || data === "0x") return "EmptyRevert";
  const decoded = decodeRevert(data);
  if (!decoded) return `Unknown(${data.slice(0, 10)})`;
  // Error(string): the message is more useful than the word "Error"
  if (decoded.name === "Error" && typeof decoded.args[0] === "string") return decoded.args[0];
  return decoded.name;
}

/**
 * Why a viem contract call reverted, as a custom error name. Works for errors the called contract does not
 * declare itself: `rebalanceWithSignal` on the autopilot bubbles the vault's `BadRange`, which viem cannot
 * decode from the autopilot's ABI alone. Returns undefined when `error` is not a contract revert.
 */
export function revertReason(error: unknown): DecodedRevert | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(revert instanceof ContractFunctionRevertedError)) return undefined;
  if (revert.data?.errorName) {
    return { name: revert.data.errorName, args: (revert.data.args ?? []) as readonly unknown[] };
  }
  const decoded = decodeRevert(revert.raw);
  if (decoded) return decoded;
  if (revert.raw && revert.raw !== "0x") return { name: `Unknown(${revert.raw.slice(0, 10)})`, args: [] };
  return revert.reason ? { name: revert.reason, args: [] } : undefined;
}
