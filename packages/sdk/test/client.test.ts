import { describe, expect, it, vi } from "vitest";
import { encodeErrorResult, erc20Abi, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { curatorAutopilotAbi, curatorHookAbi, omegaVaultAbi } from "@omegafi/shared";

import { computeSignalHash, createOmegaClient, recoverSignalSigner } from "../src";

const deployment = {
  hook: "0x0000000000000000000000000000000000000001",
  vault: "0x0000000000000000000000000000000000000002",
  autopilot: "0x0000000000000000000000000000000000000003",
  lens: "0x0000000000000000000000000000000000000004",
} as const satisfies Record<string, Address>;
const TOKEN0: Address = "0x00000000000000000000000000000000000000c0";
const TOKEN1: Address = "0x00000000000000000000000000000000000000c1";

type Call = { address: Address; abi: unknown; functionName: string; args?: readonly unknown[]; account?: unknown };

function setup(opts: { accept?: readonly [boolean, Hex]; allowance?: bigint } = {}) {
  const account = privateKeyToAccount(generatePrivateKey());
  const order: string[] = [];
  const hashOf = (args: readonly unknown[]) => {
    const [id, tickLower, tickUpper, deadline] = args as [bigint, number, number, bigint];
    return computeSignalHash({ chainId: 31337, autopilot: deployment.autopilot, nonce: 0n, id, tickLower, tickUpper, deadline });
  };
  const readContract = vi.fn(async (p: Call) => {
    order.push(`read:${p.functionName}`);
    if (p.functionName === "signalHash") return hashOf(p.args ?? []);
    if (p.functionName === "allowance") return opts.allowance ?? 0n;
    if (p.functionName === "strategy") return { currency0: TOKEN0, currency1: TOKEN1 };
    throw new Error(`unexpected read ${p.functionName}`);
  });
  const simulateContract = vi.fn(async (p: Call) => {
    order.push(`simulate:${p.functionName}`);
    if (p.functionName === "wouldAccept") return { result: opts.accept ?? [true, "0x"] };
    return { result: undefined };
  });
  const writeContract = vi.fn(async (p: Call) => {
    order.push(`write:${p.functionName}`);
    return "0xabc" as Hex;
  });
  const signMessage = vi.fn(async (p: { message: { raw: Hex } }) => {
    order.push("sign");
    return account.signMessage({ message: p.message });
  });
  const stops = [vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn()];
  const watchContractEvent = vi.fn((p: { eventName: string }) => {
    void p;
    return stops[watchContractEvent.mock.calls.length - 1]!;
  });
  const publicClient = {
    readContract,
    simulateContract,
    watchContractEvent,
    getBlock: async () => ({ timestamp: 1_000n }),
    waitForTransactionReceipt: async () => ({ status: "success" }),
  } as unknown as PublicClient;
  const walletClient = { account, chain: undefined, writeContract, signMessage } as unknown as WalletClient;
  const omega = createOmegaClient({ publicClient, walletClient, deployment });
  return { omega, account, order, readContract, simulateContract, writeContract, signMessage, watchContractEvent, stops, hashOf };
}

describe("createOmegaClient", () => {
  it("rejects a deployment with a missing address", () => {
    const bad = { ...deployment, lens: "0x123" as Address };
    expect(() => createOmegaClient({ publicClient: {} as PublicClient, deployment: bad })).toThrow(/deployment.lens/);
  });

  it("write actions without a wallet fail with a clear message", async () => {
    const omega = createOmegaClient({ publicClient: {} as PublicClient, deployment });
    await expect(
      omega.submitRange({ id: 1, tickLower: -60, tickUpper: 60, deadline: 1, signature: "0x00" }),
    ).rejects.toThrow(/walletClient/);
    await expect(omega.signRange({ id: 1, tickLower: -60, tickUpper: 60, deadline: 1 })).rejects.toThrow(/walletClient/);
  });
});

describe("manager actions", () => {
  it("submitRange simulates, then sends exactly the same call to the autopilot", async () => {
    const t = setup();
    const signature = "0x1234" as Hex;
    await t.omega.submitRange({ id: 4, tickLower: -600, tickUpper: 660, deadline: 99n, signature });
    expect(t.order).toEqual(["simulate:rebalanceWithSignal", "write:rebalanceWithSignal"]);
    const sim = t.simulateContract.mock.calls[0]![0];
    const sent = t.writeContract.mock.calls[0]![0];
    expect(sent.address).toBe(deployment.autopilot);
    expect(sent.abi).toBe(curatorAutopilotAbi);
    expect(sent.args).toEqual([4n, -600, 660, 99n, signature]);
    expect(sim.args).toEqual(sent.args);
    expect(sim.account).toBe(t.account);
  });

  it("submitRange sends nothing when the simulation reverts", async () => {
    const t = setup();
    t.simulateContract.mockRejectedValueOnce(new Error("execution reverted"));
    await expect(
      t.omega.submitRange({ id: 4, tickLower: -600, tickUpper: 660, deadline: 99n, signature: "0x12" }),
    ).rejects.toThrow("execution reverted");
    expect(t.writeContract).not.toHaveBeenCalled();
  });

  it("proposeAndSubmit: wouldAccept, then sign, then submit, with the range untouched", async () => {
    const t = setup();
    const res = await t.omega.proposeAndSubmit({ id: 4, tickLower: -600, tickUpper: 660 });
    expect(t.order).toEqual([
      "simulate:wouldAccept",
      "read:signalHash",
      "sign",
      "simulate:rebalanceWithSignal",
      "write:rebalanceWithSignal",
    ]);
    if (!res.ok) throw new Error("expected ok");
    expect(res.hash).toBe("0xabc");
    expect(res.deadline).toBe(1_600n); // block timestamp 1000 + default ttl 600
    const sent = t.writeContract.mock.calls[0]![0];
    expect(sent.args).toEqual([4n, -600, 660, 1_600n, res.signature]);
    const hash = t.hashOf([4n, -600, 660, 1_600n]);
    expect(await recoverSignalSigner(hash, res.signature)).toBe(t.account.address);
  });

  it("proposeAndSubmit signs and sends nothing when the vault would refuse", async () => {
    const data = encodeErrorResult({ abi: omegaVaultAbi, errorName: "RebalanceCooldown" });
    const t = setup({ accept: [false, data] });
    const res = await t.omega.proposeAndSubmit({ id: 4, tickLower: -600, tickUpper: 660 });
    expect(res).toEqual({ ok: false, reason: "RebalanceCooldown", args: undefined, data });
    expect(t.order).toEqual(["simulate:wouldAccept"]);
    expect(t.signMessage).not.toHaveBeenCalled();
    expect(t.writeContract).not.toHaveBeenCalled();
  });
});

describe("LP actions", () => {
  it("approvals go to the vault, never the hook", async () => {
    const t = setup();
    await t.omega.approveVault(TOKEN0, 5n);
    const sent = t.writeContract.mock.calls[0]![0];
    expect(sent.address).toBe(TOKEN0);
    expect(sent.abi).toBe(erc20Abi);
    expect(sent.functionName).toBe("approve");
    expect(sent.args).toEqual([deployment.vault, 5n]);
  });

  it("deposit with approve: tops up both allowances, then simulates and deposits on the vault", async () => {
    const t = setup({ allowance: 0n });
    await t.omega.deposit({ id: 2, amount0Max: 10n, amount1Max: 20n, minShares: 1n, approve: true });
    expect(t.order).toEqual([
      "read:strategy",
      "read:allowance",
      "write:approve",
      "read:allowance",
      "write:approve",
      "simulate:deposit",
      "write:deposit",
    ]);
    const approvals = t.writeContract.mock.calls.slice(0, 2).map((c) => c[0]);
    expect(approvals.map((a) => a.address)).toEqual([TOKEN0, TOKEN1]);
    expect(approvals.map((a) => a.args)).toEqual([
      [deployment.vault, 10n],
      [deployment.vault, 20n],
    ]);
    const dep = t.writeContract.mock.calls[2]![0];
    expect(dep.address).toBe(deployment.vault);
    expect(dep.args).toEqual([2n, 10n, 20n, 1n]);
  });

  it("deposit skips approvals that are already in place", async () => {
    const t = setup({ allowance: 1_000n });
    await t.omega.deposit({ id: 2, amount0Max: 10n, amount1Max: 20n, minShares: 1n, approve: true });
    expect(t.order.filter((o) => o.startsWith("write:"))).toEqual(["write:deposit"]);
  });

  it("withdraw defaults the receiver to the sender and the minimums to zero", async () => {
    const t = setup();
    await t.omega.withdraw({ id: 2, shares: 7n });
    expect(t.writeContract.mock.calls[0]![0].args).toEqual([2n, 7n, 0n, 0n, t.account.address]);
  });

  it("migrate, setAutoFollow and follow hit the right contracts", async () => {
    const t = setup();
    await t.omega.migrate({ fromId: 1, toId: 2, shares: 5n, minSharesOut: 4n });
    await t.omega.setAutoFollow({ enabled: true, minEdgeBps: 200, maxLossBps: 50 });
    await t.omega.follow({ user: t.account.address, fromId: 1 });
    const [m, s, f] = t.writeContract.mock.calls.map((c) => c[0]);
    expect([m!.address, m!.functionName, m!.args]).toEqual([deployment.vault, "migrate", [1n, 2n, 5n, 4n]]);
    expect([s!.address, s!.functionName, s!.args]).toEqual([deployment.autopilot, "setAutoFollow", [true, 200, 50]]);
    expect([f!.address, f!.functionName, f!.args]).toEqual([deployment.autopilot, "follow", [t.account.address, 1n]]);
  });
});

describe("watch", () => {
  it("subscribes each event on the contract that emits it, and unsubscribes them all", () => {
    const t = setup();
    const noop = () => {};
    const stop = t.omega.watch({
      onOutOfRange: noop,
      onRebalance: noop,
      onDeposit: noop,
      onWithdraw: noop,
      onMigrate: noop,
      onCheckpoint: noop,
      id: 3,
    });
    const subs = t.watchContractEvent.mock.calls.map((c) => c[0] as unknown as Call & { eventName: string });
    expect(subs.map((s) => [s.eventName, s.address])).toEqual([
      ["OutOfRange", deployment.hook],
      ["Rebalance", deployment.vault],
      ["Deposit", deployment.vault],
      ["Withdraw", deployment.vault],
      ["Migrate", deployment.vault],
      ["CheckpointWritten", deployment.autopilot],
    ]);
    expect(subs[0]!.abi).toBe(curatorHookAbi);
    expect(subs[0]!.args).toEqual({ id: 3n });
    expect(subs[4]!.args).toBeUndefined(); // Migrate is filtered in code: either side may match
    stop();
    stop();
    for (const s of t.stops) expect(s).toHaveBeenCalledTimes(1);
  });

  it("only subscribes the handlers given", () => {
    const t = setup();
    t.omega.watch({ onRebalance: () => {} });
    expect(t.watchContractEvent).toHaveBeenCalledTimes(1);
  });

  it("filters migrations by either side and survives a throwing handler", async () => {
    const t = setup();
    const seen: bigint[] = [];
    const errors: unknown[] = [];
    t.omega.watch({
      id: 3,
      onMigrate: (log) => {
        if (log.args.sharesIn === 13n) throw new Error("boom");
        seen.push(log.args.sharesIn);
      },
      onError: (e) => errors.push(e),
    });
    const sub = t.watchContractEvent.mock.calls[0]![0] as unknown as { onLogs: (logs: unknown[]) => void };
    sub.onLogs([
      { args: { fromId: 3n, toId: 1n, sharesIn: 11n } },
      { args: { fromId: 1n, toId: 2n, sharesIn: 12n } },
      { args: { fromId: 3n, toId: 2n, sharesIn: 13n } },
      { args: { fromId: 2n, toId: 3n, sharesIn: 14n } },
    ]);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([11n, 14n]);
    expect(errors).toHaveLength(1);
  });
});
