// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {console2} from "forge-std/console2.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

import {BaseTest} from "./utils/BaseTest.sol";
import {EasyPosm} from "./utils/libraries/EasyPosm.sol";

import {CuratorHook} from "../src/CuratorHook.sol";
import {CuratorAutopilot, Scorecard} from "../src/CuratorAutopilot.sol";
import {IRangePolicy} from "../src/interfaces/IRangePolicy.sol";
import {StaticWidthPolicy} from "../src/policies/StaticWidthPolicy.sol";
import {FullRangePolicy} from "../src/policies/FullRangePolicy.sol";
import {VolatilityPolicy} from "../src/policies/VolatilityPolicy.sol";

/// Tries to add liquidity to a CuratorHook pool directly, bypassing the strategies.
contract OutsiderLP {
    IPoolManager immutable pm;
    PoolKey key;

    constructor(IPoolManager _pm, PoolKey memory _key) {
        pm = _pm;
        key = _key;
    }

    function add() external {
        pm.unlock("");
    }

    function unlockCallback(bytes calldata) external returns (bytes memory) {
        pm.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1e18, 0), "");
        return "";
    }
}

contract CuratorHookTest is BaseTest {
    using EasyPosm for *;
    using StateLibrary for *;

    CuratorHook hook;
    CuratorAutopilot autopilot;
    StaticWidthPolicy staticPolicy;
    FullRangePolicy fullRange;
    VolatilityPolicy volPolicy;

    Currency currency0;
    Currency currency1;
    PoolKey keyA; // 0.30%, spacing 60: Wide + Tight
    PoolKey keyB; // 0.05%, spacing 10: Full range
    uint256 wide;
    uint256 tight;
    uint256 full;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint256 agentPk = 0xA11CE;
    address agent;

    bytes32 constant ERC20_TRANSFER = keccak256("Transfer(address,address,uint256)");
    uint32 constant ALL = type(uint32).max; // auto-follow: every strategy is an acceptable destination

    function setUp() public {
        deployArtifactsAndLabel();
        (currency0, currency1) = deployCurrencyPair();

        address flags = address(
            uint160(Hooks.AFTER_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.AFTER_SWAP_FLAG)
                ^ (0x4444 << 144)
        );
        deployCodeTo("CuratorHook.sol:CuratorHook", abi.encode(poolManager, address(this)), flags);
        hook = CuratorHook(flags);
        autopilot = new CuratorAutopilot(hook, 1 hours, 2 days);
        hook.setAutopilot(address(autopilot));

        staticPolicy = new StaticWidthPolicy();
        fullRange = new FullRangePolicy();
        volPolicy = new VolatilityPolicy();
        autopilot.setPolicyAllowed(staticPolicy, true);
        autopilot.setPolicyAllowed(fullRange, true);
        autopilot.setPolicyAllowed(volPolicy, true);

        keyA = PoolKey(currency0, currency1, 3000, 60, IHooks(hook));
        keyB = PoolKey(currency0, currency1, 500, 10, IHooks(hook));
        poolManager.initialize(keyA, Constants.SQRT_PRICE_1_1);
        poolManager.initialize(keyB, Constants.SQRT_PRICE_1_1);

        wide = hook.createStrategy(keyA, staticPolicy, abi.encode(int24(6000)), address(this));
        tight = hook.createStrategy(keyA, staticPolicy, abi.encode(int24(600)), address(this));
        full = hook.createStrategy(keyB, fullRange, "", address(this));
        autopilot.checkpointAll(); // keepers do this on a timer in production

        agent = vm.addr(agentPk);
        _fund(alice);
        _fund(bob);
        _fund(address(this));
    }

    // ------------------------------------------------------------------ helpers

    function _fund(address who) internal {
        MockERC20(Currency.unwrap(currency0)).mint(who, 1_000_000 ether);
        MockERC20(Currency.unwrap(currency1)).mint(who, 1_000_000 ether);
        vm.startPrank(who);
        MockERC20(Currency.unwrap(currency0)).approve(address(hook), type(uint256).max);
        MockERC20(Currency.unwrap(currency1)).approve(address(hook), type(uint256).max);
        vm.stopPrank();
    }

    function _deposit(address who, uint256 id, uint256 amount) internal returns (uint256 shares) {
        vm.prank(who);
        (shares,,) = hook.deposit(id, amount, amount, 0);
    }

    function _swap(PoolKey memory key, bool zeroForOne, uint256 amountIn) internal {
        swapRouter.swapExactTokensForTokens({
            amountIn: amountIn,
            amountOutMin: 0,
            zeroForOne: zeroForOne,
            poolKey: key,
            hookData: "",
            receiver: address(this),
            deadline: type(uint256).max // via_ir may cache block.timestamp across vm.warp
        });
    }

    /// Move the clock forward. Always use this instead of `vm.warp(block.timestamp + dt)`: under via_ir
    /// `block.timestamp` is read once per function, so repeated warps written that way land on the same instant.
    function _skip(uint256 dt) internal {
        vm.warp(vm.getBlockTimestamp() + dt);
    }

    /// Back-and-forth volume that keeps the price roughly where it is.
    function _churn(PoolKey memory key, uint256 rounds, uint256 amountIn) internal {
        for (uint256 i; i < rounds; ++i) {
            _swap(key, true, amountIn);
            _skip(5 minutes);
            _swap(key, false, amountIn);
            _skip(5 minutes);
        }
    }

    function _tick(PoolKey memory key) internal view returns (int24 tick) {
        (, tick,,) = poolManager.getSlot0(key.toId());
    }

    function _valueOf(address who, uint256 id) internal view returns (uint256) {
        Scorecard memory c = autopilot.scorecard(id);
        return hook.balanceOf(who, id) * c.sharePrice1e18 / 1e18;
    }

    function _bal(Currency c, address who) internal view returns (uint256) {
        return MockERC20(Currency.unwrap(c)).balanceOf(who);
    }

    // ------------------------------------------------------------------ setup / permissions

    function test_strategiesListedWithPolicyRanges() public view {
        CuratorHook.Strategy memory w = hook.getStrategy(wide);
        CuratorHook.Strategy memory t = hook.getStrategy(tight);
        assertEq(w.tickLower, -6000);
        assertEq(w.tickUpper, 6060);
        assertEq(t.tickLower, -600);
        assertEq(t.tickUpper, 660);
        assertEq(hook.allStrategies().length, 3);
    }

    function test_outsidersCannotAddLiquidity() public {
        OutsiderLP lp = new OutsiderLP(poolManager, keyA);
        vm.expectRevert(); // PoolManager wraps the hook's OnlyHookLiquidity revert
        lp.add();
    }

    function test_onlyAutopilotEntryPoints() public {
        vm.expectRevert(CuratorHook.NotAutopilot.selector);
        hook.rebalanceTo(tight, -120, 120);
        vm.expectRevert(CuratorHook.NotAutopilot.selector);
        hook.migrateFor(alice, wide, tight, 1, 0);
        vm.expectRevert(CuratorHook.AutopilotAlreadySet.selector);
        hook.setAutopilot(address(1));
    }

    // ------------------------------------------------------------------ deposit / withdraw

    function test_firstDepositMintsDeadShares() public {
        uint256 shares = _deposit(alice, tight, 100 ether);
        assertGt(shares, 0);
        assertEq(hook.balanceOf(address(0xdEaD), tight), hook.MIN_SHARES());
        assertEq(hook.totalSupply(tight), shares + hook.MIN_SHARES());
        assertGt(hook.getStrategy(tight).liquidity, 0);
    }

    function test_depositWithdrawRoundTrip() public {
        uint256 b0 = _bal(currency0, alice);
        uint256 b1 = _bal(currency1, alice);
        uint256 shares = _deposit(alice, wide, 100 ether);
        assertLt(_bal(currency0, alice), b0);

        vm.prank(alice);
        hook.withdraw(wide, shares, 0, 0, alice);
        assertEq(hook.balanceOf(alice, wide), 0);
        // only the dead-share sliver and rounding stay behind
        assertApproxEqRel(_bal(currency0, alice), b0, 1e12);
        assertApproxEqRel(_bal(currency1, alice), b1, 1e12);
        assertLe(_bal(currency0, alice), b0);
        assertLe(_bal(currency1, alice), b1);
    }

    function test_secondDepositorPaysFairShare() public {
        _deposit(alice, wide, 100 ether);
        _churn(keyA, 5, 2 ether); // fees accrue, price wanders
        uint256 b0 = _bal(currency0, bob);
        uint256 b1 = _bal(currency1, bob);
        uint256 shares = _deposit(bob, wide, 50 ether);
        vm.prank(bob);
        hook.withdraw(wide, shares, 0, 0, bob);
        // in-and-out immediately can't extract value from alice
        assertLe(_bal(currency0, bob) + _bal(currency1, bob), b0 + b1);
        assertApproxEqRel(_bal(currency0, bob) + _bal(currency1, bob), b0 + b1, 1e12);
    }

    function test_withdrawSlippageReverts() public {
        uint256 shares = _deposit(alice, wide, 10 ether);
        vm.prank(alice);
        vm.expectRevert(CuratorHook.Slippage.selector);
        hook.withdraw(wide, shares, 100 ether, 0, alice);
    }

    function test_feesAreCollectedIntoIdleOnPoke() public {
        _deposit(alice, tight, 100 ether);
        _churn(keyA, 5, 5 ether);
        hook.poke(tight);
        CuratorHook.Strategy memory s = hook.getStrategy(tight);
        assertGt(s.idle0, 0);
        assertGt(s.idle1, 0);
        assertGt(s.acc0, 0);
        assertGt(s.acc1, 0);
    }

    // ------------------------------------------------------------------ migrate

    function test_migrateMovesNoErc20() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 3, 2 ether);

        uint256 shares = hook.balanceOf(alice, wide);
        hook.poke(wide);
        hook.poke(tight);
        uint256 valueBefore = _valueOf(alice, wide);
        uint256 pm0 = _bal(currency0, address(poolManager));
        uint256 pm1 = _bal(currency1, address(poolManager));
        uint256 a0 = _bal(currency0, alice);

        vm.recordLogs();
        vm.prank(alice);
        uint256 out = hook.migrate(wide, tight, shares, 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        for (uint256 i; i < logs.length; ++i) {
            bool tokenLog =
                logs[i].emitter == Currency.unwrap(currency0) || logs[i].emitter == Currency.unwrap(currency1);
            assertFalse(tokenLog && logs[i].topics[0] == ERC20_TRANSFER, "ERC-20 moved during migrate");
        }
        assertEq(_bal(currency0, address(poolManager)), pm0);
        assertEq(_bal(currency1, address(poolManager)), pm1);
        assertEq(_bal(currency0, alice), a0);

        assertEq(hook.balanceOf(alice, wide), 0);
        assertEq(hook.balanceOf(alice, tight), out);
        assertApproxEqRel(_valueOf(alice, tight), valueBefore, 1e15); // within 0.1%
    }

    function test_migrateAcrossPoolsOfSamePair() public {
        _deposit(alice, tight, 100 ether);
        uint256 valueBefore = _valueOf(alice, tight);
        uint256 shares = hook.balanceOf(alice, tight);
        vm.prank(alice);
        hook.migrate(tight, full, shares, 1); // first money into `full`: seeds it like a first deposit
        assertGt(hook.balanceOf(alice, full), 0);
        assertApproxEqRel(_valueOf(alice, full), valueBefore, 1e15);
    }

    function test_migrateMinSharesOutReverts() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        uint256 shares = hook.balanceOf(alice, wide);
        vm.prank(alice);
        vm.expectRevert(CuratorHook.Slippage.selector);
        hook.migrate(wide, tight, shares, type(uint256).max);
    }

    function testFuzz_migrateConservesValue(uint256 depositAmt, uint256 fraction) public {
        depositAmt = bound(depositAmt, 1 ether, 10_000 ether);
        fraction = bound(fraction, 1, 100);
        _deposit(alice, wide, depositAmt);
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 2, 1 ether);

        uint256 shares = hook.balanceOf(alice, wide) * fraction / 100;
        vm.assume(shares > 0);
        hook.poke(wide);
        hook.poke(tight);
        uint256 totalBefore = _valueOf(alice, wide) + _valueOf(alice, tight);
        vm.prank(alice);
        hook.migrate(wide, tight, shares, 1);
        uint256 totalAfter = _valueOf(alice, wide) + _valueOf(alice, tight);
        assertApproxEqRel(totalAfter, totalBefore, 1e15);
        assertLe(totalAfter, totalBefore + 1e6); // never mints value out of thin air
    }

    // ------------------------------------------------------------------ measure: oracle + scorecards

    function test_scorecardMeasuresFeesAndTimeInRange() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 12, 3 ether);

        Scorecard memory w = autopilot.scorecard(wide);
        Scorecard memory t = autopilot.scorecard(tight);
        assertGt(w.feeAprBps, 0);
        assertGt(t.feeAprBps, w.feeAprBps, "concentrated range should earn more per dollar");
        assertEq(t.timeInRangeBps, 10_000);
        assertTrue(t.inRange);
        assertGt(w.window, 0);
        assertGt(t.tvl1, 0);
    }

    function test_twapLagsSpotAfterShock() public {
        _deposit(alice, wide, 100 ether);
        _skip(1 hours);
        _swap(keyA, true, 30 ether);
        int24 spot = _tick(keyA);
        (,, int24 twap) = hook.oracle(keyA.toId());
        assertLt(spot, -500);
        assertEq(twap, 0, "same-block move must not move the TWAP");
        _skip(31 minutes);
        (,, twap) = hook.oracle(keyA.toId());
        assertApproxEqAbs(twap, spot, 1);
    }

    // ------------------------------------------------------------------ rebalance + price guard

    function test_rebalanceGuardedThenRecentres() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _skip(1 hours);
        _swap(keyA, true, 250 ether); // shove price out of the tight range
        int24 spot = _tick(keyA);
        assertLt(spot, hook.getStrategy(tight).tickLower);

        // right after the shock, spot is far from the TWAP: nobody may rebalance
        vm.prank(bob);
        vm.expectRevert();
        hook.rebalance(tight);

        _skip(31 minutes);
        vm.prank(bob); // anyone, since the strategy is out of range
        hook.rebalance(tight);
        CuratorHook.Strategy memory s = hook.getStrategy(tight);
        assertLe(s.tickLower, spot);
        assertGt(s.tickUpper, spot);
        assertGt(s.liquidity, 0);
        assertTrue(autopilot.scorecard(tight).inRange);
    }

    function test_rebalanceInRangeOnlyCurator() public {
        _deposit(alice, tight, 100 ether);
        vm.prank(bob);
        vm.expectRevert(CuratorHook.InRange.selector);
        hook.rebalance(tight);
        hook.rebalance(tight); // curator (this) may
    }

    function test_rebalanceKeepsValue() public {
        _deposit(alice, tight, 10 ether); // small next to the pool, like a real strategy
        _deposit(bob, wide, 1000 ether);
        _skip(1 hours);
        _swap(keyA, true, 250 ether);
        _skip(31 minutes);
        hook.poke(tight);
        uint256 before = autopilot.scorecard(tight).tvl1;
        hook.rebalance(tight);
        // the ratio swap pays the pool fee (0.3%) on part of the position, plus a little price impact
        assertApproxEqRel(autopilot.scorecard(tight).tvl1, before, 1e16);
    }

    // ------------------------------------------------------------------ AI signals

    function _sign(uint256 id, int24 lo, int24 hi, uint64 deadline) internal view returns (bytes memory) {
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(autopilot.signalHash(id, lo, hi, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentPk, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_aiSignalAppliedWithinConstraints() public {
        autopilot.setSigner(tight, agent); // before the first deposit, so it takes effect at once
        _deposit(alice, tight, 100 ether);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 10 minutes);
        bytes memory sig = _sign(tight, -300, 360, deadline);

        vm.prank(bob); // any relayer
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);
        CuratorHook.Strategy memory s = hook.getStrategy(tight);
        assertEq(s.tickLower, -300);
        assertEq(s.tickUpper, 360);

        vm.expectRevert(CuratorAutopilot.BadSignature.selector); // nonce moved on: no replay
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);
    }

    function test_aiSignalCannotEscapeTheGuard() public {
        autopilot.setSigner(tight, agent);
        _deposit(alice, tight, 100 ether);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 10 minutes);

        // a range that doesn't contain the TWAP is rejected by the hook even with a valid signature
        bytes memory sig = _sign(tight, 600, 1200, deadline);
        vm.expectRevert(CuratorHook.BadRange.selector);
        autopilot.rebalanceWithSignal(tight, 600, 1200, deadline, sig);

        // too wide
        sig = _sign(tight, -30_000, 30_000, deadline);
        vm.expectRevert(CuratorHook.BadRange.selector);
        autopilot.rebalanceWithSignal(tight, -30_000, 30_000, deadline, sig);

        // wrong key
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(autopilot.signalHash(tight, -300, 360, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xBAD, digest);
        vm.expectRevert(CuratorAutopilot.BadSignature.selector);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, abi.encodePacked(r, s, v));

        // expired
        sig = _sign(tight, -300, 360, deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(CuratorAutopilot.SignalExpired.selector);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);
    }

    // ------------------------------------------------------------------ suggest + auto-follow

    function test_recommendPicksMeasuredWinner() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 12, 3 ether);
        (uint256 best, uint256 fromApr, uint256 bestApr) = autopilot.recommend(wide);
        assertEq(best, tight);
        assertGt(bestApr, fromApr);
    }

    function test_autoFollowMovesOptedInUser() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 12, 3 ether);

        vm.expectRevert(CuratorAutopilot.NotFollowing.selector);
        autopilot.follow(alice, wide);

        vm.prank(alice);
        autopilot.setAutoFollow(true, 100, 50, 1 days, ALL); // >= 1% APR better, <= 0.5% slippage, once a day
        hook.poke(wide);
        hook.poke(tight);
        uint256 valueBefore = _valueOf(alice, wide);

        vm.prank(makeAddr("keeper"));
        (uint256 toId, uint256 out) = autopilot.follow(alice, wide);
        assertEq(toId, tight);
        assertEq(hook.balanceOf(alice, wide), 0);
        assertEq(hook.balanceOf(alice, tight), out);
        assertApproxEqRel(_valueOf(alice, tight), valueBefore, 1e15);

        vm.expectRevert(CuratorAutopilot.Cooldown.selector);
        autopilot.follow(alice, tight);
    }

    function test_autoFollowStaysPutWhenAlreadyBest() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 100 ether);
        _churn(keyA, 12, 3 ether);
        vm.prank(alice);
        autopilot.setAutoFollow(true, 0, 50, 1 days, ALL);
        vm.expectRevert(CuratorAutopilot.NoBetterStrategy.selector);
        autopilot.follow(alice, tight);
    }

    function test_checkpointRateLimited() public {
        vm.expectRevert(CuratorAutopilot.TooSoon.selector);
        autopilot.checkpoint(wide);
        _skip(1 hours);
        autopilot.checkpoint(wide);
        assertEq(autopilot.getCheckpoint(wide, 1).ts, vm.getBlockTimestamp());
    }

    function test_rebalanceSwapsToRatio() public {
        _deposit(alice, tight, 10 ether); // small next to the pool, like a real strategy
        _deposit(bob, wide, 1000 ether);
        _skip(1 hours);
        _swap(keyA, true, 250 ether); // tight is now all token0
        assertEq(autopilot.scorecard(tight).amount1, 0);
        _skip(31 minutes);
        hook.rebalance(tight);
        CuratorHook.Strategy memory s = hook.getStrategy(tight);
        Scorecard memory c = autopilot.scorecard(tight);
        // almost everything is back to work; only swap-fee / impact dust is idle
        assertLt(_idleValue(s, c), c.tvl1 / 100);
    }

    function _idleValue(CuratorHook.Strategy memory s, Scorecard memory c) internal pure returns (uint256) {
        // token1 ~ token0 near tick 0 in these tests, so a plain sum is a fine proxy
        c;
        return uint256(s.idle0) + s.idle1;
    }

    // ------------------------------------------------------------------ upgrade timelock

    function test_upgradeTimelock() public {
        bytes memory params = abi.encode(uint32(4), int24(300), int24(3000));
        autopilot.proposeUpgrade(tight, volPolicy, params);

        vm.expectRevert(CuratorAutopilot.UpgradeNotReady.selector);
        autopilot.executeUpgrade(tight);

        vm.prank(bob);
        vm.expectRevert(CuratorAutopilot.NotCurator.selector);
        autopilot.proposeUpgrade(tight, fullRange, "");

        _skip(2 days);
        vm.prank(bob); // anyone may execute once matured
        autopilot.executeUpgrade(tight);
        assertEq(address(hook.getStrategy(tight).policy), address(volPolicy));
    }

    function test_pendingUpgradeExcludedFromRecommend() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 12, 3 ether);
        autopilot.proposeUpgrade(tight, fullRange, "");
        (uint256 best,,) = autopilot.recommend(wide);
        assertEq(best, wide);
    }

    // ------------------------------------------------------------------ gas

    /// Swap cost through a CuratorHook pool vs. a hookless pool holding the same positions.
    /// The overhead is afterSwap: time-in-range tracking per strategy plus the oracle write.
    function test_gas_swapOverhead() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);

        PoolKey memory plain = PoolKey(currency0, currency1, 3000, 60, IHooks(address(0)));
        poolManager.initialize(plain, Constants.SQRT_PRICE_1_1);
        uint256[2] memory ids = [wide, tight];
        for (uint256 i; i < 2; ++i) {
            CuratorHook.Strategy memory st = hook.getStrategy(ids[i]);
            positionManager.mint(
                plain,
                st.tickLower,
                st.tickUpper,
                st.liquidity,
                type(uint256).max,
                type(uint256).max,
                address(this),
                vm.getBlockTimestamp(),
                ""
            );
        }

        uint256 plainGas = _measureSwap(plain, 61);
        uint256 hooked2 = _measureSwap(keyA, 61);
        uint256 hooked2NoObs = _measureSwap(keyA, 10);

        // fill pool A to the per-pool cap (4 strategies)
        uint256 s3 = hook.createStrategy(keyA, staticPolicy, abi.encode(int24(1200)), address(this));
        uint256 s4 = hook.createStrategy(keyA, staticPolicy, abi.encode(int24(3000)), address(this));
        _deposit(alice, s3, 50 ether);
        _deposit(alice, s4, 50 ether);
        uint256 hooked4 = _measureSwap(keyA, 61);

        console2.log("swap gas, hookless pool       ", plainGas);
        console2.log("swap gas, hook + 2 strategies ", hooked2, "overhead", hooked2 - plainGas);
        console2.log("  same, no new oracle slot    ", hooked2NoObs, "overhead", hooked2NoObs - plainGas);
        console2.log("swap gas, hook + 4 strategies ", hooked4, "overhead", hooked4 - plainGas);
        assertLt(hooked4 - plainGas, 80_000, "afterSwap overhead budget");
    }

    /// Warm-up swap, then a measured swap `dt` seconds later. dt >= 60 makes the oracle write a new observation
    /// into a never-used ring slot (zero -> non-zero SSTORE): the worst case.
    function _measureSwap(PoolKey memory key, uint256 dt) internal returns (uint256 used) {
        _swap(key, true, 0.01 ether);
        vm.warp(vm.getBlockTimestamp() + dt);
        uint256 g = gasleft();
        _swap(key, false, 0.01 ether);
        used = g - gasleft();
    }
}
