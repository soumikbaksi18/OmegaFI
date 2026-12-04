import { describe, expect, it } from "vitest";
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  parseAbi,
  toFunctionSelector,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { curatorAutopilotAbi, omegaLensAbi, omegaVaultAbi } from "@omegafi/shared";

import { createOmegaClient, decodeRevert, revertName, revertReason } from "../src";

const A: Address = "0x00000000000000000000000000000000000000A1";
const LENS: Address = "0x00000000000000000000000000000000000000B2";

describe("decodeRevert", () => {
  it("decodes the vault's range errors by name", () => {
    for (const errorName of ["BadRange", "RebalanceCooldown", "PriceUnanchored", "UnknownStrategy"] as const) {
      const data = encodeErrorResult({ abi: omegaVaultAbi, errorName });
      expect(decodeRevert(data)).toEqual({ name: errorName, args: [] });
      expect(revertName(data)).toBe(errorName);
    }
  });

  it("decodes PriceGuard with its negative tick arguments", () => {
    const data = encodeErrorResult({ abi: omegaVaultAbi, errorName: "PriceGuard", args: [-195_300, -195_010] });
    expect(decodeRevert(data)).toEqual({ name: "PriceGuard", args: [-195_300, -195_010] });
  });

  it("falls back to the autopilot's errors", () => {
    const data = encodeErrorResult({ abi: curatorAutopilotAbi, errorName: "SignalExpired" });
    expect(revertName(data)).toBe("SignalExpired");
  });

  it("reports the selector of an error it does not know", () => {
    const foreign = parseAbi(["error PriceLimitAlreadyExceeded(uint160 a, uint160 b)"]);
    const data = encodeErrorResult({ abi: foreign, errorName: "PriceLimitAlreadyExceeded", args: [1n, 2n] });
    expect(decodeRevert(data)).toBeUndefined();
    expect(revertName(data)).toBe(`Unknown(${toFunctionSelector("PriceLimitAlreadyExceeded(uint160,uint160)")})`);
  });

  it("handles empty data, require strings and panics", () => {
    expect(decodeRevert("0x")).toBeUndefined();
    expect(decodeRevert(undefined)).toBeUndefined();
    expect(revertName("0x")).toBe("EmptyRevert");
    const str = encodeErrorResult({ abi: parseAbi(["error Error(string)"]), errorName: "Error", args: ["nope"] });
    expect(revertName(str)).toBe("nope");
    const panic = encodeErrorResult({ abi: parseAbi(["error Panic(uint256)"]), errorName: "Panic", args: [0x11n] });
    expect(revertName(panic)).toBe("Panic");
  });
});

describe("revertReason", () => {
  it("names a vault error that bubbled through the autopilot, which viem alone cannot decode", () => {
    const data = encodeErrorResult({ abi: omegaVaultAbi, errorName: "BadRange" });
    const inner = new ContractFunctionRevertedError({ abi: curatorAutopilotAbi, data, functionName: "rebalanceWithSignal" });
    expect(inner.data).toBeUndefined();
    const outer = new BaseError("call failed", { cause: inner });
    expect(revertReason(outer)).toEqual({ name: "BadRange", args: [] });
  });

  it("uses viem's decoding when the called contract declares the error", () => {
    const data = encodeErrorResult({ abi: curatorAutopilotAbi, errorName: "BadSignature" });
    const inner = new ContractFunctionRevertedError({ abi: curatorAutopilotAbi, data, functionName: "rebalanceWithSignal" });
    expect(revertReason(inner)?.name).toBe("BadSignature");
  });

  it("returns undefined for anything that is not a revert", () => {
    expect(revertReason(new Error("socket hang up"))).toBeUndefined();
    expect(revertReason(new BaseError("rpc down"))).toBeUndefined();
    expect(revertReason("nope")).toBeUndefined();
  });
});

describe("client.wouldAccept", () => {
  function clientReturning(result: readonly [boolean, Hex]) {
    const seen: { functionName: string; address: Address; args: readonly unknown[] }[] = [];
    const publicClient = {
      simulateContract: async (p: { functionName: string; address: Address; args: readonly unknown[]; abi: unknown }) => {
        seen.push(p);
        expect(p.abi).toBe(omegaLensAbi);
        return { result };
      },
    } as unknown as PublicClient;
    const omega = createOmegaClient({ publicClient, deployment: { hook: A, vault: A, autopilot: A, lens: LENS } });
    return { omega, seen };
  }

  it("returns ok with no reason", async () => {
    const { omega, seen } = clientReturning([true, "0x"]);
    expect(await omega.wouldAccept(4, -600, 660)).toEqual({ ok: true, data: "0x" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.functionName).toBe("wouldAccept");
    expect(seen[0]!.address).toBe(LENS);
    expect(seen[0]!.args).toEqual([4n, -600, 660]);
  });

  it("decodes the vault's custom error into `reason`", async () => {
    for (const errorName of ["BadRange", "RebalanceCooldown", "PriceUnanchored"] as const) {
      const data = encodeErrorResult({ abi: omegaVaultAbi, errorName });
      const { omega } = clientReturning([false, data]);
      expect(await omega.wouldAccept(4n, -600, 660)).toEqual({ ok: false, reason: errorName, data });
    }
  });

  it("keeps PriceGuard's arguments", async () => {
    const data = encodeErrorResult({ abi: omegaVaultAbi, errorName: "PriceGuard", args: [-500, -120] });
    const { omega } = clientReturning([false, data]);
    expect(await omega.wouldAccept(4n, -600, 660)).toEqual({ ok: false, reason: "PriceGuard", args: [-500, -120], data });
  });

  it("still answers when the revert is not an OmegaFI error", async () => {
    const { omega } = clientReturning([false, "0xdeadbeef"]);
    expect(await omega.wouldAccept(4n, -600, 660)).toEqual({ ok: false, reason: "Unknown(0xdeadbeef)", data: "0xdeadbeef" });
    const empty = clientReturning([false, "0x"]);
    expect((await empty.omega.wouldAccept(4n, -600, 660)).reason).toBe("EmptyRevert");
  });

  it("rejects ticks that are not int24 before any RPC", async () => {
    const { omega, seen } = clientReturning([true, "0x"]);
    await expect(omega.wouldAccept(4n, 1.5, 60)).rejects.toThrow(RangeError);
    await expect(omega.wouldAccept(4n, -(2 ** 23) - 1, 60)).rejects.toThrow(RangeError);
    await expect(omega.wouldAccept(-1, -60, 60)).rejects.toThrow(RangeError);
    expect(seen).toHaveLength(0);
  });
});
