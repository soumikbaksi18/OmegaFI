// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IRangePolicy, RangeContext} from "../interfaces/IRangePolicy.sol";
import {RangeMath} from "../libraries/RangeMath.sol";

/// @notice v2-style passive liquidity across every usable tick. Never needs rebalancing. params are ignored.
contract FullRangePolicy is IRangePolicy {
    function computeRange(RangeContext calldata ctx, bytes calldata) external pure returns (int24, int24) {
        return RangeMath.fullRange(ctx.tickSpacing);
    }

    function name() external pure returns (string memory) {
        return "FullRange";
    }
}
