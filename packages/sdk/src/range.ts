// Pure tick and range helpers. No RPC. Ticks are plain numbers (int24), as viem returns them.

/** Uniswap's global tick bounds (TickMath.MIN_TICK / MAX_TICK). */
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

/** OmegaVault.MAX_RANGE_WIDTH: the widest range a manager may sign. */
export const MAX_SIGNED_RANGE_WIDTH = 40_000;
/** OmegaVault's default guard.maxDeviation (ticks). Read the live value with `client.guard()`. */
export const DEFAULT_MAX_DEVIATION = 100;

export type TickRange = { tickLower: number; tickUpper: number };
export type AlignMode = "floor" | "ceil" | "nearest";

function assertTick(name: string, tick: number): void {
  if (!Number.isInteger(tick)) throw new RangeError(`${name} must be an integer tick, got ${tick}`);
}

function assertSpacing(spacing: number): void {
  if (!Number.isInteger(spacing) || spacing <= 0) {
    throw new RangeError(`tick spacing must be a positive integer, got ${spacing}`);
  }
}

/** Lowest tick usable with `spacing` (TickMath.minUsableTick). */
export function minUsableTick(spacing: number): number {
  assertSpacing(spacing);
  return Math.ceil(MIN_TICK / spacing) * spacing;
}

/** Highest tick usable with `spacing` (TickMath.maxUsableTick). */
export function maxUsableTick(spacing: number): number {
  assertSpacing(spacing);
  return Math.floor(MAX_TICK / spacing) * spacing;
}

/** Round `tick` down to a multiple of `spacing`, towards negative infinity (RangeMath.floorTick). */
export function floorTick(tick: number, spacing: number): number {
  assertTick("tick", tick);
  assertSpacing(spacing);
  // `+ 0` turns -0 into 0
  return Math.floor(tick / spacing) * spacing + 0;
}

/** Round `tick` up to a multiple of `spacing`, towards positive infinity. */
export function ceilTick(tick: number, spacing: number): number {
  assertTick("tick", tick);
  assertSpacing(spacing);
  return Math.ceil(tick / spacing) * spacing + 0;
}

/** Align `tick` to `spacing`. `floor` (default) matches how Uniswap assigns a price to a tick. */
export function alignTick(tick: number, spacing: number, mode: AlignMode = "floor"): number {
  if (mode === "floor") return floorTick(tick, spacing);
  if (mode === "ceil") return ceilTick(tick, spacing);
  const lo = floorTick(tick, spacing);
  return tick - lo < spacing / 2 ? lo : lo + spacing;
}

export function isAligned(tick: number, spacing: number): boolean {
  assertSpacing(spacing);
  return Number.isInteger(tick) && tick % spacing === 0;
}

/**
 * Price of token0 in token1, in human units, at `tick`.
 * A pool's raw price is 1.0001^tick token1-wei per token0-wei; the decimals turn that into whole tokens.
 * For the price of token1 in token0, take `1 / tickToPrice(...)`.
 */
export function tickToPrice(tick: number, decimals0: number, decimals1: number): number {
  if (!Number.isFinite(tick)) throw new RangeError(`tick must be finite, got ${tick}`);
  return Math.pow(1.0001, tick) * Math.pow(10, decimals0 - decimals1);
}

/**
 * The tick whose price is at or just below `price` (token1 per token0, human units). Not aligned to any
 * spacing: pass the result through `alignTick`.
 */
export function priceToTick(price: number, decimals0: number, decimals1: number): number {
  if (!Number.isFinite(price) || price <= 0) throw new RangeError(`price must be a positive number, got ${price}`);
  const exact = Math.log(price * Math.pow(10, decimals1 - decimals0)) / Math.log(1.0001);
  const nearest = Math.round(exact);
  // floating point: a price produced by tickToPrice(t) can land a hair under t
  const tick = Math.abs(exact - nearest) < 1e-6 ? nearest : Math.floor(exact);
  if (tick < MIN_TICK || tick > MAX_TICK) throw new RangeError(`price ${price} is outside the tick range`);
  return tick + 0;
}

/** Price of token0 in token1 (human units) from a pool's sqrtPriceX96. Approximate: for display only. */
export function sqrtPriceX96ToPrice(sqrtPriceX96: bigint, decimals0: number, decimals1: number): number {
  const sqrt = Number(sqrtPriceX96) / 2 ** 96;
  return sqrt * sqrt * Math.pow(10, decimals0 - decimals1);
}

export type SignedRangeCheck = {
  tickLower: number;
  tickUpper: number;
  /** The pool's TWAP tick, from `client.market(poolId).twapTick`. */
  twapTick: number;
  spacing: number;
  /** guard.maxDeviation from the vault. Default 100. */
  maxDeviation?: number;
  /** OmegaVault.MAX_RANGE_WIDTH. Default 40 000. */
  maxWidth?: number;
};

export type SignedRangeVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Offline copy of the vault's checks on a manager-signed range (`_rebalanceLocked` in OmegaVault.sol):
 * aligned, inside the usable ticks, at most `maxWidth` wide, and holding the TWAP at least
 * max(maxDeviation, width / 4) ticks from each edge (strictly more on the upper side).
 *
 * This is a convenience for building ranges. It does not know about the price guard or the cooldown, and the
 * vault is the authority: always confirm with `client.wouldAccept` before signing.
 */
export function checkSignedRange(c: SignedRangeCheck): SignedRangeVerdict {
  const maxDeviation = c.maxDeviation ?? DEFAULT_MAX_DEVIATION;
  const maxWidth = c.maxWidth ?? MAX_SIGNED_RANGE_WIDTH;
  const { tickLower: lower, tickUpper: upper, twapTick: twap, spacing } = c;
  assertSpacing(spacing);
  if (![lower, upper, twap].every(Number.isInteger)) return { ok: false, reason: "ticks must be integers" };
  if (lower >= upper) return { ok: false, reason: "tickLower must be below tickUpper" };
  if (lower % spacing !== 0 || upper % spacing !== 0) return { ok: false, reason: `ticks must be multiples of ${spacing}` };
  if (lower < minUsableTick(spacing) || upper > maxUsableTick(spacing)) {
    return { ok: false, reason: "range is outside the usable ticks" };
  }
  const width = upper - lower;
  if (width > maxWidth) return { ok: false, reason: `range is wider than ${maxWidth} ticks` };
  const margin = Math.max(Math.trunc(width / 4), maxDeviation);
  if (twap - lower < margin) return { ok: false, reason: `TWAP must be at least ${margin} ticks above tickLower` };
  if (upper - twap <= margin) return { ok: false, reason: `TWAP must be more than ${margin} ticks below tickUpper` };
  return { ok: true };
}

export type CenteredRangeOptions = {
  /** guard.maxDeviation from the vault. Default 100. */
  maxDeviation?: number;
  /** OmegaVault.MAX_RANGE_WIDTH. Default 40 000. */
  maxWidth?: number;
};

/**
 * A range of about `halfWidthTicks` either side of the TWAP that satisfies the vault's rule for signed ranges.
 *
 * Each edge is rounded outwards to `spacing`, and the range is widened where needed so the TWAP sits at least
 * max(maxDeviation, width / 4) ticks from each edge. It is therefore never narrower than you asked for, and
 * may be a little wider. Throws a RangeError if no valid range exists (wider than `maxWidth`, or off the end
 * of the usable ticks).
 *
 * Pass the vault's live `maxDeviation` (`client.guard()`) if the owner has changed it from the default.
 */
export function centeredRange(
  twapTick: number,
  halfWidthTicks: number,
  spacing: number,
  options: CenteredRangeOptions = {},
): TickRange {
  assertTick("twapTick", twapTick);
  assertSpacing(spacing);
  if (!Number.isFinite(halfWidthTicks) || halfWidthTicks <= 0) {
    throw new RangeError(`halfWidthTicks must be positive, got ${halfWidthTicks}`);
  }
  const maxDeviation = options.maxDeviation ?? DEFAULT_MAX_DEVIATION;
  const maxWidth = options.maxWidth ?? MAX_SIGNED_RANGE_WIDTH;
  const check = (tickLower: number, tickUpper: number) =>
    checkSignedRange({ tickLower, tickUpper, twapTick, spacing, maxDeviation, maxWidth });

  const half = Math.max(Math.ceil(halfWidthTicks), maxDeviation);
  let tickLower = floorTick(twapTick - half, spacing);
  let tickUpper = ceilTick(twapTick + half, spacing);
  // Rounding outwards makes the two sides uneven by up to one spacing each, which can leave the shorter side
  // under a quarter of the width. Push the short side out; each step gains `spacing` and costs `spacing / 4`.
  for (let i = 0; i < 16; i++) {
    const width = tickUpper - tickLower;
    const margin = Math.max(Math.trunc(width / 4), maxDeviation);
    if (twapTick - tickLower < margin) tickLower -= spacing;
    else if (tickUpper - twapTick <= margin) tickUpper += spacing;
    else break;
  }
  const verdict = check(tickLower, tickUpper);
  if (!verdict.ok) {
    throw new RangeError(
      `no valid signed range for twap ${twapTick}, half width ${halfWidthTicks}, spacing ${spacing}: ${verdict.reason}`,
    );
  }
  return { tickLower, tickUpper };
}
