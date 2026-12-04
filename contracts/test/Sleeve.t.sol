// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

import {OmegaFixture} from "./utils/OmegaFixture.sol";
import {OmegaTypes} from "../src/OmegaTypes.sol";
import {CuratorAutopilot, Scorecard} from "../src/CuratorAutopilot.sol";

/// The Scout sleeve: a strategy that said so up front may place part of its funds in another strategy of the
/// same pair (here: the 0.05% pool) and bring it back.
contract SleeveTest is OmegaFixture {
    PoolKey keyB; // 0.05%, spacing 10
    uint256 scout; // pool A, sleeve allowed: up to 20%, 3 days, 3% stop
    uint256 fast; // pool B: where the sleeve goes
    uint256 fast2; // pool B: another one
    address carol = makeAddr("carol");
    uint256 agentPk = 0xA11CE;
    bytes32 constant ERC20_TRANSFER = keccak256("Transfer(address,address,uint256)");

    function setUp() public {
        _deployOmega();
        _fund(carol);
        keyB = PoolKey(currency0, currency1, 500, 10, IHooks(hook));
        poolManager.initialize(keyB, Constants.SQRT_PRICE_1_1);
        scout = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(1200)), address(this));
        fast = vault.createStrategy(keyB, staticPolicy, abi.encode(int24(600)), address(this));
        fast2 = vault.createStrategy(keyB, staticPolicy, abi.encode(int24(1200)), address(this));
        vault.setSleeveTerms(scout, 2000, 3 days, 300);
        autopilot.setSigner(scout, vm.addr(agentPk));

        _deposit(alice, scout, 100 ether);
        _deposit(bob, fast, 500 ether);
        _deposit(bob, fast2, 500 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
    }

    function _value(uint256 id) internal view returns (uint256) {
        return autopilot.scorecard(id).tvl1;
    }

    function _swapB(bool zeroForOne, uint256 amountIn) internal {
        _swap(keyB, zeroForOne, amountIn);
    }

    function _held() internal view returns (uint256 target, uint256 shares) {
        (target, shares,,,,,) = vault.sleeves(scout);
    }

    // ------------------------------------------------------------------ terms

    function test_termsAreSetOnceBeforeAnyoneJoins() public {
        vm.expectRevert(OmegaTypes.SleeveNotAllowed.selector); // scout already has LPs
        vault.setSleeveTerms(scout, 1000, 1 days, 100);

        uint256 fresh = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(600)), address(this));
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.NotCurator.selector);
        vault.setSleeveTerms(fresh, 1000, 1 days, 100);
        vm.expectRevert(OmegaTypes.SleeveNotAllowed.selector); // above the 20% ceiling
        vault.setSleeveTerms(fresh, 2001, 1 days, 100);
        vault.setSleeveTerms(fresh, 1500, 1 days, 100);
        assertEq(lens.strategy(fresh).sleeveLimitBps, 1500);
    }

    function test_onlyStrategiesThatOptedInCanUseASleeve() public {
        vm.expectRevert(OmegaTypes.SleeveNotAllowed.selector); // `tight` never set terms: limit 0
        vault.deploySleeve(tight, fast, 1000);
        vm.expectRevert(OmegaTypes.SleeveNotAllowed.selector); // more than scout's own limit
        vault.deploySleeve(scout, fast, 2001);
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.NotCurator.selector);
        vault.deploySleeve(scout, fast, 1000);
    }

    // ------------------------------------------------------------------ out and back

    function test_sleeveGoesOutWithoutMovingAToken() public {
        uint256 before = _value(scout);
        uint128 liqBefore = vault.getStrategy(scout).liquidity;
        vm.recordLogs();
        vault.deploySleeve(scout, fast, 2000);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != ERC20_TRANSFER, "ERC-20 moved");
        }
        (uint256 target, uint256 shares) = _held();
        assertEq(target, fast);
        assertGt(shares, 0);
        assertEq(vault.balanceOf(address(vault), fast), shares, "the vault holds the target's shares for scout");
        assertApproxEqRel(vault.getStrategy(scout).liquidity, uint256(liqBefore) * 80 / 100, 1e12);
        assertApproxEqRel(vault.sleeveValue(scout), before * 20 / 100, 0.01e18);
        assertApproxEqRel(_value(scout), before, 1e15, "the strategy is worth what it was");
        assertEq(lens.strategy(scout).sleeveTarget, fast);
        assertEq(vault.heldBy(fast), 1);
    }

    function test_noNesting() public {
        uint256 other = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(600)), address(this));
        vault.setSleeveTerms(other, 2000, 3 days, 300);
        _deposit(carol, other, 100 ether);

        vault.deploySleeve(scout, fast, 1000);
        vm.expectRevert(OmegaTypes.SleeveNotAllowed.selector); // already out
        vault.deploySleeve(scout, fast2, 1000);
        vm.expectRevert(OmegaTypes.SleeveNotAllowed.selector); // a strategy holding a sleeve cannot be a target
        vault.deploySleeve(other, scout, 1000);

        vault.deploySleeve(other, fast, 1000); // two strategies may share a target
        assertEq(vault.heldBy(fast), 2);
        vm.expectRevert(OmegaTypes.SleeveNotAllowed.selector); // itself
        vault.deploySleeve(other, other, 1000);
    }

    function test_recallBringsItHome() public {
        uint256 before = _value(scout);
        vault.deploySleeve(scout, fast, 2000);
        uint256 fastSupply = vault.totalSupply(fast);
        vm.expectRevert(OmegaTypes.NotCurator.selector); // not within one cooldown of going out
        vault.recallSleeve(scout);
        _warp(4 hours);
        vault.recallSleeve(scout);
        (, uint256 shares) = _held();
        assertEq(shares, 0);
        assertEq(vault.balanceOf(address(vault), fast), 0);
        assertEq(vault.heldBy(fast), 0);
        assertLt(vault.totalSupply(fast), fastSupply);
        assertApproxEqRel(_value(scout), before, 2e15, "out and back costs at most the fees on the mismatched part");
        assertLe(_value(scout), before + 1e6, "and never creates value");
        vm.expectRevert(OmegaTypes.NoSleeve.selector);
        vault.recallSleeve(scout);
    }

    function test_anyoneCanRecallAfterTheTimeLimit() public {
        vault.deploySleeve(scout, fast, 2000);
        vm.prank(carol);
        vm.expectRevert(OmegaTypes.NotCurator.selector);
        vault.recallSleeve(scout);
        _warp(3 days);
        vm.prank(carol);
        vault.recallSleeve(scout);
        (, uint256 shares) = _held();
        assertEq(shares, 0);
    }

    function test_anyoneCanRecallAtTheLossLimit() public {
        vault.deploySleeve(scout, fast, 2000);
        (,, uint256 basis,,,,) = vault.sleeves(scout);
        // token0 falls ~10% in both pools; the sleeve, valued in token1, is down more than its 3% stop
        _swap(keyA, true, 250 ether);
        _swapB(true, 930 ether);
        _warp(31 minutes);
        assertLt(vault.sleeveValue(scout) * 10_000, basis * 9700);
        vm.prank(carol);
        vault.recallSleeve(scout);
        (, uint256 shares) = _held();
        assertEq(shares, 0);
    }

    function test_sleeveCannotChurn() public {
        vault.deploySleeve(scout, fast, 2000);
        vm.expectRevert(OmegaTypes.NotCurator.selector); // in and straight out again: no
        vault.recallSleeve(scout);
        _warp(2 hours);
        vm.expectRevert(OmegaTypes.NotCurator.selector);
        vault.recallSleeve(scout);
        _warp(2 hours);
        vault.recallSleeve(scout); // one cooldown after it went out
        vault.deploySleeve(scout, fast2, 2000);
        vm.expectRevert(OmegaTypes.NotCurator.selector);
        vault.recallSleeve(scout);
    }

    // ------------------------------------------------------------------ what it is for

    function test_sleeveEarnsTheOtherPoolsFees() public {
        vault.deploySleeve(scout, fast, 2000);
        uint256 before = _value(scout);
        for (uint256 i; i < 10; ++i) {
            _swapB(true, 20 ether);
            _swapB(false, 20 ether);
        } // volume in pool B only
        assertGt(_value(scout), before, "fees from the other fee tier reach scout's holders");
        // and they are still there once it is home
        _warp(4 hours);
        vault.recallSleeve(scout);
        assertGt(_value(scout), before);
    }

    // ------------------------------------------------------------------ LPs come and go while it is out

    function test_depositWhileSleeveIsOutIsFair() public {
        vault.deploySleeve(scout, fast, 2000);
        uint256 aliceShares = vault.balanceOf(alice, scout);
        (uint256 a0, uint256 a1) = lens.previewWithdraw(scout, alice, aliceShares);
        (, uint256 heldBefore) = _held();

        uint256 c0 = MockERC20(Currency.unwrap(currency0)).balanceOf(carol);
        uint256 c1 = MockERC20(Currency.unwrap(currency1)).balanceOf(carol);
        vm.prank(carol);
        (uint256 qShares, uint256 q0, uint256 q1) = lens.previewDeposit(scout, 50 ether, 50 ether);
        vm.prank(carol);
        (uint256 shares, uint256 p0, uint256 p1) = vault.deposit(scout, 50 ether, 50 ether, qShares);
        assertEq(shares, qShares);
        assertEq(p0, q0);
        assertEq(p1, q1);
        (, uint256 heldAfter) = _held();
        assertApproxEqRel(heldAfter - heldBefore, heldBefore * shares / (vault.totalSupply(scout) - shares), 1e12);

        // alice is exactly as well off as before
        (uint256 b0, uint256 b1) = lens.previewWithdraw(scout, alice, aliceShares);
        assertGe(b0, a0);
        assertGe(b1, a1);
        assertApproxEqRel(b0 + b1, a0 + a1, 1e12);

        // and carol, leaving at once, gets back what she paid (to rounding), never more
        vm.prank(carol);
        vault.withdraw(scout, shares, 0, 0, carol);
        uint256 back = MockERC20(Currency.unwrap(currency0)).balanceOf(carol)
            + MockERC20(Currency.unwrap(currency1)).balanceOf(carol);
        assertLe(back, c0 + c1);
        assertApproxEqRel(back, c0 + c1, 1e12);
    }

    function test_withdrawTakesYourPartOfTheSleeveToo() public {
        vault.deploySleeve(scout, fast, 2000);
        uint256 worth = _value(scout);
        uint256 shares = vault.balanceOf(alice, scout);
        (, uint256 heldBefore) = _held();
        uint256 a = MockERC20(Currency.unwrap(currency0)).balanceOf(alice)
            + MockERC20(Currency.unwrap(currency1)).balanceOf(alice);
        vm.prank(alice);
        vault.withdraw(scout, shares / 2, 0, 0, alice);
        uint256 got = MockERC20(Currency.unwrap(currency0)).balanceOf(alice)
            + MockERC20(Currency.unwrap(currency1)).balanceOf(alice) - a;
        // price ~1: half her shares are worth half the strategy (she holds all but the seed and dead shares)
        assertApproxEqRel(got, worth / 2, 0.02e18);
        (, uint256 heldAfter) = _held();
        assertApproxEqRel(heldAfter, heldBefore * (vault.totalSupply(scout)) / (vault.totalSupply(scout) + shares / 2), 1e12);
    }

    /// Withdrawals are never blocked, whatever the other pool's price is doing.
    function test_withdrawWorksWhileTheSleevePoolIsUnsettled() public {
        vault.deploySleeve(scout, fast, 2000);
        _swapB(true, 200 ether); // pool B far from its TWAP
        assertFalse(lens.market(keyB.toId()).withinGuard);
        uint256 shares = vault.balanceOf(alice, scout);
        vm.prank(alice);
        vault.withdraw(scout, shares, 0, 0, alice);
        assertEq(vault.balanceOf(alice, scout), 0);
        // while the sleeve itself stays put until prices settle
        vm.expectRevert();
        vault.recallSleeve(scout);
    }

    function test_migratingOutAndInWithASleeveConservesValue() public {
        vault.deploySleeve(scout, fast, 2000);
        _deposit(carol, tight, 100 ether);

        // out of scout: alice's part of the sleeve comes along
        uint256 shares = vault.balanceOf(alice, scout);
        uint256 worth = _value(scout) * shares / vault.totalSupply(scout);
        uint256 quote = lens.previewMigrate(alice, scout, tight, shares / 2);
        vm.prank(alice);
        uint256 got = vault.migrate(scout, tight, shares / 2, quote);
        assertEq(got, quote);
        uint256 moved = _value(tight) * got / vault.totalSupply(tight);
        assertApproxEqRel(moved, worth / 2, 3e15);
        assertLe(moved, worth / 2 + 1e6);

        // into scout: the sleeve counts towards what scout's shares are worth, so the newcomer is not overpaid
        uint256 perShareBefore = _value(scout) * 1e18 / vault.totalSupply(scout);
        uint256 carolShares = vault.balanceOf(carol, tight);
        vm.prank(carol);
        vault.migrate(tight, scout, carolShares, 1);
        uint256 perShareAfter = _value(scout) * 1e18 / vault.totalSupply(scout);
        assertGe(perShareAfter + 1e6, perShareBefore, "existing holders are not diluted");
    }

    function testFuzz_depositWithdrawWithSleeveNeverExtracts(uint256 cap0, uint256 cap1, uint256 fraction) public {
        vault.deploySleeve(scout, fast, 2000);
        cap0 = bound(cap0, 1e9, 200 ether);
        cap1 = bound(cap1, 1e9, 200 ether);
        fraction = bound(fraction, 1, 100);
        uint256 aliceShares = vault.balanceOf(alice, scout);
        (uint256 a0, uint256 a1) = lens.previewWithdraw(scout, alice, aliceShares);
        vm.startPrank(carol);
        try vault.deposit(scout, cap0, cap1, 0) returns (uint256 shares, uint256 p0, uint256 p1) {
            uint256 part = shares * fraction / 100;
            if (part > 0) {
                (uint256 o0, uint256 o1) = vault.withdraw(scout, part, 0, 0, carol);
                assertLe(o0, p0);
                assertLe(o1, p1);
            }
        } catch {}
        vm.stopPrank();
        (uint256 b0, uint256 b1) = lens.previewWithdraw(scout, alice, aliceShares);
        assertGe(b0, a0, "an existing holder lost token0");
        assertGe(b1, a1, "an existing holder lost token1");
    }

    // ------------------------------------------------------------------ signed by the manager

    function _signSleeve(uint256 target, uint256 bps, uint64 deadline) internal view returns (bytes memory) {
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(autopilot.sleeveHash(scout, target, bps, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentPk, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_signerRunsTheSleeveThroughTheAutopilot() public {
        uint64 deadline = uint64(vm.getBlockTimestamp() + 6 hours);
        bytes memory sig = _signSleeve(fast, 1500, deadline);
        vm.prank(carol); // any relayer
        autopilot.sleeveWithSignal(scout, fast, 1500, deadline, sig);
        (uint256 target, uint256 shares) = _held();
        assertEq(target, fast);
        assertGt(shares, 0);

        vm.expectRevert(CuratorAutopilot.BadSignature.selector); // no replay
        autopilot.sleeveWithSignal(scout, fast, 1500, deadline, sig);
        // a signature for one instruction cannot be used for another
        sig = _signSleeve(fast, 0, deadline);
        vm.expectRevert(CuratorAutopilot.BadSignature.selector);
        autopilot.sleeveWithSignal(scout, fast2, 0, deadline, sig);
        _warp(4 hours);
        autopilot.sleeveWithSignal(scout, fast, 0, deadline, sig); // recall
        (, shares) = _held();
        assertEq(shares, 0);
    }

    function test_scorecardCountsTheSleeve() public {
        Scorecard memory before = autopilot.scorecard(scout);
        vault.deploySleeve(scout, fast, 2000);
        Scorecard memory out = autopilot.scorecard(scout);
        assertApproxEqRel(out.tvl1, before.tvl1, 1e15);
        assertApproxEqRel(out.sharePrice1e18, before.sharePrice1e18, 1e15);
    }
}
