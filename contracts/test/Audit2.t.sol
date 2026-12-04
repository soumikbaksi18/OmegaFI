// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";

import {OmegaFixture} from "./utils/OmegaFixture.sol";
import {OmegaTypes} from "../src/OmegaTypes.sol";
import {CuratorHook} from "../src/CuratorHook.sol";
import {CuratorAutopilot, Scorecard} from "../src/CuratorAutopilot.sol";
import {ManagerRegistry} from "../src/ManagerRegistry.sol";
import {IRangePolicy, RangeContext} from "../src/interfaces/IRangePolicy.sol";

/// A rule whose answer its owner can change at any moment.
contract SettablePolicy is IRangePolicy {
    int24 public lower;
    int24 public upper;

    constructor(int24 l, int24 u) {
        (lower, upper) = (l, u);
    }

    function set(int24 l, int24 u) external {
        (lower, upper) = (l, u);
    }

    function computeRange(RangeContext calldata, bytes calldata) external view returns (int24, int24) {
        return (lower, upper);
    }

    function name() external pure returns (string memory) {
        return "Settable";
    }
}

/// Regression tests for the second independent review. Each test replays the attack that worked before the fix
/// and checks that it no longer does.
contract Audit2Test is OmegaFixture {
    ManagerRegistry registry;
    PoolKey keyB; // same pair, 0.05%, spacing 10
    address quant = makeAddr("quant");
    address carol = makeAddr("carol");
    uint128 constant BOND = 1 ether;

    function setUp() public {
        _deployOmega();
        registry = new ManagerRegistry(autopilot, address(this), BOND);
        vault.transferOwnership(address(registry));
        keyB = PoolKey(currency0, currency1, 500, 10, IHooks(hook));
        registry.setPoolAllowed(keyA, true);
        registry.setPoolAllowed(keyB, true);
        registry.setPermissionless(true);
        registry.setPolicyAllowed(address(staticPolicy), true);
        _fund(quant);
        _fund(carol);
        vm.deal(quant, 100 ether);
        vm.deal(carol, 100 ether);
    }

    function _bal(address who) internal view returns (uint256 b0, uint256 b1) {
        b0 = MockERC20(Currency.unwrap(currency0)).balanceOf(who);
        b1 = MockERC20(Currency.unwrap(currency1)).balanceOf(who);
    }

    /// token0 + token1 held by `who`; with the real price at 1.0 this is their wealth
    function _wealth(address who) internal view returns (uint256) {
        (uint256 b0, uint256 b1) = _bal(who);
        return b0 + b1;
    }

    // ------------------------------------------------------------------ A2-1 (high)
    // A sleeve (or any migration) between two pools was priced at the destination pool's own price only. A second
    // pool of the same pair that someone initialised at a different price turned that into a transfer of LP funds
    // to whoever owned the target strategy (7.9% of a deposit in the original test). Now the two pools' TWAPs
    // must agree before any value moves between them.

    function test_A2_1_noValueMovesBetweenPoolsThatDisagreeOnThePrice() public {
        // pool B opens with token0 "worth" ~10x what pool A says
        poolManager.initialize(keyB, TickMath.getSqrtPriceAtTick(23_000));
        uint256 scout = registry.list(keyA, staticPolicy, abi.encode(int24(1200)), address(this), 0);
        vault.setSleeveTerms(scout, 2000, 3 days, 300);
        uint256 trap = registry.list(keyB, staticPolicy, abi.encode(int24(600)), address(this), 0);
        _deposit(alice, scout, 500 ether);
        _deposit(bob, trap, 100 ether);
        _warp(1 hours);

        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.PriceGuard.selector, int24(0), int24(23_000)));
        vault.deploySleeve(scout, trap, 2000);

        // the same goes for an LP's own migration, in either direction
        uint256 shares = vault.balanceOf(alice, scout);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.PriceGuard.selector, int24(0), int24(23_000)));
        vault.migrate(scout, trap, shares, 0);
        shares = vault.balanceOf(bob, trap);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.PriceGuard.selector, int24(23_000), int24(0)));
        vault.migrate(trap, scout, shares, 0);
    }

    // ------------------------------------------------------------------ A2-2 (medium)
    // The margin rule that stops a signer flipping a strategy between lopsided ranges applied to signed ranges
    // only. A rule contract with a settable answer got round both that and the upgrade timelock. Now every
    // range passes the same rule, and the public can only list with rule contracts governance has approved.

    function test_A2_2_aSettableRuleIsBoundByTheSameRangeRule() public {
        SettablePolicy sneaky = new SettablePolicy(-600, 600);
        vm.prank(quant);
        vm.expectRevert(ManagerRegistry.PolicyNotAllowed.selector);
        registry.register{value: BOND}(keyA, sneaky, "", 0);

        // suppose one were approved anyway
        registry.setPolicyAllowed(address(sneaky), true);
        vm.prank(quant);
        uint256 id = registry.register{value: BOND}(keyA, sneaky, "", 0);
        vm.prank(quant);
        vault.deposit(id, 1 ether, 1 ether, 0);
        _deposit(alice, id, 100 ether);
        _deposit(bob, wide, 1000 ether);

        sneaky.set(0, 6000); // all token0
        vm.prank(quant);
        vm.expectRevert(OmegaTypes.BadRange.selector);
        vault.rebalance(id);
        sneaky.set(-6000, 60); // all token1
        vm.prank(quant);
        vm.expectRevert(OmegaTypes.BadRange.selector);
        vault.rebalance(id);
        sneaky.set(-120, 6000); // holds the TWAP, but hangs off one side of it
        vm.prank(quant);
        vm.expectRevert(OmegaTypes.BadRange.selector);
        vault.rebalance(id);

        // and a rule that starts out lopsided cannot be listed at all
        SettablePolicy lopsided = new SettablePolicy(0, 6000);
        registry.setPolicyAllowed(address(lopsided), true);
        vm.prank(quant);
        vm.expectRevert(OmegaTypes.BadRange.selector);
        registry.register{value: BOND}(keyA, lopsided, "", 0);
    }

    // ------------------------------------------------------------------ A2-3 (medium)
    // A checkpoint taken while spot was pushed away from the TWAP was recorded as unpriced, and the intervals on
    // either side of it dropped out of the performance index. A curator could erase a losing interval that way
    // and then be paid for "new" ground. Now performance is always measured from the last priced snapshot.

    function test_A2_3_aPushedCheckpointCannotEraseALoss() public {
        uint256 id = registry.list(keyA, staticPolicy, abi.encode(int24(600)), quant, 2000);
        vm.prank(quant);
        vault.deposit(id, 1 ether, 1 ether, 0);
        _deposit(alice, id, 100 ether);
        _deposit(bob, wide, 1000 ether);
        autopilot.checkpoint();

        // a good interval: fees, price back where it was. The curator is paid, the mark moves up.
        for (uint256 i; i < 4; ++i) {
            _swap(keyA, true, 3 ether);
            _swap(keyA, false, 3 ether);
        }
        _warp(1 hours);
        autopilot.checkpoint();
        uint256 paid = vault.balanceOf(quant, id);
        (, uint128 mark) = autopilot.performance(id);
        assertGt(mark, 1e18);

        // a losing interval: a one-way move, impermanent loss beats the fees
        _swap(keyA, true, 100 ether);
        _warp(1 hours);
        // the curator pushes spot away, has the checkpoint taken, and puts the price back
        _swap(keyA, true, 60 ether);
        autopilot.checkpoint();
        _swap(keyA, false, 60 ether);
        assertFalse(autopilot.getCheckpoint(id, 0).priced, "that checkpoint is unpriced, as intended");

        // then an ordinary good interval
        for (uint256 i; i < 4; ++i) {
            _swap(keyA, true, 3 ether);
            _swap(keyA, false, 3 ether);
        }
        _warp(1 hours);
        autopilot.checkpoint();
        assertTrue(autopilot.getCheckpoint(id, 0).priced);

        (uint128 index, uint128 high) = autopilot.performance(id);
        assertLt(index, high, "the loss is in the index all the same");
        assertEq(high, mark);
        assertEq(vault.balanceOf(quant, id), paid, "and nothing is paid until it is made good");
    }

    // ------------------------------------------------------------------ A2-4 (medium)
    // The sleeve's stop-loss compared its value with what first went into it, ignoring deposits and withdrawals
    // since. A 9% holder leaving made a healthy sleeve look 9% down (anyone could then recall it), and a deposit
    // made a losing one look fine. The basis now grows and shrinks with the sleeve.

    function _scoutWithSleeveOut() internal returns (uint256 scout, uint256 fast) {
        poolManager.initialize(keyB, Constants.SQRT_PRICE_1_1);
        scout = registry.list(keyA, staticPolicy, abi.encode(int24(1200)), address(this), 0);
        vault.setSleeveTerms(scout, 2000, 3 days, 300);
        fast = registry.list(keyB, staticPolicy, abi.encode(int24(600)), address(this), 0);
        _deposit(alice, scout, 100 ether);
        _deposit(carol, scout, 10 ether);
        _deposit(bob, fast, 500 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        vault.deploySleeve(scout, fast, 2000);
    }

    function test_A2_4_stopLossFollowsTheSleevesSize() public {
        (uint256 scout,) = _scoutWithSleeveOut();
        (, uint256 shares0, uint256 basis0,,,,) = vault.sleeves(scout);

        // a 9% holder leaves: the sleeve is smaller, and so is what it is measured against
        uint256 carolShares = vault.balanceOf(carol, scout);
        vm.prank(carol);
        vault.withdraw(scout, carolShares, 0, 0, carol);
        (, uint256 shares1, uint256 basis1,,,,) = vault.sleeves(scout);
        assertLt(shares1, shares0);
        assertApproxEqRel(basis1 * 1e18 / shares1, basis0 * 1e18 / shares0, 1e12, "same basis per sleeve share");
        vm.prank(carol);
        vm.expectRevert(OmegaTypes.NotCurator.selector); // nothing was lost, so a stranger cannot recall it
        vault.recallSleeve(scout);

        // a deposit: bigger sleeve, bigger basis, so a loss could not be hidden behind it
        _deposit(carol, scout, 50 ether);
        (, uint256 shares2, uint256 basis2,,,,) = vault.sleeves(scout);
        assertGt(shares2, shares1);
        assertApproxEqRel(basis2 * 1e18 / shares2, basis0 * 1e18 / shares0, 1e12);
        assertApproxEqRel(vault.sleeveValue(scout), basis2, 5e15, "value and basis still agree");
    }

    // ------------------------------------------------------------------ A2-5 (medium)
    // Strategy slots were permanent while the bond was refundable: fill a pool's slots, retire, take the bonds
    // back, and nobody could ever list there again. Retiring now delists the strategy and frees its slot.

    function test_A2_5_retiringFreesTheSlot() public {
        uint256 listed = vault.allStrategies().length;
        uint256[] memory ids = new uint256[](6);
        vm.startPrank(quant);
        for (uint256 i; i < 6; ++i) {
            ids[i] = registry.register{value: BOND}(keyA, staticPolicy, abi.encode(int24(600)), 0);
            registry.requestExit(ids[i]);
        }
        vm.expectRevert(CuratorHook.TooManyStrategies.selector); // pool A is full: 2 house strategies + 6
        registry.register{value: BOND}(keyA, staticPolicy, abi.encode(int24(600)), 0);

        _warp(7 days);
        for (uint256 i; i < 6; ++i) {
            registry.withdrawBond(ids[i]);
        }
        assertEq(vault.allStrategies().length, listed, "all six slots are free again");
        assertEq(hook.poolStrategies(keyA.toId()).length, 2);
        uint256 id = registry.register{value: BOND}(keyA, staticPolicy, abi.encode(int24(600)), 0);
        vm.stopPrank();
        assertEq(vault.getStrategy(id).curator, quant);
        // and a retired manager has no powers left over the old strategy
        assertEq(vault.getStrategy(ids[0]).curator, address(0));
        vm.prank(quant);
        vm.expectRevert(OmegaTypes.NotCurator.selector);
        vault.setSleeveTerms(ids[0], 1000, 1 days, 100);
    }

    /// A delisted strategy takes no new money, and whoever is still in it can leave.
    function test_A2_5_delistedStrategyCanOnlyBeLeft() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 100 ether);
        registry.delist(tight);
        assertEq(vault.allStrategies().length, 1);

        vm.prank(bob);
        vm.expectRevert(OmegaTypes.UnknownStrategy.selector);
        vault.deposit(tight, 1 ether, 1 ether, 0);
        uint256 bobShares = vault.balanceOf(bob, wide);
        vm.prank(bob);
        vm.expectRevert(OmegaTypes.UnknownStrategy.selector);
        vault.migrate(wide, tight, bobShares, 0);

        uint256 shares = vault.balanceOf(alice, tight);
        vm.prank(alice);
        vault.migrate(tight, wide, shares / 2, 1);
        vm.prank(alice);
        (uint256 out0, uint256 out1) = vault.withdraw(tight, shares - shares / 2, 0, 0, alice);
        assertGt(out0 + out1, 90 ether);
    }

    // ------------------------------------------------------------------ A2-6 (low/medium)
    // A sleeve could enter another strategy, collect a block's worth of fees and leave, with none of the vesting
    // an ordinary LP is held to. A manager can now recall a sleeve only after it has been out for one cooldown.

    function test_A2_6_sleeveCannotHitAndRun() public {
        (uint256 scout,) = _scoutWithSleeveOut();
        vm.expectRevert(OmegaTypes.NotCurator.selector);
        vault.recallSleeve(scout); // same block
        _warp(3 hours);
        vm.expectRevert(OmegaTypes.NotCurator.selector);
        vault.recallSleeve(scout);
        _warp(1 hours);
        vault.recallSleeve(scout);
    }
}
