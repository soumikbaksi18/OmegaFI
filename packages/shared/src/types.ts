export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export type PoolInfo = { fee: number; tickSpacing: number; poolId: Hex };

/** Shape of contracts/deployments/<chainId>.json, written by script/01_DeployOmega.s.sol. */
export type Deployment = {
  chainId: number;
  /** Block the deploy started at: where the indexer should begin scanning. */
  startBlock: number;
  deployer: Address;
  aiSigner: Address;
  poolManager: Address;
  /** CuratorHook: gates the pools and measures them. Holds no funds. */
  hook: Address;
  /** OmegaVault: holds the liquidity. Deposits, withdrawals, migrations and token approvals go here. */
  vault: Address;
  autopilot: Address;
  /** OmegaLens: leaderboard, positions and exact previews. */
  lens: Address;
  /** ManagerRegistry: owns the vault; managers list strategies here with a bond. */
  registry: Address;
  swapper: Address;
  staticWidthPolicy: Address;
  fullRangePolicy: Address;
  volatilityPolicy: Address;
  volumeSeekerPolicy: Address;
  /** Zero address when the deploy ran without V3_POSITION_MANAGER. */
  v3Importer: Address;
  mWETH: Address;
  mUSDC: Address;
  /** Sorted pool currencies: mWETH and mUSDC in address order. */
  currency0: Address;
  currency1: Address;
  /** 0.30% / spacing 60: Wide and Tight. */
  poolA: PoolInfo;
  /** 0.05% / spacing 10: Adaptive and AI Pilot. */
  poolB: PoolInfo;
  /** On-chain strategy ids for the app's strategy cards. */
  strategies: { wide: number; tight: number; adaptive: number; aiPilot: number; seeker: number };
};

/** CuratorAutopilot.scorecard() return value. */
export type Scorecard = {
  /** Proof of Alpha: one share now vs. just holding the tokens it held at the start of the window. */
  alphaBps: bigint;
  feeAprBps: bigint;
  timeInRangeBps: bigint;
  volTicks: number;
  window: number;
  amount0: bigint;
  amount1: bigint;
  /** TVL priced in currency1 units. */
  tvl1: bigint;
  sharePrice1e18: bigint;
  inRange: boolean;
};
