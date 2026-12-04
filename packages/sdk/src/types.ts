import type {
  Account,
  Address,
  Chain,
  Hex,
  PublicClient,
  ReadContractReturnType,
  TransactionReceipt,
  WalletClient,
  WatchContractEventOnLogsParameter,
} from "viem";
import type { curatorAutopilotAbi, curatorHookAbi, Deployment, omegaLensAbi, omegaVaultAbi } from "@omegafi/shared";

/** The four contracts the SDK talks to. A full `Deployment` from @omegafi/shared satisfies this. */
export type OmegaAddresses = Pick<Deployment, "hook" | "vault" | "autopilot" | "lens">;

/**
 * The part of a viem public client the SDK uses. Any `createPublicClient(...)` result fits, whatever its chain
 * (viem's own `PublicClient` type is not assignable across chains with custom block formats, such as OP-stack
 * chains, which is why the SDK does not ask for it).
 */
export type OmegaPublicClient = {
  readContract: PublicClient["readContract"];
  simulateContract: PublicClient["simulateContract"];
  watchContractEvent: PublicClient["watchContractEvent"];
  waitForTransactionReceipt: (args: { hash: Hex }) => Promise<TransactionReceipt>;
  getBlock: () => Promise<{ timestamp: bigint }>;
};

/** The part of a viem wallet client the SDK uses. Any `createWalletClient(...)` result fits. */
export type OmegaWalletClient = {
  account?: Account | undefined;
  chain?: Chain | undefined;
  writeContract: WalletClient["writeContract"];
  signMessage: WalletClient["signMessage"];
};

export type OmegaClientConfig = {
  publicClient: OmegaPublicClient;
  /** Needed for anything that signs or sends. Reads, previews and events work without it. */
  walletClient?: OmegaWalletClient;
  /** `getDeployment(chainId)` from @omegafi/shared, or just `{ hook, vault, autopilot, lens }`. */
  deployment: OmegaAddresses;
};

/** Strategy ids and other uint256 inputs. Numbers must be safe non-negative integers. */
export type IdLike = bigint | number;

// Return shapes come straight from the generated ABIs, so they follow the contracts when the ABIs are re-synced.
export type StrategyView = ReadContractReturnType<typeof omegaLensAbi, "strategy">;
export type PositionView = ReadContractReturnType<typeof omegaLensAbi, "positions">[number];
export type MarketView = ReadContractReturnType<typeof omegaLensAbi, "market">;
export type Scorecard = ReadContractReturnType<typeof curatorAutopilotAbi, "scorecard">;
export type VaultStrategy = ReadContractReturnType<typeof omegaVaultAbi, "getStrategy">;

export type Guard = {
  /** Seconds the TWAP averages over. */
  twapWindow: number;
  /** Largest |spot - TWAP| in ticks at which price-sensitive actions are allowed. */
  maxDeviation: number;
  /** Seconds between rebalances of a strategy that is still in range. */
  cooldown: number;
};

export type Evidence = {
  /** Measured edge of `toId` over `fromId`, annualised, in basis points. */
  edgeBps: bigint;
  /** Log-likelihood ratio, 1e4-scaled. Compare with the autopilot's EVIDENCE_NEEDED_E4. */
  llrE4: bigint;
  /** Shared checkpoint intervals the test used. */
  samples: bigint;
  confirmed: boolean;
};

export type FollowTarget = {
  /** 0n when no strategy has confirmed evidence against `fromId`. */
  toId: bigint;
  edgeBps: bigint;
  llrE4: bigint;
};

export type DepositPreview = { shares: bigint; amount0: bigint; amount1: bigint };
export type WithdrawPreview = { amount0: bigint; amount1: bigint };

export type AcceptResult = {
  ok: boolean;
  /**
   * Why the vault would refuse, as its custom error name: "BadRange", "PriceGuard", "RebalanceCooldown",
   * "PriceUnanchored", "UnknownStrategy", ... `Unknown(0x<selector>)` when the error is not an OmegaFI one.
   * Undefined when `ok`.
   */
  reason?: string;
  /** The error's arguments when it has any, e.g. [spot, twap] for PriceGuard. */
  args?: readonly unknown[];
  /** The raw revert data the lens returned. "0x" when `ok`. */
  data: Hex;
};

export type RangeInput = { id: IdLike; tickLower: number; tickUpper: number };
export type SignRangeInput = RangeInput & {
  /** Unix seconds. The autopilot refuses the signal after this. */
  deadline: IdLike;
  /** Sign with this account instead of the wallet client's. Useful when the signing key never sends transactions. */
  account?: Account | Address;
};
export type SubmitRangeInput = RangeInput & { deadline: IdLike; signature: Hex };
export type ProposeInput = RangeInput & {
  /** Unix seconds. Default: the latest block's timestamp + `ttlSeconds`. */
  deadline?: IdLike;
  /** Lifetime of the signature when `deadline` is not given. Default 600. */
  ttlSeconds?: number;
};
export type ProposeResult =
  | { ok: true; hash: Hex; signature: Hex; deadline: bigint }
  | { ok: false; reason: string; args?: readonly unknown[]; data: Hex };

export type DepositInput = {
  id: IdLike;
  amount0Max: bigint;
  amount1Max: bigint;
  /** Fewest shares you accept. Take it from `previewDeposit`, less your tolerance. */
  minShares: bigint;
  /** Approve the vault for whatever allowance is missing before depositing. Default false. */
  approve?: boolean;
};
export type WithdrawInput = {
  id: IdLike;
  shares: bigint;
  amount0Min?: bigint;
  amount1Min?: bigint;
  /** Receiver of the tokens. Default: the sender. */
  to?: Address;
};
export type MigrateInput = { fromId: IdLike; toId: IdLike; shares: bigint; minSharesOut: bigint };
export type AutoFollowInput = {
  enabled: boolean;
  /** Annualised alpha edge another strategy must show, in basis points (0..65535). */
  minEdgeBps: number;
  /** Most value a move may cost you, in basis points (0..65535). */
  maxLossBps: number;
};

export type OutOfRangeLog = WatchContractEventOnLogsParameter<typeof curatorHookAbi, "OutOfRange", true>[number];
export type RebalanceLog = WatchContractEventOnLogsParameter<typeof omegaVaultAbi, "Rebalance", true>[number];
export type DepositLog = WatchContractEventOnLogsParameter<typeof omegaVaultAbi, "Deposit", true>[number];
export type WithdrawLog = WatchContractEventOnLogsParameter<typeof omegaVaultAbi, "Withdraw", true>[number];
export type MigrateLog = WatchContractEventOnLogsParameter<typeof omegaVaultAbi, "Migrate", true>[number];
export type CheckpointLog = WatchContractEventOnLogsParameter<
  typeof curatorAutopilotAbi,
  "CheckpointWritten",
  true
>[number];

type Handler<T> = (log: T) => void | Promise<void>;

export type WatchHandlers = {
  /** The hook saw the pool price leave a strategy's range: it has stopped earning. */
  onOutOfRange?: Handler<OutOfRangeLog>;
  onRebalance?: Handler<RebalanceLog>;
  onDeposit?: Handler<DepositLog>;
  onWithdraw?: Handler<WithdrawLog>;
  onMigrate?: Handler<MigrateLog>;
  /** The autopilot wrote a scorecard checkpoint for a strategy. */
  onCheckpoint?: Handler<CheckpointLog>;
  /** Transport errors, and anything a handler throws. Default: console.error. */
  onError?: (error: unknown) => void;
  /** Only events of this strategy. For migrations: either side. */
  id?: IdLike;
  /** Polling interval in ms, passed to viem. */
  pollingInterval?: number;
};

export type Unwatch = () => void;
