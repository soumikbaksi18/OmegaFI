import type {
  ActivityItem,
  AutoFollowConfig,
  Pool,
  Position,
  Recommendation,
  Strategy,
  StrategyId,
} from "./types";

// Demo data. Every number here will come from CuratorHook reads (scorecard, recommend,
// previewMigrate) and the API indexer once contracts are on Sepolia.

export const DEMO_ADDRESS = "0x3F9a6c41E2b07d5A8e1f0C3b9D4e27aB51c0C21b";
export const ETH_PRICE = 3412.58;
export const BLOCK = 7_481_206;

const POOL_A: Pool = { id: "A", pair: "mWETH / mUSDC", feeTier: 0.3, tickSpacing: 60 };
const POOL_B: Pool = { id: "B", pair: "mWETH / mUSDC", feeTier: 0.05, tickSpacing: 10 };

export const STRATEGIES: Strategy[] = [
  {
    id: "adaptive",
    name: "Adaptive",
    tagline: "Range width follows volatility",
    policy: "Volatility",
    policyLabel: "VolatilityPolicy · 3× vol, ±600–4000 ticks",
    pool: POOL_B,
    rangeLower: 3168,
    rangeUpper: 3655,
    scorecard: { feeApr: 14.6, timeInRange: 92, volTicks: 41, window: "7d", block: BLOCK },
    tvlUsd: 351_240,
    sharePrice: 1.0631,
    curator: "0xC0a7e5D1b2F3A4c5E6d7F8091a2B3c4D5e6F7a81",
    asset: "glass-orbit",
    accent: ["#2ec2ff", "#1747d1"],
    history: [11.2, 12.1, 12.8, 13.4, 12.9, 13.8, 14.1, 13.6, 14.4, 14.9, 14.2, 14.8, 15.1, 14.6],
  },
  {
    id: "ai-pilot",
    name: "AI Pilot",
    tagline: "Signed AI ranges, checked by the hook",
    policy: "AgentSignal",
    policyLabel: "Signed AI ranges · ±400 tick fallback",
    pool: POOL_B,
    rangeLower: 3285,
    rangeUpper: 3540,
    scorecard: { feeApr: 13.1, timeInRange: 88, volTicks: 41, window: "7d", block: BLOCK },
    tvlUsd: 189_410,
    sharePrice: 1.0225,
    curator: "0xA1e0b2C3d4E5f60718293a4B5c6D7e8F9012aB34",
    asset: "glass-eye",
    accent: ["#8b5cf6", "#1f6bff"],
    history: [9.1, 10.4, 11.0, 10.2, 11.8, 12.4, 12.0, 12.9, 13.3, 12.7, 13.5, 13.0, 13.4, 13.1],
    ai: {
      confidence: 0.82,
      lastSignal: "12 min ago",
      rationale:
        "Realised volatility fell 18% over the last 6h and spot is 0.4% from the 30-min TWAP. Narrowing the band to ±3.7% concentrates fees while keeping ~2σ of expected movement inside the range.",
    },
  },
  {
    id: "wide",
    name: "Wide",
    tagline: "Set-and-forget, rarely out of range",
    policy: "StaticWidth",
    policyLabel: "StaticWidthPolicy · ±3,000 ticks",
    pool: POOL_A,
    rangeLower: 2530,
    rangeUpper: 4605,
    scorecard: { feeApr: 11.8, timeInRange: 99, volTicks: 58, window: "7d", block: BLOCK },
    tvlUsd: 412_870,
    sharePrice: 1.0412,
    curator: "0xC0a7e5D1b2F3A4c5E6d7F8091a2B3c4D5e6F7a81",
    asset: "glass-disc",
    accent: ["#6fd6ff", "#0d2a86"],
    history: [10.8, 11.1, 11.4, 11.0, 11.6, 11.9, 11.5, 11.8, 12.0, 11.7, 11.9, 12.1, 11.6, 11.8],
  },
  {
    id: "tight",
    name: "Tight",
    tagline: "High fees when price stays put",
    policy: "StaticWidth",
    policyLabel: "StaticWidthPolicy · ±600 ticks",
    pool: POOL_A,
    rangeLower: 3330,
    rangeUpper: 3490,
    scorecard: { feeApr: 9.4, timeInRange: 61, volTicks: 58, window: "7d", block: BLOCK },
    tvlUsd: 268_330,
    sharePrice: 0.9876,
    curator: "0xC0a7e5D1b2F3A4c5E6d7F8091a2B3c4D5e6F7a81",
    asset: "glass-panels",
    accent: ["#a5e8ff", "#12224d"],
    history: [14.2, 13.1, 11.8, 9.9, 8.1, 9.6, 10.2, 8.8, 7.9, 9.1, 10.4, 9.2, 8.7, 9.4],
    pendingUpgrade: {
      toLabel: "Tight v2",
      summary: "The curator proposed switching to VolatilityPolicy so the band widens in choppy markets.",
      etaSeconds: 4 * 60 + 37,
    },
  },
  {
    id: "volume-seeker",
    name: "Volume Seeker",
    tagline: "Goes where fees per dollar are highest",
    policy: "VolumeSeeker",
    policyLabel: "VolumeSeekerPolicy · 10 bands, by the hook's volume map",
    pool: POOL_A,
    rangeLower: 3310,
    rangeUpper: 3515,
    scorecard: { feeApr: 12.3, timeInRange: 84, volTicks: 58, window: "7d", block: BLOCK },
    tvlUsd: 120_480,
    sharePrice: 1.0112,
    curator: "0xC0a7e5D1b2F3A4c5E6d7F8091a2B3c4D5e6F7a81",
    asset: "glass-pyramid",
    accent: ["#5eead4", "#0f3d5c"],
    history: [9.8, 10.6, 11.9, 11.2, 12.4, 13.0, 11.7, 12.2, 12.9, 11.8, 12.6, 13.1, 12.0, 12.3],
  },
];

export const strategyById = (id: StrategyId) => STRATEGIES.find((s) => s.id === id)!;

export const INITIAL_POSITIONS: Position[] = [
  { strategyId: "wide", shares: 11_928.4, valueUsd: 12_420.06, pnl7dUsd: 284.11 },
  { strategyId: "tight", shares: 9_052.3, valueUsd: 8_940.14, pnl7dUsd: -62.4 },
  { strategyId: "ai-pilot", shares: 3_110.0, valueUsd: 3_180.0, pnl7dUsd: 77.9 },
];

export const INITIAL_AUTOFOLLOW: AutoFollowConfig = {
  enabled: false,
  minImprovementBps: 200,
  maxSlippageBps: 50,
  cooldownHours: 24 * 7,
  allowed: ["adaptive", "wide", "ai-pilot"],
};

export const INITIAL_ACTIVITY: ActivityItem[] = [
  {
    id: "a1",
    kind: "signal-accepted",
    title: "AI range accepted",
    detail: "AI Pilot → 3,285 – 3,540",
    day: "Today",
    time: "09:41",
    txHash: "0x7c1e…a93f",
    rationale: STRATEGIES[1].ai!.rationale,
  },
  {
    id: "a2",
    kind: "signal-rejected",
    title: "AI signal rejected by hook",
    detail: "Range did not contain the 30-min TWAP",
    day: "Today",
    time: "08:17",
    txHash: "0x19b0…44c2",
    rationale:
      "The hook reverted with BadRange: the proposed range did not contain the 30-min TWAP. No funds moved.",
  },
  {
    id: "a3",
    kind: "upgrade-proposed",
    title: "Upgrade proposed: Tight v2",
    detail: "Timelock running · you can opt out",
    day: "Today",
    time: "07:55",
    txHash: "0x4d2a…0be1",
  },
  {
    id: "a4",
    kind: "rebalance",
    title: "Adaptive rebalanced",
    detail: "Price left range · TWAP check passed",
    day: "Yesterday",
    time: "22:03",
    txHash: "0xe08f…7d10",
  },
  {
    id: "a5",
    kind: "deposit",
    title: "Deposited into Wide",
    detail: "1.82 mWETH + 6,210 mUSDC",
    day: "Yesterday",
    time: "14:26",
    txHash: "0x5aa1…c3e9",
    amountUsd: 12_420.06,
  },
  {
    id: "a6",
    kind: "migrate",
    title: "Migrated Tight → AI Pilot",
    detail: "Net ERC-20 transfer: 0",
    day: "Earlier",
    time: "Nov 29",
    txHash: "0x93c4…12fa",
    amountUsd: 3_180,
  },
];

/** Client-side stand-in for the hook's `recommend(lp)` view. */
export function recommend(positions: Position[], minGainBps = 150): Recommendation[] {
  const best = [...STRATEGIES].sort((a, b) => b.scorecard.feeApr - a.scorecard.feeApr)[0];
  return positions
    .filter((p) => p.valueUsd > 1 && p.strategyId !== best.id)
    .map((p) => {
      const cur = strategyById(p.strategyId);
      const gainBps = Math.round((best.scorecard.feeApr - cur.scorecard.feeApr) * 100);
      const outOfRange = 100 - cur.scorecard.timeInRange;
      const reason =
        outOfRange > 20
          ? `${cur.name} sat out of range ${outOfRange}% of the last 7 days. ${best.name} earned more and stayed in range ${best.scorecard.timeInRange}% of the time.`
          : `${best.name} earned ${(gainBps / 100).toFixed(1)}% more APR than ${cur.name} over the last 7 days, measured on-chain.`;
      return { from: p.strategyId, to: best.id, expectedGainBps: gainBps, reason };
    })
    .filter((r) => r.expectedGainBps >= minGainBps)
    .sort((a, b) => b.expectedGainBps - a.expectedGainBps);
}

// Deterministic price path (no Math.random at render, so server and client HTML match).
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const PRICE_SERIES: number[] = (() => {
  const rand = mulberry32(42);
  const out: number[] = [];
  let p = 3395;
  for (let i = 0; i < 72; i++) {
    const shock = i > 30 && i < 40 ? 14 : 0; // a sell-off that knocks "Tight" out of range
    p += (rand() - 0.5) * 38 - shock + (i > 44 ? 4.2 : 0);
    out.push(p);
  }
  // Ease the tail back so the series ends at the current demo price.
  const gap = ETH_PRICE - out[out.length - 1];
  return out.map((v, i) => Math.round((v + (i > 41 ? (gap * (i - 41)) / (out.length - 42) : 0)) * 100) / 100);
})();
