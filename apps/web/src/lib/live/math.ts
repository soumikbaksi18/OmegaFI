// Price and unit conversions for the mWETH/mUSDC pools. Pure functions: no React, no clients.

/** Shares are liquidity-sized integers (~1e16 per $100k). The UI shows them in units of 1e12. */
export const SHARE_UNIT = 1e12;

const Q96 = 2 ** 96;
const DECIMAL_GAP = 1e12; // 10^(18 - 6): mWETH has 18 decimals, mUSDC has 6

/** Raw pool price (token1 per token0, in base units) -> USD per ETH. */
function rawToEthUsd(raw: number, wethIs0: boolean): number {
  return wethIs0 ? raw * DECIMAL_GAP : DECIMAL_GAP / raw;
}

export function sqrtPriceToEthUsd(sqrtPriceX96: bigint, wethIs0: boolean): number {
  const r = Number(sqrtPriceX96) / Q96;
  return rawToEthUsd(r * r, wethIs0);
}

export function tickToEthUsd(tick: number, wethIs0: boolean): number {
  return rawToEthUsd(1.0001 ** tick, wethIs0);
}

/** A tick range as a USD price band (lower < upper whichever token is token0). */
export function rangeToUsd(tickLower: number, tickUpper: number, wethIs0: boolean): [number, number] {
  const a = tickToEthUsd(tickLower, wethIs0);
  const b = tickToEthUsd(tickUpper, wethIs0);
  return a < b ? [a, b] : [b, a];
}

/** Value of (amount0, amount1) base units in USD. */
export function amountsToUsd(amount0: bigint, amount1: bigint, ethUsd: number, wethIs0: boolean): number {
  const [weth, usdc] = wethIs0 ? [amount0, amount1] : [amount1, amount0];
  return (Number(weth) / 1e18) * ethUsd + Number(usdc) / 1e6;
}

/** Scorecard.tvl1 (value in currency1 base units) -> USD. */
export function value1ToUsd(value1: bigint, ethUsd: number, wethIs0: boolean): number {
  return wethIs0 ? Number(value1) / 1e6 : (Number(value1) / 1e18) * ethUsd;
}

/** "45m", "6h", "3d": for scorecard windows. */
export function humanWindow(seconds: number): string {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m`;
  if (seconds < 2 * 86400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
}

/** usd as a fraction of total, scaled to 1e9, for bigint pro-rata math. */
export function fractionE9(part: number, total: number): bigint {
  if (!(total > 0) || !(part > 0)) return 0n;
  return BigInt(Math.floor(Math.min(part / total, 1e6) * 1e9));
}
