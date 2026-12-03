// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IRangePolicy, RangeContext} from "../interfaces/IRangePolicy.sol";
import {RangeMath} from "../libraries/RangeMath.sol";

/// @notice "Adaptive": width scales with measured volatility, centred on the TWAP.
/// params = abi.encode(uint32 multiplier, int24 minHalfWidth, int24 maxHalfWidth)
/// halfWidth = clamp(volTicks * multiplier, minHalfWidth, maxHalfWidth)
contract VolatilityPolicy is IRangePolicy {
    function computeRange(RangeContext calldata ctx, bytes calldata params) external pure returns (int24, int24) {
        (uint32 multiplier, int24 minHalf, int24 maxHalf) = abi.decode(params, (uint32, int24, int24));
        uint256 raw = uint256(ctx.volTicks) * multiplier;
        int24 halfWidth = raw > uint256(uint24(maxHalf)) ? maxHalf : int24(uint24(raw));
        if (halfWidth < minHalf) halfWidth = minHalf;
        return RangeMath.centered(ctx.twapTick, halfWidth, ctx.tickSpacing);
    }

    function name() external pure returns (string memory) {
        return "Volatility";
    }
}
