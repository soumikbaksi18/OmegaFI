import type { AutoFollowConfig, Strategy, StrategyId } from "./types";

// Auto-follow backtest. Replays a deterministic APR path for every strategy (shaped by its
// measured history and volatility) and applies the same rules the hook enforces:
// beat-by threshold, allowed list, max slippage, cooldown. Baseline: stay where you are.

export const TICK_HOURS = 6;
const TICKS_PER_DAY = 24 / TICK_HOURS;
const MAX_DAYS = 30;
const SIGNAL_TICKS = 4; // trailing 24h average decides "better"
export const GAS_USD = 0.04; // Unichain Sepolia-class gas per migrate

export interface SimTick {
  i: number;
  held: StrategyId;
  auto: number; // portfolio value with autopilot
  manual: number; // value staying put
  apr: Record<string, number>; // instantaneous APR per strategy
  signal: Record<string, number>; // trailing 24h average
  tir: number; // time-in-range of the held strategy this tick
  tirStart: number; // time-in-range of the starting strategy (the stay-put baseline)
  stage: number; // how far this checkpoint got through the rules: 1 checked … 6 moved
}

export interface SimMove {
  i: number;
  from: StrategyId;
  to: StrategyId;
  edge: number; // APR points the target led by
  slipBps: number;
  costUsd: number;
}


export interface SimResult {
  ticks: SimTick[];
  moves: SimMove[];
  /** slippage quotes for every move that reached the slippage check */
  quotes: { i: number; bps: number; blocked: boolean }[];
  /** labels for stages 1..6 (see SimTick.stage) */
  stages: string[];
  start: StrategyId;
  startValue: number;
  feesAuto: number;
  feesManual: number;
  slipUsd: number;
  gasUsd: number;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());

/** Shared market regime, a smooth seeded walk in [-1, 1]: +1 calm, -1 volatile. */
function regimePath(n: number) {
  const rand = mulberry32(0xca1e);
  const out: number[] = [];
  let r = 0.3;
  for (let k = 0; k < n; k++) {
    r = Math.max(-1, Math.min(1, r * 0.95 + gauss(rand) * 0.26));
    out.push(r);
  }
  return out;
}

/**
 * 30 days of 6-hourly APR + time-in-range per strategy. The base follows the measured history;
 * the regime moves leadership around: narrow static ranges win in calm markets and fall out of
 * range when it turns volatile; the AI pilot narrows in calm markets; the volatility policy widens
 * and catches the extra volume when it turns volatile. Every pool earns a little more from that volume.
 */
function paths(strategies: Strategy[]) {
  const N = MAX_DAYS * TICKS_PER_DAY;
  const regime = regimePath(N);
  const out: Record<string, { apr: number[]; tir: number[] }> = {};
  for (const s of strategies) {
    const rand = mulberry32(hash(s.id) ^ 0x5eed);
    const h = s.history.length ? s.history : [s.scorecard.feeApr];
    const tir0 = s.scorecard.timeInRange;
    // APR points gained per unit of calm (negative: does better when volatile).
    const beta = s.policy === "Volatility" ? -0.8 : s.policy === "AgentSignal" ? 3 : Math.min(8, ((100 - tir0) / 7) * 1.3);
    const tirBeta = Math.max(0, beta) * 3.5;
    const noise = 0.35 + s.scorecard.volTicks / 120;
    const apr: number[] = [];
    const tir: number[] = [];
    let drift = 0;
    for (let k = 0; k < N; k++) {
      const daysFromEnd = (N - 1 - k) / TICKS_PER_DAY;
      const pos = (h.length - 1 - (daysFromEnd % h.length) + h.length) % h.length;
      const i0 = Math.floor(pos);
      const i1 = Math.min(h.length - 1, i0 + 1);
      const base = h[i0] + (h[i1] - h[i0]) * (pos - i0);
      const g = regime[k];
      drift = drift * 0.85 + gauss(rand) * noise * 0.5;
      apr.push(Math.max(0.5, (base + drift) * (1 - 0.12 * g) + beta * g));
      tir.push(Math.max(5, Math.min(100, tir0 + tirBeta * g + gauss(rand) * (100 - tir0) * 0.12)));
    }
    out[s.id] = { apr, tir };
  }
  return out;
}

const pathCache = new WeakMap<Strategy[], ReturnType<typeof paths>>();

export function simulate(
  strategies: Strategy[],
  cfg: AutoFollowConfig,
  opts: { days: number; startValue: number; start: StrategyId },
): SimResult {
  let P = pathCache.get(strategies);
  if (!P) {
    P = paths(strategies);
    pathCache.set(strategies, P);
  }
  const N = opts.days * TICKS_PER_DAY;
  const offset = MAX_DAYS * TICKS_PER_DAY - N; // simulate the most recent `days`
  const byId = Object.fromEntries(strategies.map((s) => [s.id, s]));
  const rand = mulberry32(0xa11ce + opts.days);
  const ids = strategies.map((s) => s.id);
  const threshold = cfg.minImprovementBps / 100;
  const dt = TICK_HOURS / 8760;

  let held = opts.start;
  let auto = opts.startValue;
  let manual = opts.startValue;
  let lastMove = -Infinity;
  let feesAuto = 0;
  let feesManual = 0;
  let slipUsd = 0;
  let gasUsd = 0;
  const ticks: SimTick[] = [];
  const moves: SimMove[] = [];
  const quotes: SimResult["quotes"] = [];

  for (let k = 0; k < N; k++) {
    const g = offset + k;
    const apr: Record<string, number> = {};
    const signal: Record<string, number> = {};
    for (const id of ids) {
      apr[id] = P[id].apr[g];
      let acc = 0;
      for (let j = 0; j < SIGNAL_TICKS; j++) acc += P[id].apr[Math.max(0, g - j)];
      signal[id] = acc / SIGNAL_TICKS;
    }

    // Decide before earning this tick (the keeper acts at the checkpoint).
    let stage = 1;
    const others = ids.filter((id) => id !== held).sort((a, b) => signal[b] - signal[a]);
    const leader = others[0];
    if (leader && signal[leader] > signal[held]) {
      stage = 2;
      const beating = others.filter((id) => signal[id] - signal[held] >= threshold);
      if (beating.length) {
        stage = 3;
        const target = beating.find((id) => cfg.allowed.includes(id));
        if (target) {
          stage = 4;
          const depth = byId[target].tvlUsd + byId[held].tvlUsd;
          // Same-pair migrate nets out inside the PoolManager: only the ratio rebalance into the new range swaps.
          const bps = Math.max(1, Math.round((1.5 + (70 * auto) / Math.max(depth, 1)) * Math.exp(gauss(rand) * 0.7)));
          const blocked = bps > cfg.maxSlippageBps;
          quotes.push({ i: k, bps, blocked });
          if (!blocked) {
            stage = 5;
            if ((k - lastMove) * TICK_HOURS >= cfg.cooldownHours) {
              stage = 6;
              const cost = (auto * bps) / 1e4 + GAS_USD;
              slipUsd += (auto * bps) / 1e4;
              gasUsd += GAS_USD;
              auto -= cost;
              moves.push({ i: k, from: held, to: target, edge: signal[target] - signal[held], slipBps: bps, costUsd: cost });
              held = target;
              lastMove = k;
            }
          }
        }
      }
    }

    // Fee APR is measured over all time, in or out of range, so it already prices in time-in-range.
    const earnA = auto * (apr[held] / 100) * dt;
    const earnM = manual * (apr[opts.start] / 100) * dt;
    auto += earnA;
    manual += earnM;
    feesAuto += earnA;
    feesManual += earnM;
    ticks.push({ i: k, held, auto, manual, apr, signal, tir: P[held].tir[g], tirStart: P[opts.start].tir[g], stage });
  }

  const stages = [
    "Checkpoints run",
    "A better strategy seen",
    `Beats yours by ≥ ${threshold.toFixed(2)}%`,
    "On your allowed list",
    `Slippage ≤ ${(cfg.maxSlippageBps / 100).toFixed(2)}%`,
    `Cooldown (${cooldownLabel(cfg.cooldownHours)}) clear · moved`,
  ];

  return { ticks, moves, quotes, stages, start: opts.start, startValue: opts.startValue, feesAuto, feesManual, slipUsd, gasUsd };
}

export const cooldownLabel = (h: number) => (h < 24 ? `${h}h` : `${Math.round(h / 24)}d`);
export const tickLabel = (i: number, total: number, short = false) => {
  const hoursAgo = (total - 1 - i) * TICK_HOURS;
  if (hoursAgo === 0) return "now";
  const d = Math.floor(hoursAgo / 24);
  const h = hoursAgo % 24;
  const t = d ? `${d}d${h ? ` ${h}h` : ""}` : `${h}h`;
  return short ? t : `${t} ago`;
};
