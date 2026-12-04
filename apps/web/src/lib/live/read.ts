// Reads the whole app state from chain in one pass. Pure: takes a viem PublicClient, returns plain data in the
// app's own shapes (lib/types), so screens render live and demo data the same way.

import { encodeAbiParameters, keccak256, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import {
  curatorAutopilotAbi,
  curatorHookAbi,
  mockErc20Abi,
  omegaVaultAbi,
  rangePolicyAbi,
  STRATEGY_SLUGS,
  type Deployment,
} from "@omegafi/shared";
import { STRATEGIES as META } from "../mock";
import type { ActivityItem, Position, Recommendation, Strategy, StrategyId } from "../types";
import {
  amountsToUsd,
  humanWindow,
  rangeToUsd,
  SHARE_UNIT,
  sqrtPriceToEthUsd,
  tickToEthUsd,
  value1ToUsd,
} from "./math";

const poolManagerAbi = parseAbi(["function extsload(bytes32 slot) view returns (bytes32)"]);
const POOLS_SLOT = 6n; // PoolManager storage slot of `mapping(PoolId => Pool.State) _pools`
const YEAR = 365 * 24 * 3600;

export const SLUGS = Object.keys(STRATEGY_SLUGS) as StrategyId[];

export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };

export interface PoolState {
  sqrtPriceX96: bigint;
  tick: number;
  twap: number;
  ethUsd: number;
  /** |spot - TWAP| in ticks, and whether it is inside the hook's guard */
  deviation: number;
  guardOk: boolean;
}

export interface RawStrategy {
  slug: StrategyId;
  id: bigint;
  pool: "A" | "B";
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  supply: bigint;
  amount0: bigint;
  amount1: bigint;
  tvl1: bigint;
  tvlUsd: number;
  feeAprBps: bigint;
  userShares: bigint;
  signalNonce: bigint;
}

export interface WalletState {
  eth: bigint;
  weth: bigint;
  usdc: bigint;
  wethAllowance: bigint;
  usdcAllowance: bigint;
}

export interface LiveSnapshot {
  block: number;
  timestamp: number;
  ethUsd: number;
  wethIs0: boolean;
  guard: { twapWindow: number; maxDeviation: number };
  pools: Record<"A" | "B", PoolState>;
  strategies: Strategy[];
  raw: Record<StrategyId, RawStrategy>;
  positions: Position[];
  /** Unfiltered: the store applies the user's minimum-improvement rule. */
  recommendations: Recommendation[];
  /** The user's rules as stored in CuratorAutopilot. `cooldown` is 0 until they have saved rules once. */
  autoFollow: {
    enabled: boolean;
    minGainBps: number;
    maxSlippageBps: number;
    /** seconds */
    cooldown: number;
    allowed: StrategyId[];
    lastFollow: number;
  } | null;
  wallet: WalletState | null;
}

/** Auto-follow's allowed-destinations bitmask: bit n set = strategy id n. */
export function allowedMask(dep: Deployment, slugs: readonly StrategyId[]): number {
  return slugs.reduce((mask, slug) => mask | (1 << dep.strategies[STRATEGY_SLUGS[slug]]), 0) >>> 0;
}

export function allowedSlugs(dep: Deployment, mask: number): StrategyId[] {
  return SLUGS.filter((slug) => ((mask >>> dep.strategies[STRATEGY_SLUGS[slug]]) & 1) === 1);
}

export function slugOf(dep: Deployment, id: bigint): StrategyId | undefined {
  return SLUGS.find((slug) => BigInt(dep.strategies[STRATEGY_SLUGS[slug]]) === id);
}

function poolSlot(poolId: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [poolId, POOLS_SLOT]));
}

function decodeSlot0(word: Hex): { sqrtPriceX96: bigint; tick: number } {
  const v = BigInt(word);
  const sqrtPriceX96 = v & ((1n << 160n) - 1n);
  let tick = Number((v >> 160n) & 0xffffffn);
  if (tick >= 0x800000) tick -= 0x1000000; // int24
  return { sqrtPriceX96, tick };
}

export async function fetchLive(client: PublicClient, dep: Deployment, user?: Address): Promise<LiveSnapshot> {
  const vault = { address: dep.vault, abi: omegaVaultAbi } as const;
  const autopilot = { address: dep.autopilot, abi: curatorAutopilotAbi } as const;
  const wethIs0 = dep.currency0.toLowerCase() === dep.mWETH.toLowerCase();
  const ids = SLUGS.map((slug) => BigInt(dep.strategies[STRATEGY_SLUGS[slug]]));

  const [block, guard, checkpointInterval, poolA, poolB] = await Promise.all([
    client.getBlock(),
    client.readContract({ ...vault, functionName: "guard" }),
    client.readContract({ ...autopilot, functionName: "checkpointInterval" }),
    readPool(client, dep, dep.poolA.poolId, wethIs0),
    readPool(client, dep, dep.poolB.poolId, wethIs0),
  ]);
  const [twapWindow, maxDeviation] = guard;
  for (const p of [poolA, poolB]) p.guardOk = p.deviation <= maxDeviation;
  const pools = { A: poolA, B: poolB };
  const ethUsd = poolB.ethUsd;

  const perStrategy = await Promise.all(
    ids.map(async (id) => {
      const [s, card, supply, pending, nonce, userShares, checkpoints] = await Promise.all([
        client.readContract({ ...vault, functionName: "getStrategy", args: [id] }),
        client.readContract({ ...autopilot, functionName: "scorecard", args: [id] }),
        client.readContract({ ...vault, functionName: "totalSupply", args: [id] }),
        client.readContract({ ...autopilot, functionName: "pendingUpgrade", args: [id] }),
        client.readContract({ ...autopilot, functionName: "signalNonce", args: [id] }),
        user ? client.readContract({ ...vault, functionName: "balanceOf", args: [user, id] }) : Promise.resolve(0n),
        Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            client.readContract({ ...autopilot, functionName: "getCheckpoint", args: [id, BigInt(i)] }),
          ),
        ),
      ]);
      const [policy, eta] = pending;
      const pendingName =
        eta > 0n ? await client.readContract({ address: policy, abi: rangePolicyAbi, functionName: "name" }) : "";
      return { id, s, card, supply, pending: { policy, eta: Number(eta), name: pendingName }, nonce, userShares, checkpoints };
    }),
  );

  const raw = {} as Record<StrategyId, RawStrategy>;
  const strategies: Strategy[] = [];
  const positions: Position[] = [];

  perStrategy.forEach((r, i) => {
    const slug = SLUGS[i];
    const meta = META.find((m) => m.id === slug)!;
    const poolLetter: "A" | "B" = r.s.key.fee === dep.poolA.fee && r.s.key.tickSpacing === dep.poolA.tickSpacing ? "A" : "B";
    const pool = pools[poolLetter];
    const tvlUsd = value1ToUsd(r.card.tvl1, pool.ethUsd, wethIs0);
    const supplyUnits = Number(r.supply) / SHARE_UNIT;
    const [rangeLower, rangeUpper] = rangeToUsd(r.s.tickLower, r.s.tickUpper, wethIs0);
    const feeApr = Number(r.card.feeAprBps) / 100;

    raw[slug] = {
      slug,
      id: r.id,
      pool: poolLetter,
      key: r.s.key as PoolKey,
      tickLower: r.s.tickLower,
      tickUpper: r.s.tickUpper,
      liquidity: r.s.liquidity,
      supply: r.supply,
      amount0: r.card.amount0,
      amount1: r.card.amount1,
      tvl1: r.card.tvl1,
      tvlUsd,
      feeAprBps: r.card.feeAprBps,
      userShares: r.userShares,
      signalNonce: r.nonce,
    };

    strategies.push({
      ...meta,
      pool: { ...meta.pool, id: poolLetter, feeTier: r.s.key.fee / 10_000, tickSpacing: r.s.key.tickSpacing },
      policyLabel: policyLabel(slug, r.s.params, dep, r.s.policy),
      rangeLower,
      rangeUpper,
      scorecard: {
        feeApr,
        alpha: Number(r.card.alphaBps) / 100,
        timeInRange: Number(r.card.timeInRangeBps) / 100,
        volTicks: r.card.volTicks,
        // the contract reports no APR until one checkpoint interval of history exists
        window: r.card.window > 0 && r.card.window >= checkpointInterval ? humanWindow(r.card.window) : "new",
        block: Number(block.number),
      },
      tvlUsd,
      sharePrice: supplyUnits > 0 ? tvlUsd / supplyUnits : 0,
      curator: r.s.curator,
      history: aprHistory(r.checkpoints, r.card.tvl1, r.supply, pool.sqrtPriceX96, feeApr),
      pendingUpgrade:
        r.pending.eta > 0
          ? {
              toLabel: `${meta.name} → ${r.pending.name}`,
              summary: `The curator proposed switching ${meta.name} to the ${r.pending.name} policy. Leave before the timelock ends if you disagree.`,
              etaSeconds: 0, // relative; the store fills this from etaTs
              etaTs: r.pending.eta,
            }
          : undefined,
      // Only the signal count is on-chain. The agent's reasoning and confidence live with the backend, which
      // is not connected yet, so nothing is shown for them here.
      ai: meta.ai
        ? {
            lastSignal: r.nonce > 0n ? `${r.nonce} signal${r.nonce === 1n ? "" : "s"} applied` : "waiting for agent",
            rationale:
              r.nonce > 0n
                ? `${r.nonce} signed range${r.nonce === 1n ? " has" : "s have"} been applied on-chain. The agent's reasoning is recorded off-chain by the backend, which is not connected to this app yet.`
                : "No AI signal yet. The agent signs ranges off-chain; the hook only applies one if it is aligned, within the width cap and contains the 30-min TWAP.",
          }
        : undefined,
    });

    if (r.userShares > 0n && r.supply > 0n) {
      positions.push({
        strategyId: slug,
        shares: Number(r.userShares) / SHARE_UNIT,
        valueUsd: (Number(r.userShares) / Number(r.supply)) * tvlUsd,
        pnl7dUsd: 0, // needs deposit history: the backend indexer provides it
      });
    }
  });

  const [recommendations, autoFollow, wallet] = await Promise.all([
    Promise.all(
      positions.map(async (p) => {
        const id = raw[p.strategyId].id;
        // recommend() ranks by alpha: what a share made against simply holding its tokens, net of everything
        const [bestId, fromAlpha, bestAlpha] = await client.readContract({ ...autopilot, functionName: "recommend", args: [id] });
        const to = slugOf(dep, bestId);
        if (!to || bestId === id) return null;
        const cur = strategies.find((x) => x.id === p.strategyId)!;
        const best = strategies.find((x) => x.id === to)!;
        const rec: Recommendation = {
          from: p.strategyId,
          to,
          expectedGainBps: Number(bestAlpha - fromAlpha),
          reason: `${best.name} beat holding by ${(Number(bestAlpha) / 100).toFixed(2)}% vs ${(Number(fromAlpha) / 100).toFixed(2)}% for ${cur.name}, measured on-chain over the last ${best.scorecard.window}.`,
        };
        return rec;
      }),
    ).then((xs) => xs.filter((x): x is Recommendation => x !== null).sort((a, b) => b.expectedGainBps - a.expectedGainBps)),
    user
      ? client
          .readContract({ ...autopilot, functionName: "autoFollow", args: [user] })
          .then(([enabled, minEdgeBps, maxLossBps, lastFollow]) => ({
            enabled,
            minGainBps: minEdgeBps,
            maxSlippageBps: maxLossBps,
            cooldown: 0,
            allowed: SLUGS,
            lastFollow: Number(lastFollow),
          }))
      : Promise.resolve(null),
    user ? readWallet(client, dep, user) : Promise.resolve(null),
  ]);

  return {
    block: Number(block.number),
    timestamp: Number(block.timestamp),
    ethUsd,
    wethIs0,
    guard: { twapWindow, maxDeviation },
    pools,
    strategies,
    raw,
    positions,
    recommendations,
    autoFollow,
    wallet,
  };
}

async function readPool(client: PublicClient, dep: Deployment, poolId: Hex, wethIs0: boolean): Promise<PoolState> {
  const [word, oracle] = await Promise.all([
    client.readContract({ address: dep.poolManager, abi: poolManagerAbi, functionName: "extsload", args: [poolSlot(poolId)] }),
    client.readContract({ address: dep.hook, abi: curatorHookAbi, functionName: "observe", args: [poolId, 1800] }),
  ]);
  const { sqrtPriceX96, tick } = decodeSlot0(word);
  const twap = oracle[2];
  return {
    sqrtPriceX96,
    tick,
    twap,
    ethUsd: sqrtPriceToEthUsd(sqrtPriceX96, wethIs0),
    deviation: Math.abs(tick - twap),
    guardOk: true,
  };
}

async function readWallet(client: PublicClient, dep: Deployment, user: Address): Promise<WalletState> {
  const t = (address: Address) => ({ address, abi: mockErc20Abi }) as const;
  const [eth, weth, usdc, wethAllowance, usdcAllowance] = await Promise.all([
    client.getBalance({ address: user }),
    client.readContract({ ...t(dep.mWETH), functionName: "balanceOf", args: [user] }),
    client.readContract({ ...t(dep.mUSDC), functionName: "balanceOf", args: [user] }),
    client.readContract({ ...t(dep.mWETH), functionName: "allowance", args: [user, dep.vault] }),
    client.readContract({ ...t(dep.mUSDC), functionName: "allowance", args: [user, dep.vault] }),
  ]);
  return { eth, weth, usdc, wethAllowance, usdcAllowance };
}

/** Human label for a strategy's policy and its params, read from chain. */
function policyLabel(slug: StrategyId, params: Hex, dep: Deployment, policy: Address): string {
  const p = policy.toLowerCase();
  const word = (i: number) => BigInt(`0x${params.slice(2 + i * 64, 2 + (i + 1) * 64)}`);
  const int24 = (v: bigint) => Number(BigInt.asIntN(24, v));
  if (p === dep.staticWidthPolicy.toLowerCase() && params.length >= 66) {
    const hw = int24(word(0));
    return slug === "ai-pilot"
      ? `Signed AI ranges · ±${hw.toLocaleString("en-US")} tick fallback`
      : `StaticWidthPolicy · ±${hw.toLocaleString("en-US")} ticks`;
  }
  if (p === dep.volatilityPolicy.toLowerCase() && params.length >= 2 + 64 * 3) {
    return `VolatilityPolicy · ${word(0)}× vol, ±${int24(word(1))}–${int24(word(2))} ticks`;
  }
  if (p === dep.volumeSeekerPolicy?.toLowerCase() && params.length >= 2 + 64 * 2) {
    return `VolumeSeekerPolicy · ${word(1)} bands, by the hook's volume map`;
  }
  if (p === dep.fullRangePolicy.toLowerCase()) return "FullRangePolicy";
  return "Custom policy";
}

type Checkpoint = { ts: number; acc0: bigint; acc1: bigint };

/** Fee APR (%) between consecutive on-chain checkpoints, oldest first, ending with the live scorecard value. */
function aprHistory(cps: readonly Checkpoint[], tvl1: bigint, supply: bigint, sqrtPriceX96: bigint, current: number): number[] {
  const pts = cps.filter((c) => c.ts > 0).sort((a, b) => a.ts - b.ts);
  const sharePrice1 = supply > 0n ? Number(tvl1) / Number(supply) : 0;
  const r = Number(sqrtPriceX96) / 2 ** 96;
  const price = r * r; // currency1 per currency0, base units
  const out: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i].ts - pts[i - 1].ts;
    if (dt <= 0 || sharePrice1 <= 0) continue;
    const fee1 = (Number(pts[i].acc0 - pts[i - 1].acc0) * price + Number(pts[i].acc1 - pts[i - 1].acc1)) / 1e18;
    out.push(Math.round(((fee1 / sharePrice1) * (YEAR / dt) * 100) * 10) / 10);
  }
  out.push(current);
  return out.length === 1 ? [current, current] : out;
}

// ------------------------------------------------------------------ activity

const activityEvents = parseAbi([
  "event Deposit(uint256 indexed id, address indexed user, uint256 shares, uint256 amount0, uint256 amount1)",
  "event Withdraw(uint256 indexed id, address indexed user, uint256 shares, uint256 amount0, uint256 amount1)",
  "event Migrate(address indexed user, uint256 indexed fromId, uint256 indexed toId, uint256 sharesIn, uint256 sharesOut)",
  "event Rebalance(uint256 indexed id, int24 tickLower, int24 tickUpper, uint128 liquidity, bool signal)",
  "event UpgradeProposed(uint256 indexed id, address policy, uint64 eta, bytes params)",
  "event Forfeited(uint256 indexed id, address indexed user, uint256 amount0, uint256 amount1)",
  "event Followed(address indexed user, uint256 indexed fromId, uint256 indexed toId, int256 edgeBps, uint256 llrE4)",
  "event AutoFollowSet(address indexed user, bool enabled, uint16 minEdgeBps, uint16 maxLossBps)",
]);

/** Most blocks one eth_getLogs call may span on the public Unichain Sepolia RPC. */
const LOG_WINDOW = 1_000n;

/**
 * Recent on-chain activity: the user's own deposits/withdrawals/migrations plus every rebalance and upgrade.
 * Scans at most `lookback` blocks, in LOG_WINDOW-sized calls (public RPCs cap log ranges); the backend indexer
 * replaces this.
 */
export async function fetchActivity(
  client: PublicClient,
  dep: Deployment,
  snap: LiveSnapshot,
  user?: Address,
  lookback = 9_000n,
): Promise<ActivityItem[]> {
  const latest = BigInt(snap.block);
  const start = BigInt(dep.startBlock);
  const fromBlock = latest > lookback && latest - lookback > start ? latest - lookback : start;
  // The public Unichain RPC rejects eth_getLogs spanning more than 1,000 blocks, so scan in windows, in parallel.
  // A failed window costs only its own events; the feed fails only if every window does.
  const windows: [bigint, bigint][] = [];
  for (let to = latest; to >= fromBlock; to -= LOG_WINDOW) {
    const from = to - LOG_WINDOW + 1n > fromBlock ? to - LOG_WINDOW + 1n : fromBlock;
    windows.push([from, to]);
  }
  const settled = await Promise.allSettled(
    windows.map(([from, to]) =>
      client.getLogs({ address: [dep.vault, dep.autopilot], events: activityEvents, fromBlock: from, toBlock: to }),
    ),
  );
  if (settled.length && settled.every((r) => r.status === "rejected")) throw (settled[0] as PromiseRejectedResult).reason;
  const logs = settled
    .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
    .sort((x, y) => Number((x.blockNumber ?? 0n) - (y.blockNumber ?? 0n)) || (x.logIndex ?? 0) - (y.logIndex ?? 0));

  const blockMs = client.chain?.blockTime ?? 1000;
  const name = (id: bigint) => snap.strategies.find((s) => s.id === slugOf(dep, id))?.name ?? `#${id}`;
  const me = user?.toLowerCase();
  const items: ActivityItem[] = [];

  for (const log of logs) {
    const when = (snap.timestamp - (Number(latest - (log.blockNumber ?? latest)) * blockMs) / 1000) * 1000;
    const base = { id: `${log.transactionHash}-${log.logIndex}`, txHash: log.transactionHash ?? "", ...stamp(when, snap.timestamp * 1000) };
    const a = log.args as Record<string, unknown>;
    const mine = typeof a.user === "string" && a.user.toLowerCase() === me;
    switch (log.eventName) {
      case "Deposit":
        if (mine) items.push({ ...base, kind: "deposit", title: `Deposited into ${name(a.id as bigint)}`, detail: `${(Number(a.shares) / SHARE_UNIT).toLocaleString("en-US", { maximumFractionDigits: 2 })} shares minted` });
        break;
      case "Withdraw":
        if (mine) items.push({ ...base, kind: "withdraw", title: `Withdrew from ${name(a.id as bigint)}`, detail: `${(Number(a.shares) / SHARE_UNIT).toLocaleString("en-US", { maximumFractionDigits: 2 })} shares burned` });
        break;
      case "Migrate":
        if (mine) items.push({ ...base, kind: "migrate", title: `Migrated ${name(a.fromId as bigint)} → ${name(a.toId as bigint)}`, detail: "One unlock() · net ERC-20 transfer: 0" });
        break;
      case "Followed":
        if (mine) items.push({ ...base, kind: "auto-follow", title: `Autopilot moved you to ${name(a.toId as bigint)}`, detail: `edge ${(Number(a.edgeBps) / 100).toFixed(1)}% · LLR ${Number(a.llrE4) / 10_000}` });
        break;
      case "AutoFollowSet":
        if (mine) items.push({ ...base, kind: "auto-follow", title: a.enabled ? "Autopilot on" : "Autopilot off", detail: a.enabled ? `Moves when another strategy beats yours by ${(Number(a.minEdgeBps) / 100).toFixed(1)}%, at most ${(Number(a.maxLossBps) / 100).toFixed(2)}% cost` : "No automatic moves" });
        break;
      case "Rebalance": {
        const signal = Boolean(a.signal);
        const [lo, hi] = rangeToUsd(Number(a.tickLower), Number(a.tickUpper), snap.wethIs0);
        items.push({
          ...base,
          kind: signal ? "signal-accepted" : "rebalance",
          title: signal ? `AI range accepted · ${name(a.id as bigint)}` : `${name(a.id as bigint)} rebalanced`,
          detail: `${Math.round(lo).toLocaleString("en-US")} – ${Math.round(hi).toLocaleString("en-US")} · TWAP check passed`,
        });
        break;
      }
      case "UpgradeProposed":
        items.push({ ...base, kind: "upgrade-proposed", title: `Upgrade proposed: ${name(a.id as bigint)}`, detail: "Timelock running · you can leave for free" });
        break;
    }
  }
  return items.reverse();
}

function stamp(ms: number, nowMs: number): Pick<ActivityItem, "day" | "time"> {
  const d = new Date(ms);
  const now = new Date(nowMs);
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const yesterday = new Date(nowMs - 86_400_000);
  const day = sameDay(d, now) ? "Today" : sameDay(d, yesterday) ? "Yesterday" : "Earlier";
  const time =
    day === "Earlier"
      ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
      : d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return { day, time };
}

/** For screens that show token amounts next to a USD figure. */
export function holdingsUsd(r: RawStrategy, ethUsd: number, wethIs0: boolean): number {
  return amountsToUsd(r.amount0, r.amount1, ethUsd, wethIs0);
}

export { tickToEthUsd };
