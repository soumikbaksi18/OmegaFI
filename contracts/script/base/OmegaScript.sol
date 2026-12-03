// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {DemoSwapper} from "../../src/demo/DemoSwapper.sol";

/// @notice Shared helpers for the OmegaFI deploy / seed / churn scripts.
abstract contract OmegaScript is Script {
    string internal constant DEPLOYMENTS_DIR = "deployments/";

    function _deploymentPath() internal view returns (string memory) {
        return string.concat(DEPLOYMENTS_DIR, vm.toString(block.chainid), ".json");
    }

    /// @dev The address that broadcasts (set by --private-key / --account / anvil's default key).
    function _broadcaster() internal view returns (address who) {
        (, who,) = vm.readCallers();
    }

    /// @dev Back-and-forth volume that leaves the price roughly where it started: sell `wethIn`, then sell all
    /// the mUSDC received. Each round pays the pool fee twice, which is what the scorecards measure.
    function _churn(DemoSwapper swapper, PoolKey memory key, address weth, uint256 rounds, uint256 wethIn) internal {
        bool wethIs0 = Currency.unwrap(key.currency0) == weth;
        for (uint256 i; i < rounds; ++i) {
            uint256 usdcOut = swapper.swap(key, wethIs0, wethIn, 0, 0);
            swapper.swap(key, !wethIs0, usdcOut, 0, 0);
        }
    }

    function _approve(address token, address spender) internal {
        if (IERC20(token).allowance(_broadcaster(), spender) < type(uint128).max) {
            IERC20(token).approve(spender, type(uint256).max);
        }
    }
}
