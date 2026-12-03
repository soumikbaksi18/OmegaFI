// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IRangePolicy, RangeContext} from "../interfaces/IRangePolicy.sol";
import {RangeMath} from "../libraries/RangeMath.sol";

/// @notice Fixed-width range centred on the TWAP. params = abi.encode(int24 halfWidthTicks)
/// Narrow widths give "Tight", wide widths give "Wide".
contract StaticWidthPolicy is IRangePolicy {
    function computeRange(RangeContext calldata ctx, bytes calldata params) external pure returns (int24, int24) {
        int24 halfWidth = abi.decode(params, (int24));
        return RangeMath.centered(ctx.twapTick, halfWidth, ctx.tickSpacing);
    }

    function name() external pure returns (string memory) {
        return "StaticWidth";
    }
}
