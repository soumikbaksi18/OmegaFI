// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Script.sol";

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {OmegaScript} from "./base/OmegaScript.sol";
import {CuratorAutopilot} from "../src/CuratorAutopilot.sol";
import {DemoSwapper} from "../src/demo/DemoSwapper.sol";

/// @notice Re-runnable testnet heartbeat: swap volume on both pools, then checkpoint every strategy if a checkpoint is due.
/// Keeps the scorecards moving between demo sessions until the backend keeper takes this over.
/// Reads deployments/<chainId>.json written by 01_DeployOmega. Env: CHURN_ROUNDS (default 3).
contract Churn is OmegaScript {
    function run() external {
        string memory json = vm.readFile(_deploymentPath());
        address hook = vm.parseJsonAddress(json, ".hook");
        address weth = vm.parseJsonAddress(json, ".mWETH");
        address usdc = vm.parseJsonAddress(json, ".mUSDC");
        Currency c0 = Currency.wrap(vm.parseJsonAddress(json, ".currency0"));
        Currency c1 = Currency.wrap(vm.parseJsonAddress(json, ".currency1"));
        DemoSwapper swapper = DemoSwapper(vm.parseJsonAddress(json, ".swapper"));
        CuratorAutopilot autopilot = CuratorAutopilot(vm.parseJsonAddress(json, ".autopilot"));
        uint256 rounds = vm.envOr("CHURN_ROUNDS", uint256(3));

        PoolKey memory keyA = PoolKey(c0, c1, 3000, 60, IHooks(hook));
        PoolKey memory keyB = PoolKey(c0, c1, 500, 10, IHooks(hook));

        vm.startBroadcast();
        address me = _broadcaster();
        if (MockERC20(weth).balanceOf(me) < 100 ether) MockERC20(weth).mint(me, 100 ether);
        if (MockERC20(usdc).balanceOf(me) < 400_000e6) MockERC20(usdc).mint(me, 400_000e6);
        _approve(weth, address(swapper));
        _approve(usdc, address(swapper));
        _churn(swapper, keyA, weth, rounds, 8 ether);
        _churn(swapper, keyB, weth, rounds, 6 ether);
        // a checkpoint is refused while it is too soon or while a pool's price is still settling after the swaps
        try autopilot.checkpoint() {
            console2.log("checkpoint written");
        } catch {
            console2.log("checkpoint not due or price unsettled; skipped");
        }
        vm.stopBroadcast();

        console2.log("churned rounds per pool:", rounds);
    }
}
