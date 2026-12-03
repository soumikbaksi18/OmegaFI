// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {CurrencySettler} from "@openzeppelin/uniswap-hooks/src/utils/CurrencySettler.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// @notice Minimal exact-input swapper for testnet demos and the keeper's volume generator.
/// Pulls the input token from the caller (approve this contract first) and sends the output back.
/// Not for production: no deadline, and `minOut` is the only slippage protection.
contract DemoSwapper is IUnlockCallback {
    using CurrencySettler for *;

    IPoolManager public immutable poolManager;

    error NotPoolManager();
    error InsufficientOutput(uint256 amountOut);

    constructor(IPoolManager _poolManager) {
        poolManager = _poolManager;
    }

    /// @param sqrtPriceLimitX96 0 for no limit
    function swap(PoolKey calldata key, bool zeroForOne, uint256 amountIn, uint256 minOut, uint160 sqrtPriceLimitX96)
        external
        returns (uint256 amountOut)
    {
        if (sqrtPriceLimitX96 == 0) {
            sqrtPriceLimitX96 = zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        }
        SwapParams memory p = SwapParams(zeroForOne, -int256(amountIn), sqrtPriceLimitX96);
        amountOut = abi.decode(poolManager.unlock(abi.encode(msg.sender, key, p)), (uint256));
        if (amountOut < minOut) revert InsufficientOutput(amountOut);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (address user, PoolKey memory key, SwapParams memory p) = abi.decode(data, (address, PoolKey, SwapParams));
        BalanceDelta d = poolManager.swap(key, p, "");

        (int128 in_, int128 out_) = p.zeroForOne ? (d.amount0(), d.amount1()) : (d.amount1(), d.amount0());
        (key.currency0, key.currency1) = p.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        key.currency0.settle(poolManager, user, uint256(uint128(-in_)), false);
        key.currency1.take(poolManager, user, uint256(uint128(out_)), false);
        return abi.encode(uint256(uint128(out_)));
    }
}
