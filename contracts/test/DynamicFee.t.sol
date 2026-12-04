// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";

import {OmegaFixture} from "./utils/OmegaFixture.sol";

contract DynamicFeeTest is OmegaFixture {
    using StateLibrary for *;

    PoolKey keyD;
    uint256 dyn;

    function setUp() public {
        _deployOmega();
        keyD = PoolKey(currency0, currency1, LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(hook));
        poolManager.initialize(keyD, Constants.SQRT_PRICE_1_1);
        dyn = vault.createStrategy(keyD, staticPolicy, abi.encode(int24(6000)), address(this));
        _deposit(alice, dyn, 1000 ether);
    }

    function _fee(PoolKey memory key) internal view returns (uint24 fee) {
        (,,, fee) = poolManager.getSlot0(key.toId());
    }

    function test_startsAtTheMinimum() public view {
        assertEq(_fee(keyD), hook.MIN_DYNAMIC_FEE());
        assertEq(lens.market(keyD.toId()).fee, 500);
    }

    function test_feeRisesWithVolatilityAndFallsWhenCalm() public {
        // a moving market: ~3% swings every ten minutes
        for (uint256 i; i < 6; ++i) {
            _swap(keyD, i % 2 == 0, 60 ether);
            _warp(10 minutes);
        }
        uint24 busy = _fee(keyD);
        (, uint32 vol,) = hook.observe(keyD.toId(), 30 minutes);
        assertEq(busy, hook.dynamicFee(vol), "the fee is exactly what the measured volatility says");
        assertGt(busy, 3000, "well above the calm-market fee");
        assertLe(busy, hook.MAX_DYNAMIC_FEE());

        // the market goes quiet: small trades, minute after minute
        for (uint256 i; i < 40; ++i) {
            _swap(keyD, i % 2 == 0, 0.01 ether);
            _warp(2 minutes);
        }
        assertLt(_fee(keyD), busy / 4, "and comes back down");
        assertGe(_fee(keyD), hook.MIN_DYNAMIC_FEE());
    }

    function test_feeIsCapped() public {
        assertEq(hook.dynamicFee(0), 500);
        assertEq(hook.dynamicFee(10), 1000);
        assertEq(hook.dynamicFee(1_000_000), 10_000);
    }

    function test_swappersActuallyPayTheHigherFee() public {
        // same trade, calm pool vs. the same pool after a volatile spell
        uint256 snap = vm.snapshotState();
        uint256 before1 = currency1.balanceOf(address(this));
        _swap(keyD, true, 1 ether);
        uint256 calmOut = currency1.balanceOf(address(this)) - before1;
        vm.revertToState(snap);

        for (uint256 i; i < 6; ++i) {
            _swap(keyD, i % 2 == 0, 60 ether);
            _warp(10 minutes);
        }
        // bring the price back to where the calm quote was taken, so only the fee differs
        int24 t = _tick(keyD);
        if (t != 0) _swap(keyD, t > 0, 0.001 ether);
        uint24 fee = _fee(keyD);
        before1 = currency1.balanceOf(address(this));
        _swap(keyD, true, 1 ether);
        uint256 busyOut = currency1.balanceOf(address(this)) - before1;
        assertGt(fee, 500);
        assertLt(busyOut, calmOut, "a higher fee means the swapper gets less and LPs keep more");
    }

    function test_staticPoolsAreUntouched() public {
        _deposit(alice, wide, 1000 ether);
        for (uint256 i; i < 6; ++i) {
            _swap(keyA, i % 2 == 0, 60 ether);
            _warp(10 minutes);
        }
        assertEq(_fee(keyA), 3000);
    }

    /// The vault charges the pool fee on the mismatched part of a migration; in a dynamic pool that is the live fee.
    function test_migrationUsesTheLiveFee() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 100 ether);
        uint256 shares = vault.balanceOf(alice, tight);
        uint256 quote = lens.previewMigrate(alice, tight, dyn, shares);
        vm.prank(alice);
        assertEq(vault.migrate(tight, dyn, shares, quote), quote);
    }
}
