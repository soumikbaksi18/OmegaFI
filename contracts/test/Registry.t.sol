// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OmegaFixture} from "./utils/OmegaFixture.sol";
import {OmegaTypes} from "../src/OmegaTypes.sol";
import {CuratorAutopilot, Scorecard} from "../src/CuratorAutopilot.sol";
import {ManagerRegistry} from "../src/ManagerRegistry.sol";
import {IRangePolicy, RangeContext} from "../src/interfaces/IRangePolicy.sol";

/// A rule that picks a range nowhere near the price.
contract FarAwayPolicy is IRangePolicy {
    bool public armed;

    function arm() external {
        armed = true;
    }

    function computeRange(RangeContext calldata ctx, bytes calldata) external view returns (int24, int24) {
        return armed ? (ctx.twapTick + 6000, ctx.twapTick + 12_000) : (int24(-600), int24(600));
    }

    function name() external pure returns (string memory) {
        return "FarAway";
    }
}

contract RegistryTest is OmegaFixture {
    ManagerRegistry registry;
    address quant = makeAddr("quant");
    address treasury = makeAddr("treasury");
    uint128 constant BOND = 1 ether;

    function setUp() public {
        _deployOmega();
        registry = new ManagerRegistry(autopilot, address(this), BOND);
        vault.transferOwnership(address(registry));
        registry.setPoolAllowed(keyA, true);
        registry.setPermissionless(true);
        registry.setPolicyAllowed(address(staticPolicy), true);
        _fund(quant);
        vm.deal(quant, 10 ether);
    }

    function _register(uint16 feeBps) internal returns (uint256 id) {
        vm.prank(quant);
        id = registry.register{value: BOND}(keyA, staticPolicy, abi.encode(int24(600)), feeBps);
    }

    /// The manager seeds their own strategy; then LPs join.
    function _open(uint256 id) internal {
        vm.prank(quant);
        vault.deposit(id, 1 ether, 1 ether, 0);
        vm.prank(alice);
        vault.deposit(id, 100 ether, 100 ether, 0);
    }

    function _interval(uint256 rounds) internal {
        for (uint256 i; i < rounds; ++i) {
            _swap(keyA, true, 3 ether);
            _warp(5 minutes);
            _swap(keyA, false, 3 ether);
            _warp(5 minutes);
        }
        _warp(1 hours);
        autopilot.checkpoint();
    }

    // ------------------------------------------------------------------ listing

    function test_anyoneCanListWithABond() public {
        uint256 id = _register(1500);
        OmegaTypes.Strategy memory s = vault.getStrategy(id);
        assertEq(s.curator, quant);
        assertEq(autopilot.perfFeeBps(id), 1500);
        (address manager, uint128 bond,) = registry.listings(id);
        assertEq(manager, quant);
        assertEq(bond, BOND);
        assertEq(address(registry).balance, BOND);
        assertEq(lens.strategy(id).perfFeeBps, 1500);

        // only the manager can put the first money in
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.NotSeeded.selector);
        vault.deposit(id, 1 ether, 1 ether, 0);
        _open(id);
    }

    function test_listingRules() public {
        vm.startPrank(quant);
        vm.expectRevert(ManagerRegistry.WrongBond.selector);
        registry.register{value: BOND - 1}(keyA, staticPolicy, abi.encode(int24(600)), 1000);
        vm.expectRevert(CuratorAutopilot.FeeLocked.selector); // above the 20% ceiling
        registry.register{value: BOND}(keyA, staticPolicy, abi.encode(int24(600)), 2001);
        vm.stopPrank();

        registry.setPoolAllowed(keyA, false);
        vm.prank(quant);
        vm.expectRevert(ManagerRegistry.PoolNotAllowed.selector);
        registry.register{value: BOND}(keyA, staticPolicy, abi.encode(int24(600)), 1000);
        registry.setPoolAllowed(keyA, true);

        registry.setPermissionless(false);
        vm.prank(quant);
        vm.expectRevert(ManagerRegistry.ManagerNotAllowed.selector);
        registry.register{value: BOND}(keyA, staticPolicy, abi.encode(int24(600)), 1000);
        registry.setManagerAllowed(quant, true);
        _register(1000);

        // the vault itself now only takes listings from the registry
        vm.expectRevert();
        vault.createStrategy(keyA, staticPolicy, abi.encode(int24(600)), address(this));
    }

    function test_houseStrategiesNeedNoBond() public {
        uint256 id = registry.list(keyA, staticPolicy, abi.encode(int24(1200)), address(this), 0);
        assertEq(vault.getStrategy(id).curator, address(this));
        vm.prank(quant);
        vm.expectRevert();
        registry.list(keyA, staticPolicy, abi.encode(int24(1200)), quant, 0);
    }

    function test_feeIsFixedForGood() public {
        uint256 id = _register(1000);
        _open(id);
        vm.prank(address(registry));
        vm.expectRevert(CuratorAutopilot.FeeLocked.selector);
        autopilot.setPerfFee(id, 2000);
        vm.prank(quant);
        vm.expectRevert(CuratorAutopilot.NotVaultOwner.selector);
        autopilot.setPerfFee(id, 500);
        // and nobody but the autopilot can mint fee shares
        vm.prank(quant);
        vm.expectRevert(OmegaTypes.NotAutopilot.selector);
        vault.mintFee(id, 1);
    }

    // ------------------------------------------------------------------ bond

    function test_bondComesBackAfterTheExitDelay() public {
        uint256 id = _register(1000);
        vm.prank(alice);
        vm.expectRevert(ManagerRegistry.NotManager.selector);
        registry.requestExit(id);

        vm.startPrank(quant);
        vm.expectRevert(ManagerRegistry.ExitNotReady.selector);
        registry.withdrawBond(id);
        registry.requestExit(id);
        vm.expectRevert(ManagerRegistry.ExitNotReady.selector);
        registry.withdrawBond(id);
        _warp(7 days);
        uint256 before = quant.balance;
        registry.withdrawBond(id);
        assertEq(quant.balance, before + BOND);
        vm.expectRevert(ManagerRegistry.NothingBonded.selector);
        registry.withdrawBond(id);
        vm.stopPrank();
        // retiring ended the listing: no curator, off the leaderboard, slot free
        assertEq(vault.getStrategy(id).curator, address(0));
        assertEq(vault.allStrategies().length, 2);
        vm.prank(quant);
        vm.expectRevert(OmegaTypes.UnknownStrategy.selector);
        vault.deposit(id, 1 ether, 1 ether, 0);
    }

    function test_governanceCanSlashUntilTheBondIsOut() public {
        uint256 id = _register(1000);
        vm.prank(quant);
        registry.requestExit(id);
        _warp(3 days);
        vm.prank(quant);
        vm.expectRevert();
        registry.slash(id, BOND, quant); // not the manager's call
        registry.slash(id, 0.4 ether, treasury);
        assertEq(treasury.balance, 0.4 ether);
        _warp(4 days);
        uint256 before = quant.balance;
        vm.prank(quant);
        registry.withdrawBond(id);
        assertEq(quant.balance, before + 0.6 ether);
    }

    // ------------------------------------------------------------------ performance fee

    function test_feeIsAShareOfRealAlpha() public {
        uint256 id = _register(2000); // 20%
        _open(id);
        _deposit(bob, wide, 1000 ether);
        autopilot.checkpoint();
        uint256 quantShares = vault.balanceOf(quant, id);
        uint256 supplyBefore = vault.totalSupply(id);

        _interval(6); // fees, and the price back where it was: the strategy beat holding
        int64 gross = autopilot.getCheckpoint(id, 0).alphaE9;
        assertGt(gross, 0);
        uint256 minted = vault.balanceOf(quant, id) - quantShares;
        assertGt(minted, 0, "the curator was paid");
        // paid in shares worth 20% of the gain: minted / new supply = 0.2 * alpha / (1 + alpha)
        uint256 paidE18 = minted * 1e18 / (supplyBefore + minted);
        uint256 expectedE18 = uint256(uint64(gross)) * 1e9 * 2000 / 10_000 * 1e9 / (1e9 + uint256(uint64(gross)));
        assertApproxEqRel(paidE18, expectedE18, 1e12);
        // and LPs keep the other 80%: the net-of-fee index is up by 0.8 * alpha
        (uint128 index, uint128 high) = autopilot.performance(id);
        assertEq(index, high);
        assertApproxEqRel(uint256(index) - 1e18, uint256(uint64(gross)) * 1e9 * 8000 / 10_000, 1e12);
    }

    function test_noFeeForLosingToHoldingNorForWinningBackLostGround() public {
        uint256 id = _register(2000);
        _open(id);
        _deposit(bob, wide, 1000 ether);
        autopilot.checkpoint();
        _interval(4);
        uint256 afterFirst = vault.balanceOf(quant, id);
        (, uint128 mark) = autopilot.performance(id);

        // a one-way move: fees come in, but impermanent loss is bigger. Alpha is negative.
        _swap(keyA, true, 100 ether);
        _warp(1 hours);
        autopilot.checkpoint();
        assertLt(autopilot.getCheckpoint(id, 0).alphaE9, 0);
        assertEq(vault.balanceOf(quant, id), afterFirst, "no fee for losing to holding");
        (uint128 index, uint128 high) = autopilot.performance(id);
        assertLt(index, high);
        assertEq(high, mark, "the mark stays where it was");

        // a good interval that recovers only part of the lost ground earns nothing either
        _interval(2);
        assertGt(autopilot.getCheckpoint(id, 0).alphaE9, 0);
        (index, high) = autopilot.performance(id);
        assertLt(index, high);
        assertEq(vault.balanceOf(quant, id), afterFirst, "no fee twice for the same ground");
    }

    function test_noFeeStrategiesPayNothing() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        autopilot.checkpoint();
        uint256 supply = vault.totalSupply(tight);
        _interval(6);
        assertEq(vault.totalSupply(tight), supply);
    }

    /// Scorecards are net of fees: what an LP sees is what an LP got.
    function test_scorecardAlphaIsNetOfFees() public {
        uint256 id = _register(2000);
        _open(id);
        _deposit(bob, wide, 1000 ether);
        autopilot.checkpoint();
        uint256 aliceShares = vault.balanceOf(alice, id);
        (uint256 a0, uint256 a1) = lens.previewWithdraw(id, alice, aliceShares);
        _interval(6);
        _warp(7 days); // let her fees vest so the withdrawal preview is her true position
        (uint256 b0, uint256 b1) = lens.previewWithdraw(id, alice, aliceShares);
        // price is back at ~1, so value = amount0 + amount1
        uint256 realGainBps = ((b0 + b1) - (a0 + a1)) * 10_000 / (a0 + a1);
        Scorecard memory c = autopilot.scorecard(id);
        assertApproxEqAbs(uint256(c.alphaBps), realGainBps, 1, "reported alpha = what the LP actually gained");
    }

    // ------------------------------------------------------------------ untrusted rules

    function test_aRuleCannotMoveAStrategyAwayFromThePrice() public {
        FarAwayPolicy bad = new FarAwayPolicy();
        vm.prank(quant);
        vm.expectRevert(ManagerRegistry.PolicyNotAllowed.selector); // the public lists only with approved rules
        registry.register{value: BOND}(keyA, bad, "", 0);
        registry.setPolicyAllowed(address(bad), true); // suppose one slipped through review
        vm.prank(quant);
        uint256 id = registry.register{value: BOND}(keyA, bad, "", 0);
        _open(id);
        _deposit(bob, wide, 1000 ether);
        bad.arm();
        vm.prank(quant);
        vm.expectRevert(OmegaTypes.BadRange.selector);
        vault.rebalance(id);
    }
}
