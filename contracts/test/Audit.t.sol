// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

import {BaseTest} from "./utils/BaseTest.sol";

import {CuratorHook} from "../src/CuratorHook.sol";
import {OmegaVault} from "../src/OmegaVault.sol";
import {OmegaTypes} from "../src/OmegaTypes.sol";
import {CuratorAutopilot, Scorecard} from "../src/CuratorAutopilot.sol";
import {OmegaLens} from "../src/OmegaLens.sol";
import {IRangePolicy} from "../src/interfaces/IRangePolicy.sol";
import {StaticWidthPolicy} from "../src/policies/StaticWidthPolicy.sol";
import {FullRangePolicy} from "../src/policies/FullRangePolicy.sol";
import {VolatilityPolicy} from "../src/policies/VolatilityPolicy.sol";
import {DemoSwapper} from "../src/demo/DemoSwapper.sol";

/// Adversarial review proofs of concept. Same harness as OmegaFI.t.sol; nothing under src/ is modified.
/// Regression tests for the findings of the independent security review. Each test replays the attack that
/// worked before the fix and checks that it no longer does.
contract AuditTest is BaseTest {
    using StateLibrary for *;

    CuratorHook hook;
    OmegaVault vault;
    CuratorAutopilot autopilot;
    OmegaLens lens;
    StaticWidthPolicy staticPolicy;
    FullRangePolicy fullRange;
    VolatilityPolicy volPolicy;
    DemoSwapper swapper;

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
    address mallory = makeAddr("mallory");
    uint256 agentPk = 0xA11CE;
    address agent;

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
        swapper = new DemoSwapper(poolManager);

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
        _fund(alice, 1_000_000 ether);
        _fund(bob, 1_000_000 ether);
        _fund(address(this), 1_000_000 ether);
        _fund(mallory, 0); // approvals only; each test gives the attacker what it needs
    }

    // ------------------------------------------------------------------ helpers

    function _fund(address who, uint256 amount) internal {
        MockERC20(Currency.unwrap(currency0)).mint(who, amount);
        MockERC20(Currency.unwrap(currency1)).mint(who, amount);
        vm.startPrank(who);
        MockERC20(Currency.unwrap(currency0)).approve(address(vault), type(uint256).max);
        MockERC20(Currency.unwrap(currency1)).approve(address(vault), type(uint256).max);
        MockERC20(Currency.unwrap(currency0)).approve(address(swapper), type(uint256).max);
        MockERC20(Currency.unwrap(currency1)).approve(address(swapper), type(uint256).max);
        vm.stopPrank();
    }

    function _deposit(address who, uint256 id, uint256 amount) internal returns (uint256 shares) {
        if (vault.totalSupply(id) == 0) vault.deposit(id, 1e6, 1e6, 0); // seeded by the curator, as in production
        vm.prank(who);
        (shares,,) = vault.deposit(id, amount, amount, 0);
    }

    /// Exact-input swap by `who`, stopping at `limitTick` (0 amount left over is simply not spent).
    function _swapTo(address who, PoolKey memory key, bool zeroForOne, uint256 amountIn, int24 limitTick) internal {
        vm.prank(who);
        swapper.swap(key, zeroForOne, amountIn, 0, TickMath.getSqrtPriceAtTick(limitTick));
    }

    function _swap(address who, PoolKey memory key, bool zeroForOne, uint256 amountIn) internal {
        vm.prank(who);
        swapper.swap(key, zeroForOne, amountIn, 0, 0);
    }

    function _warp(uint256 dt) internal {
        vm.warp(vm.getBlockTimestamp() + dt);
    }

    function _tick(PoolKey memory key) internal view returns (int24 tick) {
        (, tick,,) = poolManager.getSlot0(key.toId());
    }

    function _bal(Currency c, address who) internal view returns (uint256) {
        return MockERC20(Currency.unwrap(c)).balanceOf(who);
    }

    function _sign(uint256 id, int24 lo, int24 hi, uint64 deadline) internal view returns (bytes memory) {
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(autopilot.signalHash(id, lo, hi, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentPk, digest);
        return abi.encodePacked(r, s, v);
    }

    // ================================================================== C-1 (critical)
    // deposit computed `uint128(liquidity * shares / supply)` unchecked. `shares` comes from the caller's caps,
    // which can be astronomically large, so the liquidity (and the payment) wrapped to ~0 while the full share
    // amount was minted: unlimited shares for 2 wei. Every narrowing cast in the vault is now checked.

    function test_C1_hugeCapsCannotMintUnpaidShares() public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, tight, 50 ether);
        MockERC20(Currency.unwrap(currency0)).mint(mallory, 1000);
        MockERC20(Currency.unwrap(currency1)).mint(mallory, 1000);

        vm.prank(mallory);
        vm.expectRevert();
        vault.deposit(tight, type(uint200).max, type(uint200).max, 0);
        // the exact cap the original exploit used sat right at the 2^128 wrap; sweep around it
        uint256 supply = vault.totalSupply(tight);
        uint128 liq = vault.getStrategy(tight).liquidity;
        for (uint256 k; k < 8; ++k) {
            uint256 wantShares = ((uint256(1) << 128) + k) * supply / liq;
            Scorecard memory c = autopilot.scorecard(tight);
            uint256 cap0 = wantShares * c.amount0 / supply;
            vm.prank(mallory);
            try vault.deposit(tight, cap0, type(uint200).max, 0) returns (uint256, uint256, uint256) {
                revert("a wrapped deposit went through");
            } catch {}
        }
        assertEq(vault.balanceOf(mallory, tight), 0);
    }

    /// Whatever caps a depositor passes, the shares they get are worth no more than what they paid.
    function testFuzz_C1_depositNeverMintsMoreThanItCharges(uint256 cap0, uint256 cap1) public {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, tight, 50 ether);
        cap0 = bound(cap0, 1, type(uint200).max);
        cap1 = bound(cap1, 1, type(uint200).max);
        MockERC20(Currency.unwrap(currency0)).mint(mallory, 10 ether);
        MockERC20(Currency.unwrap(currency1)).mint(mallory, 10 ether);
        uint256 aliceShares = vault.balanceOf(alice, tight);
        (uint256 a0Before, uint256 a1Before) = lens.previewWithdraw(tight, alice, aliceShares);

        vm.prank(mallory);
        try vault.deposit(tight, cap0, cap1, 0) returns (uint256 shares, uint256 paid0, uint256 paid1) {
            assertLe(paid0, 10 ether);
            assertLe(paid1, 10 ether);
            vm.prank(mallory);
            (uint256 out0, uint256 out1) = vault.withdraw(tight, shares, 0, 0, mallory);
            assertLe(out0, paid0, "took out more token0 than paid in");
            assertLe(out1, paid1, "took out more token1 than paid in");
        } catch {}
        (uint256 a0After, uint256 a1After) = lens.previewWithdraw(tight, alice, aliceShares);
        assertGe(a0After, a0Before, "an existing holder lost token0");
        assertGe(a1After, a1Before, "an existing holder lost token1");
    }

    // ================================================================== H-1 (high)
    // An empty pool's price can be set by anyone for free, and the first deposit was priced at it. The first
    // deposit into a strategy is now reserved for its curator (or the owner), and nobody can migrate into a
    // strategy that has no deposits.

    function test_H1_strangerCannotBeFirstIntoAnEmptyPool() public {
        MockERC20(Currency.unwrap(currency0)).mint(mallory, 100 ether);
        _swapTo(mallory, keyB, false, 1, 46_054); // price 1 -> ~100, for free
        assertEq(_tick(keyB), 46_054);

        vm.prank(alice);
        vm.expectRevert(OmegaTypes.NotSeeded.selector);
        lens.previewDeposit(full, 1000 ether, 1000 ether);
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.NotSeeded.selector);
        vault.deposit(full, 1000 ether, 1000 ether, 0);

        uint256 shares = _deposit(alice, tight, 100 ether);
        vm.prank(alice);
        vm.expectRevert(OmegaTypes.NotSeeded.selector);
        vault.migrate(tight, full, shares, 0);
    }

    /// Once a pool has liquidity, a deposit is refused while the price is pushed away from the TWAP.
    function test_H1_depositRefusedAtAPushedPrice() public {
        _deposit(bob, full, 1000 ether);
        _warp(1 hours);
        MockERC20(Currency.unwrap(currency1)).mint(mallory, 100 ether);
        _swap(mallory, keyB, false, 100 ether); // push the price up ~20%
        int24 spot = _tick(keyB);
        assertGt(spot, 1000);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(OmegaTypes.PriceGuard.selector, spot, int24(0)));
        vault.deposit(full, 1000 ether, 1000 ether, 0);
    }

    // ================================================================== H-2 (high)
    // setSigner had no delay, and a signed range overrides the policy at once; a signer could then flip a
    // strategy between two lopsided ranges every cooldown and push its whole balance through the pool.
    // Now: a signer change waits out the upgrade delay once a strategy has LPs, a signed range must hold the TWAP
    // at least a quarter of its width from either edge, and the cooldown is 4 hours.

    function _sum(uint256 id) internal view returns (uint256) {
        Scorecard memory c = autopilot.scorecard(id);
        return c.amount0 + c.amount1;
    }

    function test_H2_signerCannotBeSwappedInWithoutNotice() public {
        uint256 victim = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(6000)), mallory);
        vault.deposit(victim, 1e6, 1e6, 0); // owner seeds
        _deposit(alice, victim, 100 ether);

        vm.prank(mallory);
        autopilot.setSigner(victim, agent);
        assertEq(autopilot.signerOf(victim), address(0), "LPs get two days' notice");
        uint64 deadline = uint64(vm.getBlockTimestamp() + 1);
        bytes memory sig = _sign(victim, -300, 360, deadline);
        vm.expectRevert(CuratorAutopilot.BadSignature.selector);
        autopilot.rebalanceWithSignal(victim, -300, 360, deadline, sig);
    }

    function test_H2_lopsidedRangesAreRejected() public {
        autopilot.setSigner(tight, agent); // before any deposit: immediate
        _deposit(alice, tight, 100 ether);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 1);
        // the two ranges the original attack alternated between
        bytes memory sig = _sign(tight, -120, 39_840, deadline);
        vm.expectRevert(OmegaTypes.BadRange.selector);
        autopilot.rebalanceWithSignal(tight, -120, 39_840, deadline, sig);
        sig = _sign(tight, -39_840, 120, deadline);
        vm.expectRevert(OmegaTypes.BadRange.selector);
        autopilot.rebalanceWithSignal(tight, -39_840, 120, deadline, sig);
    }

    /// The worst a signer the LPs accepted can still do: flip between the two most lopsided ranges the vault
    /// allows, as often as the cooldown allows, with the attacker as the main counterparty in the pool.
    function test_H2_worstCaseChurnIsBounded() public {
        uint256 victim = vault.createStrategy(keyA, staticPolicy, abi.encode(int24(6000)), mallory);
        vm.prank(mallory);
        autopilot.setSigner(victim, agent);
        vault.deposit(victim, 1e6, 1e6, 0);
        _deposit(alice, victim, 100 ether);
        _deposit(bob, victim, 100 ether);
        MockERC20(Currency.unwrap(currency0)).mint(mallory, 2000 ether);
        MockERC20(Currency.unwrap(currency1)).mint(mallory, 2000 ether);
        _deposit(mallory, tight, 2000 ether);
        _warp(1 hours);
        uint256 before = _sum(victim);

        bool up = true;
        uint256 flips;
        for (uint256 h; h < 24; ++h) {
            (,, int24 twap) = hook.observe(keyA.toId(), 30 minutes);
            int24 mid = (twap / 60) * 60;
            // width 1200, TWAP a quarter of the way in from one edge
            (int24 lo, int24 hi) = up ? (mid - 360, mid + 840) : (mid - 840, mid + 360);
            uint64 deadline = uint64(vm.getBlockTimestamp() + 1);
            bytes memory sig = _sign(victim, lo, hi, deadline);
            vm.prank(mallory);
            try autopilot.rebalanceWithSignal(victim, lo, hi, deadline, sig) {
                ++flips;
                up = !up;
            } catch {}
            _warp(1 hours);
        }
        uint256 lost = before - _sum(victim);
        console2.log("H2 flips that went through in 24h", flips);
        console2.log("H2 victim loss in 24h, bps", lost * 10_000 / before);
        assertLe(flips, 7, "one per 4-hour cooldown");
        assertLt(lost * 10_000 / before, 100, "under 1% a day at the very worst");
    }

    // ================================================================== M-1 (medium)
    // checkpoint() reverted if any listed pool was unsettled, and an empty pool can be kept unsettled for free.
    // An unsettled pool's strategies are now recorded as unpriced and nobody else is held up.

    function test_M1_emptyPoolCannotBlockCheckpoints() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        autopilot.checkpoint();
        bool up = true;
        for (uint256 i; i < 5; ++i) {
            _warp(1 hours);
            _swapTo(mallory, keyB, !up, 1, up ? int24(5000) : int24(-5000)); // pool B has no deposits: free
            up = !up;
            vm.prank(keeper);
            autopilot.checkpoint();
        }
        assertEq(autopilot.checkpointCount(tight), 6);
        assertTrue(autopilot.getCheckpoint(tight, 0).hasAlpha, "pool A's history is intact");
    }

    // ================================================================== M-2 (medium)
    // Volatility was an EWMA per swap, so 60 one-wei swaps erased it. It is now sampled once per oracle
    // snapshot (at most once a minute), as the move since the previous snapshot.

    function test_M2_dustSwapsCannotEraseVolatility() public {
        uint256 adaptive =
            vault.createStrategy(keyA, volPolicy, abi.encode(uint32(20), int24(120), int24(6000)), address(this));
        _deposit(alice, adaptive, 100 ether);
        _deposit(bob, wide, 1000 ether);
        for (uint256 i; i < 6; ++i) {
            _swap(address(this), keyA, i % 2 == 0, 60 ether); // ~3% moves
            _warp(10 minutes);
        }
        (, uint32 vol,) = hook.observe(keyA.toId(), 30 minutes);
        assertGt(vol, 30);

        MockERC20(Currency.unwrap(currency0)).mint(mallory, 600);
        for (uint256 i; i < 60; ++i) {
            _swap(mallory, keyA, true, 1);
        }
        (, uint32 afterDust,) = hook.observe(keyA.toId(), 30 minutes);
        assertGe(afterDust, vol * 7 / 8, "sixty dust swaps count as one sample at most");
        // even spread over ten minutes, one dust swap a minute only decays it the way real quiet would
        for (uint256 i; i < 10; ++i) {
            _warp(1 minutes);
            _swap(mallory, keyA, true, 1);
        }
        (, afterDust,) = hook.observe(keyA.toId(), 30 minutes);
        assertGt(afterDust, 0);
    }

    // ================================================================== M-3 (medium)
    // A strategy alone in its pool, out of range, has no price to re-centre on. Before, a rebalance parked all
    // its funds as idle for good. Worse, the empty pool's price could be walked anywhere for free first. The
    // vault now refuses to act on an unanchored price; the position stays put until there is one.

    function test_M3_loneStrategyIsNotMovedOnAMadeUpPrice() public {
        _deposit(alice, tight, 100 ether); // the only liquidity in pool A
        _warp(1 hours);
        _swapTo(address(this), keyA, true, 250 ether, -700); // the market moves 7%: tight is all token0
        uint128 liquidity = vault.getStrategy(tight).liquidity;

        // the attacker walks the empty pool wherever they like and waits for the TWAP to follow
        _swapTo(mallory, keyA, true, 1, -30_000);
        _warp(31 minutes);
        vm.prank(mallory);
        vm.expectRevert(OmegaTypes.PriceUnanchored.selector);
        vault.rebalance(tight);
        vm.expectRevert(OmegaTypes.PriceUnanchored.selector);
        vault.rebalance(tight); // not even the curator
        assertEq(vault.getStrategy(tight).liquidity, liquidity, "still in its range, ready if the price returns");

        // alice can always leave
        uint256 shares = vault.balanceOf(alice, tight);
        vm.prank(alice);
        (uint256 out0,) = vault.withdraw(tight, shares, 0, 0, alice);
        assertGt(out0, 190 ether);
    }
}
