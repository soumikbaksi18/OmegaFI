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
        // nine bands: the vault's margin rule leaves three places to put it around the TWAP's band
        uint256 narrow = vault.createStrategy(keyA, seekerPolicy, abi.encode(poolId, uint16(9)), address(this));

        // list a fixed-width strategy whose range sits above today's price; it has no deposits yet
        _swap(keyA, false, 45 ether);
        _warp(1 hours);
        uint256 crowd = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(120)), address(this));
        assertEq(vault.getStrategy(crowd).tickLower, 60);
        assertEq(vault.getStrategy(crowd).tickUpper, 360);
        _swap(keyA, true, 45 ether);
        _warp(2 days); // forget the volume so far; the TWAP is back near 0

        // trips to 5% below the price, and twice as many to 6% above it. The two hot bands are ten bands apart,
        // so a nine-band range can hold only one of them.
        for (uint256 i; i < 3; ++i) {
            _swap(keyA, true, 104 ether);
            _swap(keyA, false, 104 ether);
            for (uint256 j; j < 2; ++j) {
                _swap(keyA, false, 127 ether);
                _swap(keyA, true, 127 ether);
            }
            _warp(5 minutes);
        }
        // settle a few ticks above 0, so the TWAP's band is band 0
        int24 t = _tick(keyA);
        if (t < 20) _swap(keyA, false, uint256(int256(20 - t)) * 0.2 ether);
        _warp(1 hours);
        (,, int24 twap) = hook.observe(poolId, 30 minutes);
        assertEq(hook.bandOf(twap, 60), 0);

        (int24 loBefore, int24 hiBefore) = lens.targetRange(narrow);
        assertEq(hiBefore, 360, "by volume alone, the range reaches up to take the busier band");
        assertEq(loBefore, -180);

        // now the bands above fill up with someone else's liquidity
        _deposit(alice, crowd, 2000 ether);
        (int24 loAfter, int24 hiAfter) = lens.targetRange(narrow);
        assertEq(loAfter, -300, "with a crowd above, it reaches down instead, to the band it can have mostly to itself");
        assertEq(hiAfter, 240);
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
        vault.createStrategy(keyA, seekerPolicy, abi.encode(poolId, uint16(4)), address(this)); // no room for the margin
        vm.expectRevert(VolumeSeekerPolicy.BadWidth.selector);
        vault.createStrategy(keyA, seekerPolicy, abi.encode(poolId, uint16(41)), address(this));
    }
}
