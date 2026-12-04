import { describe, expect, it } from "vitest";

import {
  alignTick,
  ceilTick,
  centeredRange,
  checkSignedRange,
  floorTick,
  isAligned,
  maxUsableTick,
  minUsableTick,
  priceToTick,
  sqrtPriceX96ToPrice,
  tickToPrice,
} from "../src";

describe("tick alignment", () => {
  it("floors towards negative infinity, like RangeMath.floorTick", () => {
    expect(floorTick(125, 60)).toBe(120);
    expect(floorTick(120, 60)).toBe(120);
    expect(floorTick(-1, 60)).toBe(-60);
    expect(floorTick(-60, 60)).toBe(-60);
    expect(floorTick(-61, 60)).toBe(-120);
    expect(Object.is(floorTick(0, 60), 0)).toBe(true);
    expect(Object.is(floorTick(-0, 60), 0)).toBe(true);
  });

  it("ceils towards positive infinity", () => {
    expect(ceilTick(121, 60)).toBe(180);
    expect(ceilTick(-1, 60)).toBe(0);
    expect(Object.is(ceilTick(-1, 60), 0)).toBe(true);
    expect(ceilTick(-61, 60)).toBe(-60);
    expect(ceilTick(-120, 60)).toBe(-120);
  });

  it("aligns to nearest, ties upward", () => {
    expect(alignTick(29, 60, "nearest")).toBe(0);
    expect(alignTick(30, 60, "nearest")).toBe(60);
    expect(alignTick(-29, 60, "nearest")).toBe(0);
    expect(alignTick(-31, 60, "nearest")).toBe(-60);
    expect(alignTick(-95, 10)).toBe(-100);
    expect(alignTick(-95, 10, "ceil")).toBe(-90);
  });

  it("knows the usable ticks (TickMath.minUsableTick / maxUsableTick)", () => {
    expect(minUsableTick(60)).toBe(-887220);
    expect(maxUsableTick(60)).toBe(887220);
    expect(minUsableTick(10)).toBe(-887270);
    expect(maxUsableTick(1)).toBe(887272);
    expect(minUsableTick(200)).toBe(-887200);
  });

  it("isAligned handles negatives and rejects fractions", () => {
    expect(isAligned(-120, 60)).toBe(true);
    expect(isAligned(-121, 60)).toBe(false);
    expect(isAligned(0, 60)).toBe(true);
    expect(isAligned(60.5, 60)).toBe(false);
  });

  it("rejects bad input", () => {
    expect(() => floorTick(1.5, 60)).toThrow(RangeError);
    expect(() => floorTick(10, 0)).toThrow(RangeError);
    expect(() => floorTick(10, -60)).toThrow(RangeError);
  });
});

describe("tick <-> price", () => {
  it("tick 0 is price 1 for equal decimals", () => {
    expect(tickToPrice(0, 18, 18)).toBe(1);
    expect(priceToTick(1, 18, 18)).toBe(0);
  });

  it("applies decimals: WETH(18)/USDC(6)", () => {
    // 1.0001^-195000 * 1e12 is about 3 400 USDC per WETH
    const price = tickToPrice(-195000, 18, 6);
    expect(price).toBeGreaterThan(3300);
    expect(price).toBeLessThan(3500);
    expect(priceToTick(price, 18, 6)).toBe(-195000);
    // and the other token order: USDC(6)/WETH(18)
    expect(tickToPrice(195000, 6, 18)).toBeCloseTo(1 / price, 12);
  });

  it("round-trips ticks across the whole range, negative and positive", () => {
    for (const t of [-887272, -500000, -195001, -60, -1, 0, 1, 59, 60, 200000, 887272]) {
      expect(priceToTick(tickToPrice(t, 18, 6), 18, 6)).toBe(t);
      expect(priceToTick(tickToPrice(t, 6, 18), 6, 18)).toBe(t);
    }
  });

  it("floors a price between two ticks, also below zero", () => {
    const between = (tickToPrice(-101, 18, 18) + tickToPrice(-100, 18, 18)) / 2;
    expect(priceToTick(between, 18, 18)).toBe(-101);
    const above = (tickToPrice(100, 18, 18) + tickToPrice(101, 18, 18)) / 2;
    expect(priceToTick(above, 18, 18)).toBe(100);
  });

  it("rejects non-positive prices", () => {
    expect(() => priceToTick(0, 18, 18)).toThrow(RangeError);
    expect(() => priceToTick(-1, 18, 18)).toThrow(RangeError);
    expect(() => priceToTick(Number.NaN, 18, 18)).toThrow(RangeError);
  });

  it("sqrtPriceX96ToPrice agrees with tickToPrice", () => {
    expect(sqrtPriceX96ToPrice(2n ** 96n, 18, 18)).toBe(1);
    expect(sqrtPriceX96ToPrice(2n ** 97n, 18, 6)).toBeCloseTo(4e12, 0);
  });
});

/** The vault's rule, transcribed from `_rebalanceLocked` with Solidity's truncating division. */
function vaultAccepts(lower: number, upper: number, twap: number, spacing: number, maxDeviation: number): boolean {
  if (lower >= upper || lower % spacing !== 0 || upper % spacing !== 0) return false;
  if (lower < minUsableTick(spacing) || upper > maxUsableTick(spacing)) return false;
  let margin = Math.trunc((upper - lower) / 4);
  if (margin < maxDeviation) margin = maxDeviation;
  if (upper - lower > 40_000 || twap - lower < margin || upper - twap <= margin) return false;
  return true;
}

describe("checkSignedRange", () => {
  const c = { twapTick: 0, spacing: 60 };

  it("accepts the ranges the contract tests use", () => {
    // OmegaFI.t.sol: rebalanceWithSignal(tight, -300, 360) and (tight, -900, 360) around twap 0
    expect(checkSignedRange({ ...c, tickLower: -300, tickUpper: 360 })).toEqual({ ok: true });
    expect(checkSignedRange({ ...c, tickLower: -900, tickUpper: 360 }).ok).toBe(true);
  });

  it("refuses lopsided ranges (Audit.t.sol)", () => {
    expect(checkSignedRange({ ...c, tickLower: -120, tickUpper: 39_840 }).ok).toBe(false);
    expect(checkSignedRange({ ...c, tickLower: -39_840, tickUpper: 120 }).ok).toBe(false);
  });

  it("is strict on the upper edge and inclusive on the lower", () => {
    // width 400, margin 100
    expect(checkSignedRange({ twapTick: 0, spacing: 100, tickLower: -100, tickUpper: 300 }).ok).toBe(true);
    expect(checkSignedRange({ twapTick: 0, spacing: 100, tickLower: -300, tickUpper: 100 }).ok).toBe(false);
    expect(checkSignedRange({ twapTick: -1, spacing: 100, tickLower: -300, tickUpper: 100 }).ok).toBe(true);
  });

  it("refuses misaligned, inverted, too wide and out-of-bounds ranges", () => {
    expect(checkSignedRange({ ...c, tickLower: -301, tickUpper: 360 }).ok).toBe(false);
    expect(checkSignedRange({ ...c, tickLower: 360, tickUpper: -300 }).ok).toBe(false);
    expect(checkSignedRange({ ...c, tickLower: -20_040, tickUpper: 20_040 }).ok).toBe(false);
    expect(checkSignedRange({ twapTick: -887_000, spacing: 60, tickLower: -887_280, tickUpper: -886_000 }).ok).toBe(false);
  });

  it("agrees with the transcribed vault rule on random ranges", () => {
    let seed = 12345;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    let accepted = 0;
    for (let i = 0; i < 5000; i++) {
      const spacing = [1, 10, 60, 200][rnd(4)]!;
      const twap = rnd(400_000) - 200_000;
      const lower = floorTick(twap - rnd(3000), spacing);
      const upper = ceilTick(twap + rnd(3000) - 200, spacing);
      const maxDeviation = [0, 100, 250][rnd(3)]!;
      const ours = checkSignedRange({ tickLower: lower, tickUpper: upper, twapTick: twap, spacing, maxDeviation }).ok;
      expect(ours).toBe(vaultAccepts(lower, upper, twap, spacing, maxDeviation));
      if (ours) accepted++;
    }
    expect(accepted).toBeGreaterThan(200);
  });
});

describe("centeredRange", () => {
  it("is aligned, contains the TWAP and is at least as wide as asked", () => {
    const r = centeredRange(-195_013, 500, 60);
    expect(isAligned(r.tickLower, 60)).toBe(true);
    expect(isAligned(r.tickUpper, 60)).toBe(true);
    expect(-195_013 - r.tickLower).toBeGreaterThanOrEqual(500);
    expect(r.tickUpper - -195_013).toBeGreaterThanOrEqual(500);
    expect(r).toEqual({ tickLower: -195_540, tickUpper: -194_460 });
  });

  it("widens to the guard's maxDeviation", () => {
    const r = centeredRange(0, 10, 10);
    expect(0 - r.tickLower).toBeGreaterThanOrEqual(100);
    expect(r.tickUpper - 0).toBeGreaterThan(100);
    const wide = centeredRange(0, 10, 10, { maxDeviation: 250 });
    expect(0 - wide.tickLower).toBeGreaterThanOrEqual(250);
    expect(wide.tickUpper - 0).toBeGreaterThan(250);
  });

  it("always passes the vault's rule, for negative and positive TWAPs and every spacing", () => {
    let seed = 777;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 20_000; i++) {
      const spacing = [1, 10, 60, 200][rnd(4)]!;
      const twap = rnd(1_600_000) - 800_000;
      const half = 1 + rnd(19_000);
      const maxDeviation = [0, 1, 100, 500][rnd(4)]!;
      const r = centeredRange(twap, half, spacing, { maxDeviation });
      expect(vaultAccepts(r.tickLower, r.tickUpper, twap, spacing, maxDeviation)).toBe(true);
      expect(twap - r.tickLower).toBeGreaterThanOrEqual(half);
      expect(r.tickUpper - twap).toBeGreaterThanOrEqual(half);
      // never more than three spacings wider than asked on either side
      expect(r.tickUpper - r.tickLower).toBeLessThanOrEqual(2 * Math.max(half, maxDeviation) + 6 * spacing);
    }
  });

  it("handles a TWAP exactly on a spacing boundary, where the upper edge needs the extra tick", () => {
    for (const twap of [-600, 0, 600]) {
      const r = centeredRange(twap, 100, 100);
      expect(vaultAccepts(r.tickLower, r.tickUpper, twap, 100, 100)).toBe(true);
    }
  });

  it("throws when no valid range exists", () => {
    expect(() => centeredRange(0, 20_100, 60)).toThrow(RangeError); // wider than MAX_RANGE_WIDTH
    expect(() => centeredRange(887_000, 500, 60)).toThrow(RangeError); // off the top of the usable ticks
    expect(() => centeredRange(-887_000, 500, 60)).toThrow(RangeError);
    expect(() => centeredRange(0, 0, 60)).toThrow(RangeError);
    expect(() => centeredRange(0.5, 100, 60)).toThrow(RangeError);
  });
});
