// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

import {IRangePolicy, RangeContext} from "../interfaces/IRangePolicy.sol";
import {CuratorHook} from "../CuratorHook.sol";

/// @notice "Volume Seeker": a fixed-width range placed where fees per unit of liquidity have been highest.
/// For every price band near the TWAP it reads the hook's volume map (what traded there over the last 24-48h) and
/// the pool's liquidity in that band, and scores the band by volume / liquidity: the trading a unit of liquidity
/// there actually served. It then picks the window of `widthBands` consecutive bands with the best total score
/// among those that still hold the TWAP with one band to spare on each side, so the range is always in range.
/// The busiest band is not always the best one: a crowded band splits its fees among more liquidity.
/// params = abi.encode(PoolId poolId, uint16 widthBands), 3 <= widthBands <= MAX_WIDTH_BANDS
contract VolumeSeekerPolicy is IRangePolicy {
    using StateLibrary for IPoolManager;

    uint256 public constant MAX_WIDTH_BANDS = 40;

    CuratorHook public immutable hook;
    IPoolManager public immutable poolManager;

    error BadWidth();

    constructor(CuratorHook _hook) {
        hook = _hook;
        poolManager = _hook.poolManager();
    }

    function computeRange(RangeContext calldata ctx, bytes calldata params) external view returns (int24, int24) {
        (PoolId poolId, uint16 width) = abi.decode(params, (PoolId, uint16));
        if (width < 3 || width > MAX_WIDTH_BANDS) revert BadWidth();
        int24 spacing = ctx.tickSpacing;
        int24 twapBand = hook.bandOf(ctx.twapTick, spacing);

        // every window of `width` bands that keeps the TWAP band off its two edge bands lies inside these bands
        uint256 n = 2 * uint256(width) - 3;
        int24 first = twapBand - int24(uint24(width)) + 2;
        uint256[] memory score = _scores(poolId, first, n, spacing, hook.bandOf(ctx.spotTick, spacing));

        // slide the window; on ties the earliest of the best is replaced only by a strictly better one, and the
        // scan starts from the centred window so that an empty map gives a range centred on the TWAP
        uint256 windows = n - width + 1; // = width - 2
        uint256 centred = (windows - 1) / 2;
        uint256 best = centred;
        uint256 bestSum = _sum(score, centred, width);
        for (uint256 w; w < windows; ++w) {
            uint256 total = _sum(score, w, width);
            if (total > bestSum) (best, bestSum) = (w, total);
        }

        int24 lower = (first + int24(int256(best))) * spacing;
        int24 upper = lower + int24(uint24(width)) * spacing;
        int24 minTick = TickMath.minUsableTick(spacing);
        int24 maxTick = TickMath.maxUsableTick(spacing);
        return (lower < minTick ? minTick : lower, upper > maxTick ? maxTick : upper);
    }

    function name() external pure returns (string memory) {
        return "VolumeSeeker";
    }

    /// @dev volume / liquidity for `n` bands starting at `first`. Liquidity per band is rebuilt from the pool's
    /// active liquidity and the net liquidity at each band boundary: one walk from the current band to `first`,
    /// then one pass across the window.
    function _scores(PoolId poolId, int24 first, uint256 n, int24 spacing, int24 spotBand)
        internal
        view
        returns (uint256[] memory score)
    {
        score = hook.volumeMap(poolId, first, n);
        // far from the window (only possible outside the vault's price guard): fall back to plain volume
        int24 gap = spotBand > first ? spotBand - first : first - spotBand;
        if (uint256(uint24(gap)) > 4 * MAX_WIDTH_BANDS) return score;

        int256 liq = int256(uint256(poolManager.getLiquidity(poolId)));
        for (int24 b = spotBand; b > first; --b) {
            liq -= _net(poolId, b * spacing); // stepping down across the lower boundary of band b
        }
        for (int24 b = spotBand + 1; b <= first; ++b) {
            liq += _net(poolId, b * spacing); // stepping up into band b
        }
        for (uint256 i; i < n; ++i) {
            if (i > 0) liq += _net(poolId, (first + int24(int256(i))) * spacing);
            // volume in a band that holds no liquidity now was served by liquidity that has since left; whoever
            // moves in would have it to themselves, which the +1 keeps finite
            if (score[i] > 0) score[i] = score[i] * 1e18 / (uint256(liq > 0 ? liq : int256(0)) + 1);
        }
    }

    function _net(PoolId poolId, int24 tick) internal view returns (int128 net) {
        (, net) = poolManager.getTickLiquidity(poolId, tick);
    }

    function _sum(uint256[] memory a, uint256 from, uint256 count) internal pure returns (uint256 total) {
        for (uint256 i = from; i < from + count; ++i) {
            total += a[i];
        }
    }
}
