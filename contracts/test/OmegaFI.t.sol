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
import {OmegaVault} from "../src/OmegaVault.sol";
import {OmegaTypes} from "../src/OmegaTypes.sol";
import {CuratorAutopilot, Scorecard} from "../src/CuratorAutopilot.sol";
import {OmegaLens} from "../src/OmegaLens.sol";
import {IRangePolicy} from "../src/interfaces/IRangePolicy.sol";
import {StaticWidthPolicy} from "../src/policies/StaticWidthPolicy.sol";
import {FullRangePolicy} from "../src/policies/FullRangePolicy.sol";
import {VolatilityPolicy} from "../src/policies/VolatilityPolicy.sol";

/// Tries to add liquidity or donate to a CuratorHook pool directly, bypassing the vault.
contract Outsider {
    IPoolManager immutable pm;
    PoolKey key;
    bool donating;

    constructor(IPoolManager _pm, PoolKey memory _key) {
        pm = _pm;
        key = _key;
    }

    function add() external {
        pm.unlock("");
    }

    function donate() external {
        donating = true;
        pm.unlock("");
    }

    function unlockCallback(bytes calldata) external returns (bytes memory) {
        if (donating) pm.donate(key, 1 ether, 1 ether, "");
        else pm.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1e18, 0), "");
        return "";
    }
}

contract OmegaFITest is BaseTest {
    using EasyPosm for *;
    using StateLibrary for *;

    CuratorHook hook;
    OmegaVault vault;
    CuratorAutopilot autopilot;
    OmegaLens lens;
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
    address keeper = makeAddr("keeper");
    uint256 agentPk = 0xA11CE;
    address agent;

    bytes32 constant ERC20_TRANSFER = keccak256("Transfer(address,address,uint256)");

    function setUp() public {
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
        fullRange = new FullRangePolicy();
        volPolicy = new VolatilityPolicy();

        keyA = PoolKey(currency0, currency1, 3000, 60, IHooks(hook));
        keyB = PoolKey(currency0, currency1, 500, 10, IHooks(hook));
        poolManager.initialize(keyA, Constants.SQRT_PRICE_1_1);
        poolManager.initialize(keyB, Constants.SQRT_PRICE_1_1);

        wide = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(6000)), address(this));
        tight = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(600)), address(this));
        full = vault.createStrategy(keyB, fullRange, "", address(this));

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
            deadline: type(uint256).max // via_ir may cache block.timestamp across vm.warp
        });
    }

    function _warp(uint256 dt) internal {
        vm.warp(vm.getBlockTimestamp() + dt);
    }

    /// Back-and-forth volume that keeps the price roughly where it is.
    function _churn(PoolKey memory key, uint256 rounds, uint256 amountIn) internal {
        for (uint256 i; i < rounds; ++i) {
            _swap(key, true, amountIn);
            _warp(5 minutes);
            _swap(key, false, amountIn);
            _warp(5 minutes);
        }
    }

    /// One checkpoint interval: optional volume, then let the TWAP settle and snapshot every strategy.
    function _interval(uint256 rounds, uint256 amountIn) internal {
        _churn(keyA, rounds, amountIn);
        _warp(1 hours);
        autopilot.checkpoint();
    }

    function _tick(PoolKey memory key) internal view returns (int24 tick) {
        (, tick,,) = poolManager.getSlot0(key.toId());
    }

    function _valueOf(address who, uint256 id) internal view returns (uint256) {
        Scorecard memory c = autopilot.scorecard(id);
        return vault.balanceOf(who, id) * c.sharePrice1e18 / 1e18;
    }

    function _bal(Currency c, address who) internal view returns (uint256) {
        return MockERC20(Currency.unwrap(c)).balanceOf(who);
    }

    function _sign(uint256 id, int24 lo, int24 hi, uint64 deadline) internal view returns (bytes memory) {
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(autopilot.signalHash(id, lo, hi, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentPk, digest);
        return abi.encodePacked(r, s, v);
    }

    // ------------------------------------------------------------------ setup / gate

    function test_strategiesListedWithPolicyRanges() public view {
        OmegaTypes.Strategy memory w = vault.getStrategy(wide);
        OmegaTypes.Strategy memory t = vault.getStrategy(tight);
        assertEq(w.tickLower, -6000);
        assertEq(w.tickUpper, 6060);
        assertEq(t.tickLower, -600);
        assertEq(t.tickUpper, 660);
        assertEq(vault.allStrategies().length, 3);
        assertEq(hook.poolStrategies(keyA.toId()).length, 2);
        assertEq(hook.tracker(tight).tickLower, -600);
    }

    function test_outsidersCannotAddLiquidity() public {
        Outsider o = new Outsider(poolManager, keyA);
        vm.expectRevert(); // PoolManager wraps the hook's OnlyVaultLiquidity revert
        o.add();
    }

    function test_donationsAreRefused() public {
        _deposit(alice, tight, 100 ether);
        Outsider o = new Outsider(poolManager, keyA);
        vm.expectRevert(); // PoolManager wraps the hook's DonationsDisabled revert
        o.donate();
    }

    function test_privilegedEntryPoints() public {
        vm.expectRevert(OmegaTypes.NotAutopilot.selector);
        vault.rebalanceTo(tight, -120, 120);
        vm.expectRevert(OmegaTypes.NotAutopilot.selector);
        vault.migrateFor(alice, wide, tight, 1, 0);
        vm.expectRevert(OmegaTypes.AutopilotAlreadySet.selector);
        vault.setAutopilot(address(1));
        vm.expectRevert(CuratorHook.VaultAlreadySet.selector);
        hook.setVault(address(1));
        vm.expectRevert(CuratorHook.NotVault.selector);
        hook.track(tight, keyA.toId(), -60, 60);
        vm.expectRevert(OmegaTypes.NotPoolManager.selector);
        vault.unlockCallback("");
    }

    // ------------------------------------------------------------------ deposit / withdraw

    function test_onlyTheCuratorSeedsAStrategy() public {
        // an empty pool's price can be set by anyone for free, so a stranger may not be the first one in
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.NotSeeded.selector);
        vault.deposit(tight, 100 ether, 100 ether, 0);

        (uint256 seed,,) = vault.deposit(tight, 1 ether, 1 ether, 0); // this contract is the curator
        assertEq(vault.balanceOf(address(0xdEaD), tight), vault.MIN_SHARES(), "dead shares guard against inflation");
        assertEq(vault.totalSupply(tight), seed + vault.MIN_SHARES());
        assertGt(vault.getStrategy(tight).liquidity, 0);

        uint256 shares = _deposit(alice, tight, 100 ether); // now anyone can join
        assertGt(shares, 0);
    }

    function test_depositRefusedWhilePriceIsPushed() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, false, 60 ether); // spot is now more than 1% from the TWAP
        int24 spot = _tick(keyA);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.PriceGuard.selector, spot, int24(0)));
        vault.deposit(tight, 10 ether, 10 ether, 0);
        _warp(31 minutes);
        vm.prank(bob);
        vault.deposit(tight, 10 ether, 10 ether, 0);
    }

    function test_depositWithdrawRoundTrip() public {
        uint256 b0 = _bal(currency0, alice);
        uint256 b1 = _bal(currency1, alice);
        uint256 shares = _deposit(alice, wide, 100 ether);
        assertLt(_bal(currency0, alice), b0);

        vm.prank(alice);
        vault.withdraw(wide, shares, 0, 0, alice);
        assertEq(vault.balanceOf(alice, wide), 0);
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
        vault.withdraw(wide, shares, 0, 0, bob);
        // in-and-out immediately can't extract value from alice
        assertLe(_bal(currency0, bob) + _bal(currency1, bob), b0 + b1);
        assertApproxEqRel(_bal(currency0, bob) + _bal(currency1, bob), b0 + b1, 1e12);
    }

    function test_withdrawSlippageReverts() public {
        uint256 shares = _deposit(alice, wide, 10 ether);
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.Slippage.selector);
        vault.withdraw(wide, shares, 100 ether, 0, alice);
    }

    function test_withdrawWorksWhilePriceIsUnsettled() public {
        uint256 shares = _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether); // spot is now far from the TWAP: guarded actions are paused
        assertFalse(lens.market(keyA.toId()).withinGuard);
        vm.prank(alice);
        vault.withdraw(tight, shares, 0, 0, alice); // exits never are
        assertEq(vault.balanceOf(alice, tight), 0);
    }

    function test_feesAreCollectedIntoIdleOnPoke() public {
        _deposit(alice, tight, 100 ether);
        _churn(keyA, 5, 5 ether);
        vault.poke(tight);
        OmegaTypes.Strategy memory s = vault.getStrategy(tight);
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

        uint256 shares = vault.balanceOf(alice, wide);
        uint256 valueBefore = _valueOf(alice, wide);
        uint256 pm0 = _bal(currency0, address(poolManager));
        uint256 pm1 = _bal(currency1, address(poolManager));
        uint256 a0 = _bal(currency0, alice);

        vm.recordLogs();
        vm.prank(alice);
        uint256 out = vault.migrate(wide, tight, shares, 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        for (uint256 i; i < logs.length; ++i) {
            bool tokenLog =
                logs[i].emitter == Currency.unwrap(currency0) || logs[i].emitter == Currency.unwrap(currency1);
            assertFalse(tokenLog && logs[i].topics[0] == ERC20_TRANSFER, "ERC-20 moved during migrate");
        }
        assertEq(_bal(currency0, address(poolManager)), pm0);
        assertEq(_bal(currency1, address(poolManager)), pm1);
        assertEq(_bal(currency0, alice), a0);

        assertEq(vault.balanceOf(alice, wide), 0);
        assertEq(vault.balanceOf(alice, tight), out);
        assertApproxEqRel(_valueOf(alice, tight), valueBefore, 1e15); // within 0.1%
    }

    function test_migrateAcrossPoolsOfSamePair() public {
        _deposit(alice, tight, 100 ether);
        uint256 valueBefore = _valueOf(alice, tight);
        uint256 shares = vault.balanceOf(alice, tight);
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.NotSeeded.selector); // nobody migrates into a strategy without deposits
        vault.migrate(tight, full, shares, 1);

        _deposit(bob, full, 100 ether); // pool B: 0.05% fee, another pool of the same pair
        vm.prank(alice);
        vault.migrate(tight, full, shares, 1);
        assertGt(vault.balanceOf(alice, full), 0);
        assertApproxEqRel(_valueOf(alice, full), valueBefore, 1e15);
    }

    function test_migrateMinSharesOutReverts() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        uint256 shares = vault.balanceOf(alice, wide);
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.Slippage.selector);
        vault.migrate(wide, tight, shares, type(uint256).max);
    }

    function testFuzz_migrateConservesValue(uint256 depositAmt, uint256 fraction) public {
        depositAmt = bound(depositAmt, 1 ether, 10_000 ether);
        fraction = bound(fraction, 1, 100);
        _deposit(alice, wide, depositAmt);
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 2, 1 ether);

        uint256 shares = vault.balanceOf(alice, wide) * fraction / 100;
        vm.assume(shares > 0);
        uint256 bobBefore = _valueOf(bob, tight);
        uint256 totalBefore = _valueOf(alice, wide) + _valueOf(alice, tight);
        vm.prank(alice);
        vault.migrate(wide, tight, shares, 1);
        uint256 totalAfter = _valueOf(alice, wide) + _valueOf(alice, tight);
        assertApproxEqRel(totalAfter, totalBefore, 1e15);
        assertLe(totalAfter, totalBefore + 1e6); // never mints value out of thin air
        assertGe(_valueOf(bob, tight) + 1e6, bobBefore, "existing holders are never diluted");
    }

    /// A position that has to change token mix pays the pool fee on that part, to the LPs who absorb it.
    function test_migrateMismatchPaysPoolFee() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether); // tight is now out of range: all token0. wide is still mixed.
        _warp(31 minutes);
        assertEq(autopilot.scorecard(tight).amount1, 0);

        uint256 aliceBefore = _valueOf(alice, tight);
        uint256 bobBefore = _valueOf(bob, wide);
        uint256 shares = vault.balanceOf(alice, tight);
        vm.prank(alice);
        vault.migrate(tight, wide, shares, 1);

        uint256 paid = aliceBefore - _valueOf(alice, wide);
        // roughly half her bundle is the wrong token for `wide`, so she pays about 0.3% on about half
        assertGt(paid, aliceBefore * 10 / 10_000);
        assertLt(paid, aliceBefore * 30 / 10_000);
        assertApproxEqRel(_valueOf(bob, wide) - bobBefore, paid, 0.02e18, "the fee goes to the LPs already there");
    }

    /// deposit -> migrate -> withdraw must never beat swapping in the pool: the round trip only loses money.
    function test_migrateIsNotAFreeSwap() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether);
        _warp(31 minutes);

        address eve = makeAddr("eve");
        _fund(eve);
        uint256 e0 = _bal(currency0, eve);
        uint256 e1 = _bal(currency1, eve);
        uint256 bobBefore = _valueOf(bob, wide);

        // eve enters the all-token0 strategy with token0 only, hops to the mixed one, and leaves with both tokens
        vm.startPrank(eve);
        (uint256 shares,,) = vault.deposit(tight, 50 ether, 50 ether, 0);
        uint256 out = vault.migrate(tight, wide, shares, 1);
        vault.withdraw(wide, out, 0, 0, eve);
        vm.stopPrank();

        uint256 spent0 = e0 - _bal(currency0, eve);
        uint256 got1 = _bal(currency1, eve) - e1;
        assertGt(got1, 0, "she did swap token0 for token1");
        // priced at the pool's spot, she must come out behind by at least the pool fee on what she swapped
        assertLt(got1 * 1000, spot1For0(spent0) * 998, "worse than the pool's 0.3% fee would have been");
        assertGe(_valueOf(bob, wide), bobBefore, "and the LPs she traded against are better off");
    }

    /// token1 that `amount0` is worth at pool A's spot.
    function spot1For0(uint256 amount0) internal view returns (uint256) {
        (uint160 sqrtP,,,) = poolManager.getSlot0(keyA.toId());
        return amount0 * uint256(sqrtP) / 2 ** 96 * uint256(sqrtP) / 2 ** 96;
    }

    /// Pushing spot inside the guard band just before migrating must not get the newcomer more shares,
    /// whichever way it is pushed: the mismatched part is priced at the worse of spot and TWAP.
    function test_migrateCannotProfitFromPushedSpot() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether); // tight: all token0, so alice's bundle is the wrong mix for `wide`
        _warp(31 minutes);
        uint256 shares = vault.balanceOf(alice, tight);

        uint256 snap = vm.snapshotState();
        vm.prank(alice);
        uint256 honest = vault.migrate(tight, wide, shares, 1);

        for (uint256 dir; dir < 2; ++dir) {
            vm.revertToState(snap);
            snap = vm.snapshotState();
            int24 before = _tick(keyA);
            _swap(keyA, dir == 0, 15 ether); // ~80 ticks, inside the 100-tick band
            assertGt(_tick(keyA) > before ? _tick(keyA) - before : before - _tick(keyA), 50);
            assertTrue(lens.market(keyA.toId()).withinGuard);
            vm.prank(alice);
            uint256 pushed = vault.migrate(tight, wide, shares, 1);
            assertLe(pushed, honest, "a pushed price never buys more shares");
        }
    }

    /// A push beyond the band stops the migration altogether.
    function test_migrateBlockedOutsideGuardBand() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, false, 60 ether);
        int24 spot = _tick(keyA);
        assertGt(spot, 100);
        uint256 shares = vault.balanceOf(alice, tight);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.PriceGuard.selector, spot, int24(0)));
        vault.migrate(tight, wide, shares, 1);
    }

    // ------------------------------------------------------------------ measure: oracle + scorecards

    function test_scorecardMeasuresFeesAndTimeInRange() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        autopilot.checkpoint();
        _churn(keyA, 12, 3 ether);

        Scorecard memory w = autopilot.scorecard(wide);
        Scorecard memory t = autopilot.scorecard(tight);
        assertGt(w.feeAprBps, 0);
        assertGt(t.feeAprBps, w.feeAprBps, "concentrated range should earn more per dollar");
        assertEq(t.timeInRangeBps, 10_000);
        assertTrue(t.inRange);
        assertGt(w.window, 0);
        assertGt(t.tvl1, 0);
        assertGt(t.alphaBps, 0, "fees with no net price move: the strategy beat holding");
    }

    function test_timeInRangeStopsWhenPriceLeaves() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        autopilot.checkpoint();
        _warp(1 hours);
        _swap(keyA, true, 250 ether); // leaves tight's range, stays inside wide's
        _warp(1 hours);
        assertApproxEqAbs(autopilot.scorecard(tight).timeInRangeBps, 5000, 5);
        assertEq(autopilot.scorecard(wide).timeInRangeBps, 10_000);
        assertFalse(autopilot.scorecard(tight).inRange);
    }

    /// The headline: fee APR ranks the tight strategy first, while it is the one losing to simply holding.
    function test_alphaSeesWhatFeeAprHides() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        autopilot.checkpoint();
        _warp(1 hours);
        _swap(keyA, true, 95 ether); // a one-way move of ~5%: lots of fees, and lots of impermanent loss
        _warp(1 hours);

        Scorecard memory w = autopilot.scorecard(wide);
        Scorecard memory t = autopilot.scorecard(tight);
        assertGt(t.feeAprBps, w.feeAprBps, "fee APR says: tight");
        assertLt(t.alphaBps, 0, "tight earned fees and still lost to holding");
        assertGt(w.alphaBps, t.alphaBps, "alpha says: wide");
        (uint256 best,,) = autopilot.recommend(tight);
        assertEq(best, wide);
    }

    function test_twapLagsSpotAfterShock() public {
        _deposit(alice, wide, 100 ether);
        _warp(1 hours);
        _swap(keyA, true, 30 ether);
        int24 spot = _tick(keyA);
        (,, int24 twap) = hook.observe(keyA.toId(), 30 minutes);
        assertLt(spot, -500);
        assertEq(twap, 0, "same-block move must not move the TWAP");
        _warp(31 minutes);
        (,, twap) = hook.observe(keyA.toId(), 30 minutes);
        assertApproxEqAbs(twap, spot, 1);
    }

    function test_checkpointRateLimitedAndSkipsUnsettledPools() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _deposit(bob, full, 100 ether);
        autopilot.checkpoint();
        vm.expectRevert(CuratorAutopilot.TooSoon.selector);
        autopilot.checkpoint();

        _warp(1 hours);
        _swap(keyA, true, 250 ether); // pool A's spot is far from its TWAP: a snapshot would record a distorted mix
        autopilot.checkpoint(); // so pool A's strategies are recorded as unpriced, and pool B's is not held up
        assertFalse(autopilot.getCheckpoint(tight, 0).priced);
        assertFalse(autopilot.getCheckpoint(tight, 0).hasAlpha);
        assertTrue(autopilot.getCheckpoint(full, 0).priced);
        assertTrue(autopilot.getCheckpoint(full, 0).hasAlpha);

        _warp(1 hours);
        autopilot.checkpoint();
        assertEq(autopilot.checkpointCount(tight), 3);
        assertEq(autopilot.getCheckpoint(tight, 0).ts, vm.getBlockTimestamp());
        assertTrue(autopilot.getCheckpoint(tight, 0).priced);
        assertFalse(autopilot.getCheckpoint(tight, 0).hasAlpha, "no alpha across an unpriced checkpoint");
    }

    // ------------------------------------------------------------------ rebalance + price guard

    function test_rebalanceGuardedThenRecentres() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether); // shove price out of the tight range
        int24 spot = _tick(keyA);
        assertLt(spot, vault.getStrategy(tight).tickLower);

        // one block out of range is not enough: the TWAP has not left the range, so outsiders may not rebalance
        vm.prank(bob);
        vm.expectRevert(OmegaTypes.InRange.selector);
        vault.rebalance(tight);
        // and the curator is stopped by the price guard
        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.PriceGuard.selector, spot, int24(0)));
        vault.rebalance(tight);

        _warp(31 minutes);
        vm.prank(bob); // anyone, now that the TWAP itself is out of range
        vault.rebalance(tight);
        OmegaTypes.Strategy memory s = vault.getStrategy(tight);
        assertLe(s.tickLower, spot);
        assertGt(s.tickUpper, spot);
        assertGt(s.liquidity, 0);
        assertTrue(autopilot.scorecard(tight).inRange);
        assertEq(hook.tracker(tight).tickLower, s.tickLower, "the hook measures the new range");
    }

    function test_rebalanceInRangeOnlyCuratorAndCooldown() public {
        _deposit(alice, tight, 100 ether);
        vm.prank(bob);
        vm.expectRevert(OmegaTypes.InRange.selector);
        vault.rebalance(tight);
        vault.rebalance(tight); // curator (this) may

        vm.expectRevert(OmegaTypes.RebalanceCooldown.selector);
        vault.rebalance(tight); // but not again right away
        _warp(1 hours);
        vm.expectRevert(OmegaTypes.RebalanceCooldown.selector);
        vault.rebalance(tight);
        _warp(3 hours);
        vault.rebalance(tight);
    }

    function test_rebalanceKeepsValue() public {
        _deposit(alice, tight, 10 ether); // small next to the pool, like a real strategy
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether);
        _warp(31 minutes);
        uint256 before = autopilot.scorecard(tight).tvl1;
        vault.rebalance(tight);
        // the ratio swap pays the pool fee (0.3%) on part of the position, plus a little price impact
        assertApproxEqRel(autopilot.scorecard(tight).tvl1, before, 1e16);
    }

    function test_rebalanceSwapsToRatio() public {
        _deposit(alice, tight, 10 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether); // tight is now all token0
        assertEq(autopilot.scorecard(tight).amount1, 0);
        _warp(31 minutes);
        vault.rebalance(tight);
        OmegaTypes.Strategy memory s = vault.getStrategy(tight);
        // almost everything is back to work; only swap-fee / impact dust is idle (token1 ~ token0 near tick 0)
        assertLt(uint256(s.idle0) + s.idle1, autopilot.scorecard(tight).tvl1 / 100);
    }

    /// With nobody else in the pool there is nothing to swap against. The rebalance must not walk the price to
    /// its limit through empty ticks and then add liquidity at that made-up price.
    function test_rebalanceAloneInPoolLeavesPriceAlone() public {
        autopilot.setSigner(tight, agent);
        _deposit(alice, tight, 100 ether); // the only liquidity in pool A
        vault.poke(tight);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 10 minutes);
        uint256 before = autopilot.scorecard(tight).tvl1;
        int24 tickBefore = _tick(keyA);

        // a lopsided range needs a different token mix, which only a swap could provide
        autopilot.rebalanceWithSignal(tight, -900, 360, deadline, _sign(tight, -900, 360, deadline));

        assertEq(_tick(keyA), tickBefore, "price untouched");
        OmegaTypes.Strategy memory s = vault.getStrategy(tight);
        assertGt(s.liquidity, 0);
        assertGt(uint256(s.idle0) + s.idle1, 0, "the surplus waits as idle instead of being dumped");
        assertApproxEqRel(autopilot.scorecard(tight).tvl1, before, 1e12);
    }

    /// Alone in its pool and out of range, a strategy has no price to re-centre on: with no liquidity at the
    /// current price, spot and TWAP can be walked anywhere for free. The vault refuses to act on such a price.
    function test_rebalanceRefusedWithoutAnAnchoredPrice() public {
        _deposit(alice, tight, 100 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether); // through tight's range and out the other side: the pool is now empty here
        assertEq(poolManager.getLiquidity(keyA.toId()), 0);
        _warp(31 minutes);
        uint128 liquidity = vault.getStrategy(tight).liquidity;

        vm.prank(bob);
        vm.expectRevert(OmegaTypes.PriceUnanchored.selector);
        vault.rebalance(tight);
        assertEq(vault.getStrategy(tight).liquidity, liquidity, "the position stays where it was");

        // withdrawals still work
        uint256 shares = vault.balanceOf(alice, tight);
        vm.prank(alice);
        vault.withdraw(tight, shares / 2, 0, 0, alice);
    }

    /// The rebalance swap can never trade further than the guard band from the TWAP, however thin the pool.
    function test_rebalanceSwapStaysInsideGuardBand() public {
        autopilot.setSigner(tight, agent);
        _deposit(alice, tight, 1000 ether); // the strategy dwarfs the rest of the pool
        _deposit(bob, wide, 10 ether);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 10 minutes);
        autopilot.rebalanceWithSignal(tight, -3000, 1080, deadline, _sign(tight, -3000, 1080, deadline));
        int24 tick = _tick(keyA);
        assertGe(tick, -101);
        assertLe(tick, 100);
    }

    // ------------------------------------------------------------------ signed ranges

    function test_signalAppliedWithinConstraints() public {
        autopilot.setSigner(tight, agent);
        _deposit(alice, tight, 100 ether);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 10 minutes);
        bytes memory sig = _sign(tight, -300, 360, deadline);

        vm.prank(bob); // any relayer
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);
        OmegaTypes.Strategy memory s = vault.getStrategy(tight);
        assertEq(s.tickLower, -300);
        assertEq(s.tickUpper, 360);

        vm.expectRevert(CuratorAutopilot.BadSignature.selector); // nonce moved on: no replay
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);
    }

    function test_signalCannotEscapeTheVaultsChecks() public {
        autopilot.setSigner(tight, agent);
        _deposit(alice, tight, 100 ether);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 10 minutes);

        // a range that doesn't contain the TWAP is rejected by the vault even with a valid signature
        _expectBadRange(600, 1200, deadline);
        // contains the TWAP, but so close to the edge that the next ordinary move would knock it out
        _expectBadRange(-60, 600, deadline);
        // holds the TWAP with the minimum margin, but hangs almost entirely off one side of it
        _expectBadRange(-120, 3000, deadline);
        // too wide
        _expectBadRange(-30_000, 30_000, deadline);
        // not aligned to the pool's tick spacing
        _expectBadRange(-310, 360, deadline);

        // wrong key
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(autopilot.signalHash(tight, -300, 360, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xBAD, digest);
        vm.expectRevert(CuratorAutopilot.BadSignature.selector);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, abi.encodePacked(r, s, v));

        // expired
        bytes memory sig = _sign(tight, -300, 360, deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(CuratorAutopilot.SignalExpired.selector);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);
    }

    function _expectBadRange(int24 lo, int24 hi, uint64 deadline) internal {
        bytes memory sig = _sign(tight, lo, hi, deadline);
        vm.expectRevert(OmegaTypes.BadRange.selector);
        autopilot.rebalanceWithSignal(tight, lo, hi, deadline, sig);
    }

    /// A signer cannot bleed a strategy by rebalancing it over and over.
    /// Handing a key the power to sign ranges is a change of strategy, so LPs get the same notice as for a
    /// policy upgrade.
    function test_signerChangeIsTimelockedOnceThereAreLps() public {
        _deposit(alice, tight, 100 ether);
        autopilot.setSigner(tight, agent);
        assertEq(autopilot.signerOf(tight), address(0), "not yet");
        uint64 deadline = uint64(vm.getBlockTimestamp() + 3 days);
        bytes memory sig = _sign(tight, -300, 360, deadline);
        vm.expectRevert(CuratorAutopilot.BadSignature.selector);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);
        vm.expectRevert(CuratorAutopilot.UpgradeNotReady.selector);
        autopilot.executeSigner(tight);

        _warp(2 days);
        vm.prank(bob); // anyone may apply it once matured
        autopilot.executeSigner(tight);
        assertEq(autopilot.signerOf(tight), agent);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);

        autopilot.setSigner(tight, address(0)); // taking the power away is immediate
        assertEq(autopilot.signerOf(tight), address(0));
    }

    function test_signerIsRateLimited() public {
        autopilot.setSigner(tight, agent);
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 5 hours);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, _sign(tight, -300, 360, deadline));

        bytes memory sig = _sign(tight, -600, 300, deadline);
        vm.expectRevert(OmegaTypes.RebalanceCooldown.selector);
        autopilot.rebalanceWithSignal(tight, -600, 300, deadline, sig);
        _warp(4 hours);
        autopilot.rebalanceWithSignal(tight, -600, 300, deadline, sig);
    }

    // ------------------------------------------------------------------ auto-follow

    function _aliceWideBobTight() internal {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 150 ether);
        autopilot.checkpoint();
        vm.prank(alice);
        autopilot.setAutoFollow(true, 100, 50); // move me for a 1%/yr edge, at a cost of at most 0.5%
    }

    function test_autoFollowNeedsSustainedEvidence() public {
        _aliceWideBobTight();
        vm.prank(keeper);
        vm.expectRevert(CuratorAutopilot.NotFollowing.selector);
        autopilot.follow(bob, tight);

        // three winning intervals: tight is clearly ahead, but the history is still too short
        for (uint256 i; i < 3; ++i) {
            _interval(2, 3 ether);
        }
        (int256 edge,, uint256 samples, bool confirmed) = autopilot.evidence(wide, tight, 100);
        assertGt(edge, 0);
        assertEq(samples, 3);
        assertFalse(confirmed);
        vm.prank(keeper);
        vm.expectRevert(CuratorAutopilot.NoBetterStrategy.selector);
        autopilot.follow(alice, wide);

        // it keeps winning
        _interval(2, 3 ether);
        _interval(2, 3 ether);
        uint256 llr;
        (edge, llr, samples, confirmed) = autopilot.evidence(wide, tight, 100);
        assertEq(samples, 5);
        assertGe(llr, autopilot.EVIDENCE_NEEDED_E4());
        assertTrue(confirmed);

        uint256 valueBefore = _valueOf(alice, wide);
        vm.prank(keeper);
        (uint256 toId, uint256 out) = autopilot.follow(alice, wide);
        assertEq(toId, tight);
        assertEq(vault.balanceOf(alice, wide), 0);
        assertEq(vault.balanceOf(alice, tight), out);
        assertApproxEqRel(_valueOf(alice, tight), valueBefore, 1e15);

        vm.prank(keeper);
        vm.expectRevert(CuratorAutopilot.Cooldown.selector);
        autopilot.follow(alice, tight);
    }

    /// One spectacular interval among quiet ones is luck (or someone paying to fake it), not evidence.
    function test_autoFollowIgnoresOneLuckyInterval() public {
        _aliceWideBobTight();
        _interval(0, 0);
        _interval(0, 0);
        _interval(12, 30 ether); // the lucky one
        _interval(0, 0);
        _interval(0, 0);

        (int256 edge, uint256 llr, uint256 samples, bool confirmed) = autopilot.evidence(wide, tight, 100);
        assertGt(edge, 100, "on average, tight is far ahead");
        assertEq(samples, 5);
        assertLt(llr, autopilot.EVIDENCE_NEEDED_E4(), "but one interval is not a pattern");
        assertFalse(confirmed);
        vm.prank(keeper);
        vm.expectRevert(CuratorAutopilot.NoBetterStrategy.selector);
        autopilot.follow(alice, wide);
    }

    function test_autoFollowStaysPutWhenAlreadyBest() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 100 ether);
        autopilot.checkpoint();
        vm.prank(alice);
        autopilot.setAutoFollow(true, 0, 50);
        for (uint256 i; i < 5; ++i) {
            _interval(2, 3 ether);
        }
        (int256 edge,,, bool confirmed) = autopilot.evidence(tight, wide, 0);
        assertLt(edge, 0);
        assertFalse(confirmed);
        vm.prank(keeper);
        vm.expectRevert(CuratorAutopilot.NoBetterStrategy.selector);
        autopilot.follow(alice, tight);
    }

    /// Anyone can call follow(), so the user's own loss limit is what protects them.
    function test_autoFollowEnforcesTheUsersLossLimit() public {
        _aliceWideBobTight();
        for (uint256 i; i < 5; ++i) {
            _interval(2, 3 ether);
        }
        vm.prank(alice);
        autopilot.setAutoFollow(true, 100, 0); // not a wei of cost allowed: even rounding dust is too much
        vm.prank(keeper);
        vm.expectRevert(CuratorAutopilot.Slippage.selector);
        autopilot.follow(alice, wide);

        vm.prank(alice);
        autopilot.setAutoFollow(true, 100, 50);
        vm.prank(keeper);
        autopilot.follow(alice, wide);
    }

    function test_pendingUpgradeBlocksAutoFollow() public {
        _aliceWideBobTight();
        for (uint256 i; i < 5; ++i) {
            _interval(2, 3 ether);
        }
        autopilot.proposeUpgrade(tight, fullRange, "");
        (uint256 toId,,) = autopilot.followTarget(alice, wide);
        assertEq(toId, 0, "never move someone into a strategy that is about to change");
        (uint256 best,,) = autopilot.recommend(wide);
        assertEq(best, wide);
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

        _warp(2 days);
        vm.prank(bob); // anyone may execute once matured
        autopilot.executeUpgrade(tight);
        assertEq(address(vault.getStrategy(tight).policy), address(volPolicy));
    }

    // ------------------------------------------------------------------ lens

    function test_lensDepositQuoteMatchesExecution() public {
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 3, 2 ether);
        vm.prank(alice);
        (uint256 qShares, uint256 q0, uint256 q1) = lens.previewDeposit(tight, 40 ether, 55 ether);
        vm.prank(alice);
        (uint256 shares, uint256 a0, uint256 a1) = vault.deposit(tight, 40 ether, 55 ether, qShares);
        assertEq(shares, qShares);
        assertEq(a0, q0);
        assertEq(a1, q1);
    }

    function test_lensDepositQuoteNeedsNoApproval() public {
        _deposit(bob, tight, 100 ether);
        address stranger = makeAddr("stranger"); // no tokens, no approval
        vm.prank(stranger);
        (uint256 shares,,) = lens.previewDeposit(tight, 10 ether, 10 ether);
        assertGt(shares, 0);
    }

    function test_lensWithdrawQuoteMatchesExecution() public {
        uint256 shares = _deposit(alice, wide, 100 ether);
        _churn(keyA, 3, 2 ether);
        (uint256 q0, uint256 q1) = lens.previewWithdraw(wide, alice, shares / 3);
        vm.prank(alice);
        (uint256 a0, uint256 a1) = vault.withdraw(wide, shares / 3, q0, q1, alice);
        assertEq(a0, q0);
        assertEq(a1, q1);
    }

    function test_lensMigrateQuoteMatchesExecution() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        _churn(keyA, 3, 2 ether);
        uint256 shares = vault.balanceOf(alice, wide);
        uint256 quote = lens.previewMigrate(alice, wide, tight, shares);
        assertEq(vault.balanceOf(alice, wide), shares, "a quote changes nothing");
        vm.prank(alice);
        uint256 out = vault.migrate(wide, tight, shares, quote);
        assertEq(out, quote, "to the wei");
    }

    function test_lensQuoteBubblesTheVaultsReason() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
        _swap(keyA, true, 250 ether);
        uint256 shares = vault.balanceOf(alice, tight);
        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.PriceGuard.selector, _tick(keyA), int24(0)));
        lens.previewMigrate(alice, tight, wide, shares);
    }

    function test_lensWouldAccept() public {
        _deposit(alice, tight, 100 ether);
        (bool ok, bytes memory reason) = lens.wouldAccept(tight, -300, 360);
        assertTrue(ok);
        assertEq(reason.length, 0);
        assertEq(vault.getStrategy(tight).tickLower, -600, "a dry run changes nothing");

        (ok, reason) = lens.wouldAccept(tight, 600, 1200);
        assertFalse(ok);
        assertEq(bytes4(reason), OmegaTypes.BadRange.selector);

        (ok,) = lens.wouldRebalance(tight);
        assertTrue(ok);
    }

    function test_simulateAlwaysReverts() public {
        _deposit(alice, tight, 100 ether);
        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.Simulated.selector, ""));
        vault.simulate(OmegaTypes.Op.Poke, abi.encode(tight));
        // even for someone else's shares: nothing sticks
        bytes memory args = abi.encode(tight, alice, vault.balanceOf(alice, tight), bob);
        vm.prank(bob);
        vm.expectRevert();
        vault.simulate(OmegaTypes.Op.Withdraw, args);
        assertGt(vault.balanceOf(alice, tight), 0);
    }

    function test_lensLeaderboardAndPositions() public {
        autopilot.setSigner(tight, agent);
        _deposit(alice, wide, 100 ether);
        _deposit(alice, tight, 50 ether);

        OmegaLens.StrategyView[] memory board = lens.leaderboard();
        assertEq(board.length, 3);
        assertEq(board[1].id, tight);
        assertEq(board[1].policyName, "StaticWidth");
        assertEq(board[1].signer, agent);
        assertEq(board[1].fee, 3000);
        assertGt(board[1].score.tvl1, 0);

        OmegaLens.PositionView[] memory mine = lens.positions(alice);
        assertEq(mine.length, 2);
        assertEq(mine[0].id, wide);
        assertApproxEqRel(mine[0].value1, 200 ether, 1e16);
        assertEq(lens.positions(bob).length, 0);

        (int24 lo, int24 hi) = lens.targetRange(tight);
        assertEq(lo, -600);
        assertEq(hi, 660);
    }

    // ------------------------------------------------------------------ gas

    /// Swap cost through a CuratorHook pool vs. a hookless pool holding the same positions.
    /// The overhead is afterSwap: one storage read per strategy plus the oracle write.
    function test_gas_swapOverhead() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);

        PoolKey memory plain = PoolKey(currency0, currency1, 3000, 60, IHooks(address(0)));
        poolManager.initialize(plain, Constants.SQRT_PRICE_1_1);
        uint256[2] memory ids = [wide, tight];
        for (uint256 i; i < 2; ++i) {
            OmegaTypes.Strategy memory st = vault.getStrategy(ids[i]);
            positionManager.mint(
                plain,
                st.tickLower,
                st.tickUpper,
                st.liquidity,
                type(uint256).max,
                type(uint256).max,
                address(this),
                type(uint256).max,
                ""
            );
        }

        uint256 plainGas = _measureSwap(plain, 61);
        uint256 hooked2 = _measureSwap(keyA, 61);

        // fill pool A to the per-pool cap
        for (uint256 i = 2; i < hook.MAX_STRATEGIES_PER_POOL(); ++i) {
            uint256 id = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(int256(600 * i))), address(this));
            _deposit(alice, id, 50 ether);
        }
        uint256 hookedMax = _measureSwap(keyA, 61);
        uint256 hookedMaxNoObs = _measureSwap(keyA, 10);

        console2.log("swap gas, hookless pool                  ", plainGas);
        console2.log("swap gas, hook + 2 strategies            ", hooked2);
        console2.log("swap gas, hook + 8 strategies            ", hookedMax);
        console2.log("  same, no new oracle observation needed ", hookedMaxNoObs);
        assertLt(hookedMax, plainGas + 60_000, "afterSwap overhead budget");
    }

    /// Warm-up swap, then a measured swap `dt` seconds later. The swap is big enough to move the tick, so the
    /// hook walks every strategy's range. dt >= 60 also makes the oracle write a new observation into a
    /// never-used ring slot (zero -> non-zero SSTORE): the worst case.
    function _measureSwap(PoolKey memory key, uint256 dt) internal returns (uint256 used) {
        _swap(key, true, 1 ether);
        _warp(dt);
        int24 before = _tick(key);
        // storage touched earlier in this test would otherwise be billed as warm, hiding real costs
        vm.cool(address(poolManager));
        vm.cool(address(hook));
        vm.cool(Currency.unwrap(currency0));
        vm.cool(Currency.unwrap(currency1));
        uint256 g = gasleft();
        _swap(key, false, 1 ether);
        used = g - gasleft();
        assertTrue(_tick(key) != before, "the measured swap must move the tick");
    }
}
