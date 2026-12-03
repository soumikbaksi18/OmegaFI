// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// @notice Tick helpers shared by policies and the hook.
library RangeMath {
    /// @notice Round `tick` down to a multiple of `spacing` (towards negative infinity).
    function floorTick(int24 tick, int24 spacing) internal pure returns (int24) {
        int24 compressed = tick / spacing;
        if (tick < 0 && tick % spacing != 0) compressed--;
        return compressed * spacing;
    }

    /// @notice A range of roughly `halfWidth` ticks either side of `center`, aligned and clamped to usable ticks.
    function centered(int24 center, int24 halfWidth, int24 spacing)
        internal
        pure
        returns (int24 tickLower, int24 tickUpper)
    {
        if (halfWidth < spacing) halfWidth = spacing;
        int24 minTick = TickMath.minUsableTick(spacing);
        int24 maxTick = TickMath.maxUsableTick(spacing);
        int256 lo = int256(floorTick(center, spacing)) - int256(floorTick(halfWidth, spacing));
        int256 hi = int256(floorTick(center, spacing)) + int256(floorTick(halfWidth, spacing)) + spacing;
        tickLower = lo < minTick ? minTick : int24(lo);
        tickUpper = hi > maxTick ? maxTick : int24(hi);
    }

    function fullRange(int24 spacing) internal pure returns (int24, int24) {
        return (TickMath.minUsableTick(spacing), TickMath.maxUsableTick(spacing));
    }
}
