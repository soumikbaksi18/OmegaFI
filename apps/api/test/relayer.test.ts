import { describe, expect, it } from "vitest";
import { BaseError, ContractFunctionRevertedError, encodeErrorResult, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { curatorAutopilotAbi, omegaVaultAbi } from "@omegafi/shared";

import { HttpError } from "../src/errors";
import { RateLimiter } from "../src/rateLimit";
import { parseSignal, relaySignal, type RelayDeps } from "../src/relayer";
import { deployment, fakeChain, TX_HASH, vaultError } from "./helpers";

function depsFor(chain: ReturnType<typeof fakeChain>, limit = 10): RelayDeps {
  return { omega: chain.omega, limiter: new RateLimiter(limit, 60_000), inFlight: new Set(), receiptTimeoutMs: 50 };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error("expected the relayer to refuse");
}

describe("parseSignal", () => {
  const sig = `0x${"11".repeat(65)}`;
  const ok = { id: "4", tickLower: -600, tickUpper: 660, deadline: "20000", signature: sig };

  it("accepts numbers or decimal strings and freezes the result", () => {
    const s = parseSignal({ ...ok, id: 4, tickLower: "-600", deadline: 20000 });
    expect(s).toEqual({ id: 4n, tickLower: -600, tickUpper: 660, deadline: 20000n, signature: sig });
    expect(Object.isFrozen(s)).toBe(true);
  });

  it.each([
    ["id", -1],
    ["id", "0x4"],
    ["id", 1.5],
    ["id", null],
    ["tickLower", 2 ** 23],
    ["tickLower", "1e3"],
    ["tickUpper", 0.5],
    ["tickUpper", undefined],
    ["deadline", (2n ** 64n).toString()],
    ["deadline", "soon"],
    ["signature", "0x1234"],
    ["signature", `0x${"11".repeat(64)}`],
    ["signature", `0x${"zz".repeat(65)}`],
    ["signature", 7],
  ])("rejects a bad %s (%s) with 400", (field, value) => {
    try {
      parseSignal({ ...ok, [field]: value });
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
      expect((e as HttpError).status).toBe(400);
      expect((e as HttpError).details.field).toBe(field);
    }
  });

  it("rejects non-objects", () => {
    for (const body of [null, "x", 3, []]) expect(() => parseSignal(body)).toThrow(HttpError);
  });
});

describe("relaySignal", () => {
  it("relays a correctly signed range with exactly the manager's values", async () => {
    const chain = fakeChain();
    const body = await chain.signedBody({ id: 4n, tickLower: -1200, tickUpper: 1260, deadline: 12_345n });
    const res = await relaySignal(depsFor(chain), body);

    expect(res).toEqual({
      hash: TX_HASH,
      id: 4n,
      tickLower: -1200,
      tickUpper: 1260,
      deadline: 12_345n,
      signer: chain.manager.address,
      relayer: chain.relayer.address,
    });
    // signer check, then dry run, then simulation, then (only then) the transaction
    expect(chain.order.slice(0, 2).sort()).toEqual(["read:signalHash", "read:signerOf"]);
    expect(chain.order.slice(2)).toEqual(["simulate:wouldAccept", "simulate:rebalanceWithSignal", "write:rebalanceWithSignal"]);

    const sent = chain.writeContract.mock.calls[0]![0];
    expect(sent.address).toBe(deployment.autopilot);
    expect(sent.abi).toBe(curatorAutopilotAbi);
    expect(sent.args).toEqual([4n, -1200, 1260, 12_345n, body.signature]);
    expect(sent.account).toBe(chain.relayer);
    const simulated = chain.simulateContract.mock.calls.find((c) => c[0].functionName === "rebalanceWithSignal")![0];
    expect(simulated.args).toEqual(sent.args);
    const dryRun = chain.simulateContract.mock.calls.find((c) => c[0].functionName === "wouldAccept")![0];
    expect(dryRun.args).toEqual([4n, -1200, 1260]);
  });

  it("rejects a signature from the wrong key before any transaction or simulation", async () => {
    const chain = fakeChain();
    const stranger = privateKeyToAccount(generatePrivateKey());
    const body = await chain.signedBody({}, stranger);
    const err = await refusal(relaySignal(depsFor(chain), body));

    expect(err.status).toBe(403);
    expect(err.code).toBe("BadSignature");
    expect(err.details).toEqual({ recovered: stranger.address, signer: chain.manager.address });
    expect(chain.writeContract).not.toHaveBeenCalled();
    expect(chain.simulateContract).not.toHaveBeenCalled();
    expect(chain.order.sort()).toEqual(["read:signalHash", "read:signerOf"]);
  });

  it("rejects a range that was changed after signing: the relayer cannot move a manager's range", async () => {
    const chain = fakeChain();
    const body = await chain.signedBody({ tickLower: -600, tickUpper: 660 });
    for (const tampered of [
      { ...body, tickUpper: 720 },
      { ...body, tickLower: -660 },
      { ...body, id: "5" },
      { ...body, deadline: "20001" },
    ]) {
      const err = await refusal(relaySignal(depsFor(chain), tampered));
      expect(err.status).toBe(403);
    }
    expect(chain.writeContract).not.toHaveBeenCalled();
    expect(chain.simulateContract).not.toHaveBeenCalled();
  });

  it("rejects a signature made for an older nonce (replay)", async () => {
    const chain = fakeChain();
    const body = await chain.signedBody();
    chain.state.nonce = 1n; // the signal was applied; the autopilot's hash has moved on
    const err = await refusal(relaySignal(depsFor(chain), body));
    expect(err.status).toBe(403);
    expect(chain.sent()).toEqual([]);
  });

  it("refuses a strategy with no signer", async () => {
    const chain = fakeChain({ signer: zeroAddress });
    const err = await refusal(relaySignal(depsFor(chain), await chain.signedBody()));
    expect([err.status, err.code]).toEqual([422, "NoSigner"]);
    expect(chain.sent()).toEqual([]);
  });

  it("returns the vault's reason when the dry run fails, and sends nothing", async () => {
    const chain = fakeChain({ accept: [false, vaultError("BadRange")] });
    const err = await refusal(relaySignal(depsFor(chain), await chain.signedBody()));
    expect([err.status, err.code]).toEqual([422, "RangeRefused"]);
    expect(err.details).toEqual({ reason: "BadRange" });
    expect(chain.order).not.toContain("simulate:rebalanceWithSignal");
    expect(chain.sent()).toEqual([]);
  });

  it("includes the arguments of PriceGuard", async () => {
    const data = encodeErrorResult({ abi: omegaVaultAbi, errorName: "PriceGuard", args: [-500, -120] });
    const chain = fakeChain({ accept: [false, data] });
    const err = await refusal(relaySignal(depsFor(chain), await chain.signedBody()));
    expect(err.details).toEqual({ reason: "PriceGuard", args: [-500, -120] });
  });

  it("sends nothing when the simulation of the real transaction reverts", async () => {
    const data = encodeErrorResult({ abi: curatorAutopilotAbi, errorName: "SignalExpired" });
    const revert = new ContractFunctionRevertedError({ abi: curatorAutopilotAbi, data, functionName: "rebalanceWithSignal" });
    const chain = fakeChain({ simulateError: new BaseError("reverted", { cause: revert }) });
    const deps = depsFor(chain);
    const err = await refusal(relaySignal(deps, await chain.signedBody()));
    expect([err.status, err.code]).toEqual([422, "SimulationFailed"]);
    expect(err.details).toEqual({ reason: "SignalExpired" });
    expect(chain.sent()).toEqual([]);
    expect(deps.inFlight.size).toBe(0);
  });

  it("answers 502 without leaking details when the RPC fails", async () => {
    const chain = fakeChain({ simulateError: new Error("fetch failed https://rpc.example/v2/SECRET-KEY") });
    const err = await refusal(relaySignal(depsFor(chain), await chain.signedBody()));
    expect([err.status, err.code]).toEqual([502, "SendFailed"]);
    expect(JSON.stringify([err.message, err.details])).not.toContain("SECRET-KEY");
  });

  it("rate-limits per strategy, counting only correctly signed requests", async () => {
    const chain = fakeChain({ accept: [false, vaultError("RebalanceCooldown")] });
    const deps = depsFor(chain, 2);
    const stranger = privateKeyToAccount(generatePrivateKey());
    // a stranger's bad signatures do not use up the manager's budget
    for (let i = 0; i < 5; i++) {
      expect((await refusal(relaySignal(deps, await chain.signedBody({}, stranger)))).status).toBe(403);
    }
    expect((await refusal(relaySignal(deps, await chain.signedBody()))).code).toBe("RangeRefused");
    expect((await refusal(relaySignal(deps, await chain.signedBody()))).code).toBe("RangeRefused");
    const limited = await refusal(relaySignal(deps, await chain.signedBody()));
    expect([limited.status, limited.code]).toEqual([429, "RateLimited"]);
    expect(limited.headers["Retry-After"]).toBeDefined();
    // another strategy has its own budget
    expect((await refusal(relaySignal(deps, await chain.signedBody({ id: 5n })))).code).toBe("RangeRefused");
    expect(chain.sent()).toEqual([]);
  });

  it("holds one in-flight transaction per strategy until it is mined", async () => {
    const chain = fakeChain();
    const deps = { ...depsFor(chain), receiptTimeoutMs: 10_000 };
    const body = await chain.signedBody();
    await relaySignal(deps, body);
    expect(deps.inFlight.has("4")).toBe(true);
    const dup = await refusal(relaySignal(deps, body));
    expect([dup.status, dup.code]).toEqual([409, "SignalInFlight"]);
    expect(chain.sent()).toHaveLength(1);

    chain.releaseReceipt();
    await new Promise((r) => setTimeout(r, 5));
    expect(deps.inFlight.size).toBe(0);
  });

  it("is off without a relayer key", async () => {
    const chain = fakeChain({}, { wallet: false });
    const err = await refusal(relaySignal(depsFor(chain), await chain.signedBody()));
    expect([err.status, err.code]).toEqual([503, "RelayerDisabled"]);
    expect(chain.order).toEqual([]);
  });
});
