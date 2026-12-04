// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {OmegaFixture} from "./utils/OmegaFixture.sol";
import {OmegaTypes} from "../src/OmegaTypes.sol";

/// Fee vesting: the fees a holder earns unlock over 7 days from when they entered OmegaFI. Leaving early leaves
/// the locked part to the holders who stay. Moving between strategies keeps the clock. Principal is never at stake.
contract VestingTest is OmegaFixture {
    bytes32 constant FORFEITED = keccak256("Forfeited(uint256,address,uint256,uint256)");
    address carol = makeAddr("carol");

    function setUp() public {
        _deployOmega();
        _fund(carol);
        _deposit(alice, tight, 100 ether); // alice is the long-term holder
        _deposit(alice, wide, 100 ether);
        _warp(30 days);
    }

    function _bal(Currency c, address who) internal view returns (uint256) {
        return MockERC20(Currency.unwrap(c)).balanceOf(who);
    }

    /// Back-and-forth volume: fees for the strategies, price back where it started.
    function _fees(uint256 rounds) internal {
        for (uint256 i; i < rounds; ++i) {
            _swap(keyA, true, 5 ether);
            _swap(keyA, false, 5 ether);
        }
    }

    function _withdrawAll(address who, uint256 id) internal returns (uint256 out0, uint256 out1, uint256 f0, uint256 f1) {
        uint256 shares = vault.balanceOf(who, id);
        vm.recordLogs();
        vm.prank(who);
        (out0, out1) = vault.withdraw(id, shares, 0, 0, who);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == FORFEITED) (f0, f1) = abi.decode(logs[i].data, (uint256, uint256));
        }
    }

    function test_noFeesNothingForfeited() public {
        uint256 b0 = _bal(currency0, bob);
        uint256 b1 = _bal(currency1, bob);
        _deposit(bob, tight, 50 ether);
        (,, uint256 f0, uint256 f1) = _withdrawAll(bob, tight);
        assertEq(f0 + f1, 0, "principal is never forfeited");
        assertApproxEqAbs(_bal(currency0, bob), b0, 1e6);
        assertApproxEqAbs(_bal(currency1, bob), b1, 1e6);
    }

    /// In just before the fees, out just after: the classic hit-and-run. He keeps his principal and an hour's
    /// worth of vesting; the rest of what he "earned" goes to the holders who stayed.
    function test_hitAndRunLeavesTheFeesBehind() public {
        uint256 b0 = _bal(currency0, bob);
        uint256 b1 = _bal(currency1, bob);
        _deposit(bob, tight, 100 ether);
        _fees(10);
        _warp(1 hours);

        // what bob's shares earned, before he leaves
        vault.poke(tight);
        (,,, uint256 entry0, uint256 entry1) = vault.stakes(bob, tight);
        OmegaTypes.Strategy memory s = vault.getStrategy(tight);
        uint256 earned0 = vault.balanceOf(bob, tight) * (s.acc0 - entry0) / 1e18;
        uint256 earned1 = vault.balanceOf(bob, tight) * (s.acc1 - entry1) / 1e18;
        assertGt(earned0, 0.05 ether);

        uint256 aliceShares = vault.balanceOf(alice, tight);
        (uint256 a0Before, uint256 a1Before) = lens.previewWithdraw(tight, alice, aliceShares);
        (,, uint256 f0, uint256 f1) = _withdrawAll(bob, tight);

        // one hour of seven days has vested
        assertApproxEqRel(f0, earned0 * (7 days - 1 hours) / 7 days, 1e15);
        assertApproxEqRel(f1, earned1 * (7 days - 1 hours) / 7 days, 1e15);
        // he is back to (almost exactly) what he put in: principal intact, fees mostly left behind
        assertApproxEqRel(_bal(currency0, bob) + _bal(currency1, bob), b0 + b1, 1e14);
        assertGe(_bal(currency0, bob) + _bal(currency1, bob) + 1e6, b0 + b1, "never less than his principal");
        // and alice, who stayed, is richer by what he left
        (uint256 a0After, uint256 a1After) = lens.previewWithdraw(tight, alice, aliceShares);
        assertApproxEqRel(a0After - a0Before, f0 * aliceShares / vault.totalSupply(tight), 1e12);
        assertGt(a1After, a1Before);
    }

    function test_afterSevenDaysEverythingIsYours() public {
        _deposit(bob, tight, 100 ether);
        _fees(10);
        _warp(7 days);
        (,, uint256 f0, uint256 f1) = _withdrawAll(bob, tight);
        assertEq(f0 + f1, 0);
        // alice entered 30 days ago: fees she earns today are hers at once
        _fees(5);
        (,, f0, f1) = _withdrawAll(alice, tight);
        assertEq(f0 + f1, 0);
    }

    function test_vestsLinearly() public {
        _deposit(bob, tight, 100 ether);
        _fees(10);
        uint256 snap = vm.snapshotState();
        _warp(1 days);
        (,, uint256 early,) = _withdrawAll(bob, tight);
        vm.revertToState(snap);
        _warp(6 days);
        (,, uint256 late,) = _withdrawAll(bob, tight);
        assertApproxEqRel(early, late * 6, 1e15, "6/7 locked after a day, 1/7 after six");
    }

    /// Moving between strategies is free of forfeiture and keeps the clock...
    function test_migratingKeepsTheClockAndForfeitsNothing() public {
        _deposit(bob, tight, 100 ether);
        _fees(10);
        _warp(3 days);
        uint256 shares = vault.balanceOf(bob, tight);
        vm.recordLogs();
        vm.prank(bob);
        vault.migrate(tight, wide, shares, 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != FORFEITED, "a migration forfeits nothing");
        }
        (uint32 since, uint128 carried0,,,) = vault.stakes(bob, wide);
        assertEq(since, vm.getBlockTimestamp() - 3 days, "the clock came along");
        assertGt(carried0, 0, "so did the fees earned so far");

        // four more days in the new strategy completes the seven
        _warp(4 days);
        (,, uint256 f0, uint256 f1) = _withdrawAll(bob, wide);
        assertEq(f0 + f1, 0);
    }

    /// ...which also means it cannot be used to dodge: hop, then leave, and the locked fees still stay behind.
    function test_migratingDoesNotDodgeVesting() public {
        _deposit(bob, tight, 100 ether);
        _fees(10);
        _warp(1 hours);
        uint256 snap = vm.snapshotState();
        (,, uint256 direct0,) = _withdrawAll(bob, tight);
        vm.revertToState(snap);

        uint256 shares = vault.balanceOf(bob, tight);
        vm.prank(bob);
        vault.migrate(tight, wide, shares, 1);
        (,, uint256 hopped0,) = _withdrawAll(bob, wide);
        assertApproxEqRel(hopped0, direct0, 1e15, "same forfeit either way");
    }

    function test_transferringSharesDoesNotDodgeVesting() public {
        _deposit(bob, tight, 100 ether);
        _fees(10);
        _warp(1 hours);
        uint256 snap = vm.snapshotState();
        (,, uint256 direct0, uint256 direct1) = _withdrawAll(bob, tight);
        vm.revertToState(snap);

        uint256 shares = vault.balanceOf(bob, tight);
        vm.prank(bob);
        vault.transfer(carol, tight, shares); // a fresh address
        (uint32 since,,,,) = vault.stakes(carol, tight);
        assertEq(since, vm.getBlockTimestamp() - 1 hours, "the shares bring their clock");
        (,, uint256 f0, uint256 f1) = _withdrawAll(carol, tight);
        assertApproxEqRel(f0, direct0, 1e12);
        assertApproxEqRel(f1, direct1, 1e12);
    }

    function test_toppingUpAveragesTheClock() public {
        _deposit(bob, tight, 100 ether);
        _warp(6 days);
        uint256 first = vault.balanceOf(bob, tight);
        _deposit(bob, tight, 100 ether);
        uint256 second = vault.balanceOf(bob, tight) - first;
        (uint32 since,,,,) = vault.stakes(bob, tight);
        uint256 expected = (first * (vm.getBlockTimestamp() - 6 days) + second * vm.getBlockTimestamp()) / (first + second);
        assertEq(since, expected, "share-weighted entry time");
    }

    function test_partialWithdrawForfeitsPartially() public {
        _deposit(bob, tight, 100 ether);
        _fees(10);
        _warp(1 hours);
        uint256 shares = vault.balanceOf(bob, tight);
        uint256 snap = vm.snapshotState();
        (,, uint256 whole,) = _withdrawAll(bob, tight);
        vm.revertToState(snap);

        vm.recordLogs();
        vm.prank(bob);
        vault.withdraw(tight, shares / 4, 0, 0, bob);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 quarter;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == FORFEITED) (quarter,) = abi.decode(logs[i].data, (uint256, uint256));
        }
        assertApproxEqRel(quarter * 4, whole, 1e12);
    }

    function test_quoteIncludesTheForfeit() public {
        _deposit(bob, tight, 100 ether);
        _fees(10);
        _warp(1 hours);
        uint256 shares = vault.balanceOf(bob, tight);
        (uint256 q0, uint256 q1) = lens.previewWithdraw(tight, bob, shares);
        vm.prank(bob);
        (uint256 out0, uint256 out1) = vault.withdraw(tight, shares, q0, q1, bob);
        assertEq(out0, q0);
        assertEq(out1, q1);
    }
}
