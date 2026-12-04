// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

import {OmegaFixture} from "./utils/OmegaFixture.sol";
import {VolumeSeekerPolicy} from "../src/policies/VolumeSeekerPolicy.sol";

contract VolumeSeekerTest is OmegaFixture {
    VolumeSeekerPolicy seekerPolicy;
    uint256 seeker;
    PoolId poolId;

    function setUp() public {
        _deployOmega();
        poolId = keyA.toId();
        seekerPolicy = new VolumeSeekerPolicy(hook);
        // 10 bands of 60 ticks: a 600-tick range
        seeker = vault.createStrategy(keyA, seekerPolicy, abi.encode(poolId, uint16(10)), address(this));
        _deposit(bob, wide, 1000 ether);
    }

    function _sumMap(int24 first, uint256 n) internal view returns (uint256 total) {
        uint256[] memory v = hook.volumeMap(poolId, first, n);
        for (uint256 i; i < n; ++i) {
            total += v[i];
        }
    }

    function test_emptyMapCentresOnTwap() public view {
        (int24 lo, int24 hi) = lens.targetRange(seeker);
        assertEq(lo, -300);
        assertEq(hi, 300);
    }

    function test_volumeMapRecordsEverySwap() public {
        assertEq(_sumMap(-50, 100), 0);
        uint256 before1 = currency1.balanceOf(address(this));
        _swap(keyA, true, 10 ether); // sell token0, receive token1
        uint256 got1 = currency1.balanceOf(address(this)) - before1;
        assertEq(_sumMap(-50, 100), got1, "the swap's token1 leg, whole, in one band");
        // it lands in the band halfway along the swap's path
        int24 mid = hook.bandOf(_tick(keyA) / 2, 60);
        assertEq(hook.volumeMap(poolId, mid, 1)[0], got1);

        // still visible tomorrow, gone the day after
        _warp(1 days);
        assertEq(_sumMap(-50, 100), got1);
        _warp(1 days);
        assertEq(_sumMap(-50, 100), 0);
    }

    function test_rangeLeansTowardsWhereTradingHappened() public {
        // an afternoon of trading 2-4% above today's price
        _swap(keyA, false, 60 ether);
        for (uint256 i; i < 6; ++i) {
            _swap(keyA, false, 10 ether);
            _warp(5 minutes);
            _swap(keyA, true, 10 ether);
            _warp(5 minutes);
        }
        // then the price comes back and settles
        _swap(keyA, true, 60 ether);
        _warp(1 hours);
        assertApproxEqAbs(_tick(keyA), 0, 60);

        (int24 lo, int24 hi) = lens.targetRange(seeker);
        console2.log("seeker range after trading above (lower, upper):");
        console2.logInt(lo);
        console2.logInt(hi);
        assertGt(lo, -300, "moved up from the centred range");
        assertEq(hi - lo, 600);
        (,, int24 twap) = hook.observe(poolId, 30 minutes);
        assertTrue(twap - lo >= 60 && hi - twap > 60, "and still holds the TWAP with a band to spare");
    }

    /// More volume above the price than below, but the bands above fill up with someone else's liquidity:
    /// fees per unit of liquidity are now better below, so that is where the range goes.
    function test_prefersTheLessCrowdedSide() public {
        uint256 narrow = vault.createStrategy(keyA, seekerPolicy, abi.encode(poolId, uint16(5)), address(this));

        // list a fixed-width strategy whose range sits above today's price; it has no deposits yet
        _swap(keyA, false, 45 ether);
        _warp(1 hours);
        uint256 crowd = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(120)), address(this));
        assertEq(vault.getStrategy(crowd).tickLower, 60);
        assertEq(vault.getStrategy(crowd).tickUpper, 360);
        _swap(keyA, true, 45 ether);
        _warp(2 days); // forget the volume so far; the TWAP is back near 0

        // trips to 3% below the price, and twice as many to 3% above it. The two hot bands are five bands
        // apart, so a five-band range can hold only one of them.
        for (uint256 i; i < 3; ++i) {
            _swap(keyA, true, 58 ether);
            _swap(keyA, false, 58 ether);
            for (uint256 j; j < 2; ++j) {
                _swap(keyA, false, 58 ether);
                _swap(keyA, true, 58 ether);
            }
            _warp(5 minutes);
        }
        _warp(1 hours);

        (int24 loBefore, int24 hiBefore) = lens.targetRange(narrow);
        assertTrue(loBefore <= 120 && hiBefore >= 180, "by volume alone, the range takes the busier band above");
        assertGt(loBefore, -180, "and leaves the quieter one below");

        // now the bands above fill up with someone else's liquidity
        _deposit(alice, crowd, 2000 ether);
        (int24 loAfter, int24 hiAfter) = lens.targetRange(narrow);
        assertLt(loAfter, loBefore, "with a crowd above, the range moves down");
        assertTrue(loAfter <= -180 && hiAfter < 180, "to the band it can have mostly to itself");
        assertEq(hiAfter - loAfter, 300);
    }

    function test_rebalanceUsesTheSeekerRange() public {
        _deposit(alice, seeker, 100 ether);
        _swap(keyA, false, 60 ether);
        for (uint256 i; i < 6; ++i) {
            _swap(keyA, false, 10 ether);
            _warp(5 minutes);
            _swap(keyA, true, 10 ether);
            _warp(5 minutes);
        }
        _swap(keyA, true, 60 ether);
        _warp(1 hours);
        (int24 lo, int24 hi) = lens.targetRange(seeker);
        vault.rebalance(seeker); // curator
        assertEq(vault.getStrategy(seeker).tickLower, lo);
        assertEq(vault.getStrategy(seeker).tickUpper, hi);
        assertGt(vault.getStrategy(seeker).liquidity, 0);
    }

    function test_badWidthRejected() public {
        vm.expectRevert(VolumeSeekerPolicy.BadWidth.selector);
        vault.createStrategy(keyA, seekerPolicy, abi.encode(poolId, uint16(2)), address(this));
        vm.expectRevert(VolumeSeekerPolicy.BadWidth.selector);
        vault.createStrategy(keyA, seekerPolicy, abi.encode(poolId, uint16(41)), address(this));
    }
}
