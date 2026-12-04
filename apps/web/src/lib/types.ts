// Front-end mirrors of the CuratorHook's on-chain data (Execution.MD §3.2).
// Mock data uses these shapes today; the wagmi reads will return the same shapes later.

export type StrategyId = "wide" | "tight" | "adaptive" | "ai-pilot" | "volume-seeker";

export type PolicyKind = "StaticWidth" | "Volatility" | "AgentSignal" | "VolumeSeeker";

export type AssetName =
  | "glass-disc"
  | "glass-ribbon"
  | "glass-eye"
  | "glass-panels"
  | "glass-orbit"
  | "glass-pyramid";

export interface Pool {
  id: "A" | "B";
  pair: string;
  feeTier: number; // percent, e.g. 0.3
  tickSpacing: number;
}

/** Mirrors `strategyScore(id, window)`, already converted from bps to percent. */
export interface Scorecard {
  feeApr: number; // % per year, from fees actually earned in-hook
  /** Proof of Alpha: % one share gained (or lost) against just holding its tokens, over `window`. Live only. */
  alpha?: number;
  timeInRange: number; // % of tracked seconds the price sat inside the range
  volTicks: number; // EWMA of |Δtick| per swap
  window: string; // "7d" in demo; live: the measured checkpoint window, e.g. "6h"
  block: number; // block the scorecard was read at
}

export interface PendingUpgrade {
  toLabel: string;
  summary: string;
  etaSeconds: number; // seconds from app load
  etaTs?: number; // live: absolute unix eta from CuratorAutopilot.pendingUpgrade
}

export interface AiInfo {
  /** 0-1. Absent in live mode: the agent's confidence is not stored on-chain. */
  confidence?: number;
  rationale: string;
  lastSignal: string;
}

export interface Strategy {
  id: StrategyId;
  name: string;
  tagline: string;
  policy: PolicyKind;
  policyLabel: string;
  pool: Pool;
  rangeLower: number; // price, USDC per WETH
  rangeUpper: number;
  scorecard: Scorecard;
  tvlUsd: number;
  sharePrice: number; // USD per share
  curator: string;
  asset: AssetName;
  accent: [string, string];
  history: number[]; // daily fee APR, last 14 days
  pendingUpgrade?: PendingUpgrade;
  ai?: AiInfo;
}

export interface Position {
  strategyId: StrategyId;
  shares: number;
  valueUsd: number;
  pnl7dUsd: number;
}

/** Mirrors `recommend(lp)`. */
export interface Recommendation {
  from: StrategyId;
  to: StrategyId;
  expectedGainBps: number;
  reason: string;
}

export type ActivityKind =
  | "deposit"
  | "withdraw"
  | "migrate"
  | "rebalance"
  | "signal-accepted"
  | "signal-rejected"
  | "upgrade-proposed"
  | "opt-out"
  | "auto-follow";

export interface ActivityItem {
  id: string;
  kind: ActivityKind;
  title: string;
  detail: string;
  day: "Today" | "Yesterday" | "Earlier";
  time: string;
  txHash: string;
  amountUsd?: number;
  rationale?: string;
}

export interface AutoFollowConfig {
  enabled: boolean;
  minImprovementBps: number;
  maxSlippageBps: number;
  cooldownHours: number;
  allowed: StrategyId[];
}
