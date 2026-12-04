import { vi } from "vitest";
import { encodeErrorResult, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { omegaVaultAbi } from "@omegafi/shared";
import { computeSignalHash, createOmegaClient, type OmegaPublicClient, type OmegaWalletClient } from "@omegafi/sdk";

export const deployment = {
  hook: "0x0000000000000000000000000000000000000001",
  vault: "0x0000000000000000000000000000000000000002",
  autopilot: "0x0000000000000000000000000000000000000003",
  lens: "0x0000000000000000000000000000000000000004",
} as const satisfies Record<string, Address>;

export const CHAIN_ID = 31337;
export const TX_HASH = `0x${"ab".repeat(32)}` as Hex;

type Call = { address: Address; abi: unknown; functionName: string; args?: readonly unknown[]; account?: unknown };

export type ChainState = {
  /** autopilot.signerOf(id) */
  signer: Address;
  nonce: bigint;
  /** What lens.wouldAccept returns. */
  accept: readonly [boolean, Hex];
  /** Thrown by the simulation of rebalanceWithSignal, if set. */
  simulateError?: unknown;
  reads: Record<string, (args: readonly unknown[]) => unknown>;
  simulations: Record<string, (args: readonly unknown[]) => unknown>;
};

export const vaultError = (errorName: "BadRange" | "RebalanceCooldown" | "PriceUnanchored" | "UnknownStrategy" | "InRange") =>
  encodeErrorResult({ abi: omegaVaultAbi, errorName });

/**
 * A real SDK client over fake viem clients. The fake chain implements the autopilot's `signalHash` and
 * `signerOf` and the lens's `wouldAccept`; every call is recorded in `order`.
 */
export function fakeChain(overrides: Partial<ChainState> = {}, options: { wallet?: boolean } = {}) {
  const manager = privateKeyToAccount(generatePrivateKey());
  const relayer = privateKeyToAccount(generatePrivateKey());
  const state: ChainState = {
    signer: manager.address,
    nonce: 0n,
    accept: [true, "0x"],
    reads: {},
    simulations: {},
    ...overrides,
  };
  const order: string[] = [];

  const hashFor = (id: bigint, tickLower: number, tickUpper: number, deadline: bigint) =>
    computeSignalHash({ chainId: CHAIN_ID, autopilot: deployment.autopilot, nonce: state.nonce, id, tickLower, tickUpper, deadline });

  const readContract = vi.fn(async (p: Call) => {
    order.push(`read:${p.functionName}`);
    const args = p.args ?? [];
    const custom = state.reads[p.functionName];
    if (custom) return custom(args);
    if (p.functionName === "signalHash") {
      const [id, lo, hi, deadline] = args as [bigint, number, number, bigint];
      return hashFor(id, lo, hi, deadline);
    }
    if (p.functionName === "signerOf") return state.signer;
    throw new Error(`unexpected read ${p.functionName}`);
  });
  const simulateContract = vi.fn(async (p: Call) => {
    order.push(`simulate:${p.functionName}`);
    const custom = state.simulations[p.functionName];
    if (custom) return { result: custom(p.args ?? []) };
    if (p.functionName === "wouldAccept") return { result: state.accept };
    if (p.functionName === "rebalanceWithSignal" && state.simulateError) throw state.simulateError;
    return { result: undefined };
  });
  const writeContract = vi.fn(async (p: Call) => {
    order.push(`write:${p.functionName}`);
    return TX_HASH;
  });
  let releaseReceipt: () => void = () => {};
  const receiptGate = new Promise<void>((resolve) => (releaseReceipt = resolve));
  const waitForTransactionReceipt = vi.fn(async () => {
    await receiptGate;
    return { status: "success" as const };
  });

  const publicClient = {
    readContract,
    simulateContract,
    waitForTransactionReceipt,
    watchContractEvent: vi.fn(() => () => {}),
    getBlock: vi.fn(async () => ({ timestamp: 10_000n })),
  } as unknown as OmegaPublicClient;
  const walletClient = { account: relayer, chain: undefined, writeContract } as unknown as OmegaWalletClient;
  const omega = createOmegaClient({
    publicClient,
    walletClient: options.wallet === false ? undefined : walletClient,
    deployment,
  });

  /** A correctly signed POST /signals body, signed by `by` (default: the strategy's manager). */
  async function signedBody(
    range: { id?: bigint; tickLower?: number; tickUpper?: number; deadline?: bigint } = {},
    by = manager,
  ) {
    const r = { id: 4n, tickLower: -600, tickUpper: 660, deadline: 20_000n, ...range };
    const signature = await by.signMessage({ message: { raw: hashFor(r.id, r.tickLower, r.tickUpper, r.deadline) } });
    return { id: r.id.toString(), tickLower: r.tickLower, tickUpper: r.tickUpper, deadline: r.deadline.toString(), signature };
  }

  return {
    omega,
    state,
    order,
    manager,
    relayer,
    readContract,
    simulateContract,
    writeContract,
    waitForTransactionReceipt,
    releaseReceipt,
    signedBody,
    /** Calls that cost gas. */
    sent: () => order.filter((o) => o.startsWith("write:")),
  };
}
