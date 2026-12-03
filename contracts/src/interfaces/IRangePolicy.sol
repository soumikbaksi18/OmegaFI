// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice What a policy sees when it picks a range. All ticks are pool ticks.
struct RangeContext {
    int24 twapTick; // time-weighted tick over the hook's guard window
    int24 spotTick; // current pool tick
    uint32 volTicks; // EWMA of the absolute tick move per swap
    int24 tickSpacing;
}

/// @title IRangePolicy
/// @notice A strategy's brain: given market context and its own params, return the range to provide liquidity in.
/// Policies are pure functions of their inputs, so anyone can audit what a strategy will do before following it.
interface IRangePolicy {
    /// @return tickLower inclusive lower tick, aligned to tickSpacing
    /// @return tickUpper exclusive upper tick, aligned to tickSpacing, > tickLower
    function computeRange(RangeContext calldata ctx, bytes calldata params)
        external
        view
        returns (int24 tickLower, int24 tickUpper);

    /// @notice Human-readable policy name for UIs.
    function name() external view returns (string memory);
}
