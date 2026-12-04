// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";

import {BaseTest} from "./BaseTest.sol";
import {CuratorHook} from "../../src/CuratorHook.sol";
import {OmegaVault} from "../../src/OmegaVault.sol";
import {CuratorAutopilot} from "../../src/CuratorAutopilot.sol";
import {OmegaLens} from "../../src/OmegaLens.sol";
import {StaticWidthPolicy} from "../../src/policies/StaticWidthPolicy.sol";

/// Shared deployment for the newer test files: hook + vault + autopilot + lens, pool A (0.30%, spacing 60) with a
/// Wide and a Tight strategy, and funded users.
abstract contract OmegaFixture is BaseTest {
    using StateLibrary for *;

    CuratorHook hook;
    OmegaVault vault;
    CuratorAutopilot autopilot;
    OmegaLens lens;
    StaticWidthPolicy staticPolicy;

    Currency currency0;
    Currency currency1;
    PoolKey keyA;
    uint256 wide;
    uint256 tight;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function _deployOmega() internal {
        deployArtifactsAndLabel();
        (currency0, currency1) = deployCurrencyPair();

        address flags = address(
            uint160(
                Hooks.AFTER_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.AFTER_SWAP_FLAG
                    | Hooks.BEFORE_DONATE_FLAG
            ) ^ (0x4444 << 144)
        );
        deployCodeTo("CuratorHook.sol:CuratorHook", abi.encode(poolManager, address(this)), flags);
        hook = CuratorHook(flags);
        vault = new OmegaVault(poolManager, hook, address(this));
        hook.setVault(address(vault));
        autopilot = new CuratorAutopilot(vault, 1 hours);
        vault.setAutopilot(address(autopilot));
        lens = new OmegaLens(autopilot);

        staticPolicy = new StaticWidthPolicy();
        keyA = PoolKey(currency0, currency1, 3000, 60, IHooks(hook));
        poolManager.initialize(keyA, Constants.SQRT_PRICE_1_1);
        wide = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(6000)), address(this));
        tight = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(600)), address(this));

        _fund(alice);
        _fund(bob);
        _fund(address(this));
    }

    function _fund(address who) internal {
        MockERC20(Currency.unwrap(currency0)).mint(who, 1_000_000 ether);
        MockERC20(Currency.unwrap(currency1)).mint(who, 1_000_000 ether);
        vm.startPrank(who);
        MockERC20(Currency.unwrap(currency0)).approve(address(vault), type(uint256).max);
        MockERC20(Currency.unwrap(currency1)).approve(address(vault), type(uint256).max);
        vm.stopPrank();
    }

    /// Deposits as `who`. A strategy nobody has deposited in is first seeded by its curator (this contract),
    /// with dust, as it would be in production.
    function _deposit(address who, uint256 id, uint256 amount) internal returns (uint256 shares) {
        if (vault.totalSupply(id) == 0) vault.deposit(id, 1e6, 1e6, 0);
        vm.prank(who);
        (shares,,) = vault.deposit(id, amount, amount, 0);
    }

    function _swap(PoolKey memory key, bool zeroForOne, uint256 amountIn) internal {
        swapRouter.swapExactTokensForTokens({
            amountIn: amountIn,
            amountOutMin: 0,
            zeroForOne: zeroForOne,
            poolKey: key,
            hookData: "",
            receiver: address(this),
            deadline: type(uint256).max
        });
    }

    function _warp(uint256 dt) internal {
        vm.warp(vm.getBlockTimestamp() + dt);
    }

    function _tick(PoolKey memory key) internal view returns (int24 tick) {
        (, tick,,) = poolManager.getSlot0(key.toId());
    }
}
