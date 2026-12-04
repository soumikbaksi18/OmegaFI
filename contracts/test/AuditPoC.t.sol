// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Tests that came out of the 2026-12-04 audit. Two groups:
//
//   test_fixed_*  regression tests. Each one runs an attack that used to work and asserts that it no longer does.
//   test_open_*   problems that are still there because fixing them needs a design decision (see todos.md at the
//                 repo root). Each one PASSES WHILE THE PROBLEM EXISTS and logs what it costs. When a decision is
//                 implemented, the matching test should start failing: turn it into a regression test then.
//
//   forge test --match-path test/AuditPoC.t.sol -vv
//
// Conventions: alice and bob are ordinary LPs, `attacker` is anyone. Tokens are 18/18 decimals at price 1.
// "exit value" is what an LP would receive by withdrawing everything, valued at the market price.

import {console2} from "forge-std/console2.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {CurrencySettler} from "@openzeppelin/uniswap-hooks/src/utils/CurrencySettler.sol";

import {BaseTest} from "./utils/BaseTest.sol";

import {CuratorHook} from "../src/CuratorHook.sol";
import {CuratorAutopilot, Scorecard} from "../src/CuratorAutopilot.sol";
import {IRangePolicy, RangeContext} from "../src/interfaces/IRangePolicy.sol";
import {StaticWidthPolicy} from "../src/policies/StaticWidthPolicy.sol";
import {FullRangePolicy} from "../src/policies/FullRangePolicy.sol";
import {DemoSwapper} from "../src/demo/DemoSwapper.sol";

/// Donates to a pool on behalf of the caller (PoolManager.donate is permissionless).
contract Donor is IUnlockCallback {
    using CurrencySettler for Currency;

    IPoolManager immutable pm;

    constructor(IPoolManager _pm) {
        pm = _pm;
    }

    function donate(PoolKey calldata key, uint256 a0, uint256 a1) external {
        pm.unlock(abi.encode(msg.sender, key, a0, a1));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (address payer, PoolKey memory key, uint256 a0, uint256 a1) =
            abi.decode(data, (address, PoolKey, uint256, uint256));
        pm.donate(key, a0, a1, "");
        key.currency0.settle(pm, payer, a0, false);
        key.currency1.settle(pm, payer, a1, false);
        return "";
    }
}

/// A policy the owner never approved: it parks the range far away from the price.
contract FarAwayPolicy is IRangePolicy {
    function computeRange(RangeContext calldata ctx, bytes calldata) external pure returns (int24, int24) {
        return (ctx.twapTick + 6000, ctx.twapTick + 6060);
    }

    function name() external pure returns (string memory) {
        return "FarAway";
    }
}

contract AuditPoC is BaseTest {
    using StateLibrary for IPoolManager;

    CuratorHook hook;
    CuratorAutopilot autopilot;
    StaticWidthPolicy staticPolicy;
    FullRangePolicy fullRange;
    DemoSwapper swapper;
    Donor donor;

    Currency currency0;
    Currency currency1;
    PoolKey keyA; // 0.30%, spacing 60
    PoolKey keyB; // 0.05%, spacing 10
    uint256 wide; // pool A, +-6000 ticks
    uint256 tight; // pool A, +-600 ticks
    uint256 full; // pool B, full range

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address attacker = makeAddr("attacker");
    uint256 agentPk = 0xA11CE;
    address agent;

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
        autopilot.setPolicyAllowed(staticPolicy, true);
        autopilot.setPolicyAllowed(fullRange, true);
        swapper = new DemoSwapper(poolManager);
        donor = new Donor(poolManager);

        keyA = PoolKey(currency0, currency1, 3000, 60, IHooks(hook));
        keyB = PoolKey(currency0, currency1, 500, 10, IHooks(hook));
        poolManager.initialize(keyA, Constants.SQRT_PRICE_1_1);
        poolManager.initialize(keyB, Constants.SQRT_PRICE_1_1);

        wide = hook.createStrategy(keyA, staticPolicy, abi.encode(int24(6000)), address(this));
        tight = hook.createStrategy(keyA, staticPolicy, abi.encode(int24(600)), address(this));
        full = hook.createStrategy(keyB, fullRange, "", address(this));
        autopilot.checkpointAll();

        agent = vm.addr(agentPk);
        _fund(alice);
        _fund(bob);
        _fund(attacker);
        _fund(address(this));
    }

    // ------------------------------------------------------------------ helpers

    function _fund(address who) internal {
        MockERC20 t0 = MockERC20(Currency.unwrap(currency0));
        MockERC20 t1 = MockERC20(Currency.unwrap(currency1));
        t0.mint(who, 1e9 ether);
        t1.mint(who, 1e9 ether);
        vm.startPrank(who);
        t0.approve(address(hook), type(uint256).max);
        t1.approve(address(hook), type(uint256).max);
        t0.approve(address(swapper), type(uint256).max);
        t1.approve(address(swapper), type(uint256).max);
        t0.approve(address(donor), type(uint256).max);
        t1.approve(address(donor), type(uint256).max);
        vm.stopPrank();
    }

    /// Move the clock. Never `vm.warp(block.timestamp + dt)`: under via_ir the timestamp is read once per function.
    function _skip(uint256 dt) internal {
        vm.warp(vm.getBlockTimestamp() + dt);
    }

    function _deposit(address who, uint256 id, uint256 amount) internal returns (uint256 shares) {
        vm.prank(who);
        (shares,,) = hook.deposit(id, amount, amount, 0);
    }

    function _swapAs(address who, PoolKey memory key, bool zeroForOne, uint256 amountIn) internal returns (uint256) {
        vm.prank(who);
        return swapper.swap(key, zeroForOne, amountIn, 0, 0);
    }

    function _tick(PoolKey memory key) internal view returns (int24 tick) {
        (, tick,,) = poolManager.getSlot0(key.toId());
    }

    function _sqrtP(PoolKey memory key) internal view returns (uint160 p) {
        (p,,,) = poolManager.getSlot0(key.toId());
    }

    function _twap(PoolKey memory key) internal view returns (int24 twap) {
        (,, twap) = hook.oracle(key.toId());
    }

    /// Swap as `who` until the pool price is exactly `target`; they pay or receive whatever that takes.
    function _moveTo(address who, PoolKey memory key, uint160 target) internal {
        uint160 cur = _sqrtP(key);
        if (cur == target) return;
        vm.prank(who);
        swapper.swap(key, target < cur, 1e30, 0, target);
    }

    function _moveToTick(address who, PoolKey memory key, int24 t) internal {
        _moveTo(who, key, TickMath.getSqrtPriceAtTick(t));
    }

    function _bals(address who) internal view returns (uint256 b0, uint256 b1) {
        b0 = MockERC20(Currency.unwrap(currency0)).balanceOf(who);
        b1 = MockERC20(Currency.unwrap(currency1)).balanceOf(who);
    }

    /// Value of (a0, a1) in token1 at a reference price.
    function _val(uint256 a0, uint256 a1, uint160 sqrtP) internal pure returns (uint256) {
        return FullMath.mulDiv(a0, FullMath.mulDiv(sqrtP, sqrtP, 1 << 64), 1 << 128) + a1;
    }

    function _wealth(address who, uint160 sqrtP) internal view returns (uint256) {
        (uint256 b0, uint256 b1) = _bals(who);
        return _val(b0, b1, sqrtP);
    }

    /// What `who` would receive by withdrawing everything from `id` right now, valued at `sqrtP`.
    function _exitValue(address who, uint256 id, uint160 sqrtP) internal returns (uint256 v) {
        uint256 snap = vm.snapshotState();
        uint256 sh = hook.balanceOf(who, id);
        vm.prank(who);
        (uint256 a0, uint256 a1) = hook.withdraw(id, sh, 0, 0, who);
        v = _val(a0, a1, sqrtP);
        vm.revertToState(snap);
    }

    function _e(uint256 x) internal pure returns (string memory) {
        string memory f = vm.toString((x % 1e18) / 1e14);
        while (bytes(f).length < 4) f = string.concat("0", f);
        return string.concat(vm.toString(x / 1e18), ".", f);
    }

    function _ei(int256 x) internal pure returns (string memory) {
        return x < 0 ? string.concat("-", _e(uint256(-x))) : _e(uint256(x));
    }

    /// (a - b) / b as a percentage with two decimals.
    function _pct(uint256 a, uint256 b) internal pure returns (string memory) {
        bool neg = a < b;
        uint256 bps = (neg ? b - a : a - b) * 10_000 / b;
        string memory f = vm.toString(bps % 100);
        if (bytes(f).length < 2) f = string.concat("0", f);
        return string.concat(neg ? "-" : "+", vm.toString(bps / 100), ".", f, "%");
    }

    function _sign(uint256 id, int24 lo, int24 hi, uint64 deadline) internal view returns (bytes memory) {
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(autopilot.signalHash(id, lo, hi, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentPk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signal(uint256 id, int24 lo, int24 hi) internal {
        uint64 deadline = uint64(vm.getBlockTimestamp() + 10 minutes);
        bytes memory sig = _sign(id, lo, hi, deadline);
        vm.prank(attacker);
        autopilot.rebalanceWithSignal(id, lo, hi, deadline, sig);
    }

    /// Pool B the way 01_DeployOmega seeds it: two narrow strategies and nothing else.
    function _narrowPoolB() internal returns (uint256 pilot, uint256 adaptive) {
        pilot = hook.createStrategy(keyB, staticPolicy, abi.encode(int24(400)), address(this));
        adaptive = hook.createStrategy(keyB, staticPolicy, abi.encode(int24(600)), address(this));
        _deposit(alice, pilot, 100 ether);
        _deposit(bob, adaptive, 100 ether);
        // ordinary two-way flow, so the strategies hold fee dust in both tokens
        for (uint256 i; i < 3; ++i) {
            _skip(10 minutes);
            _swapAs(address(this), keyB, true, 1 ether);
            _skip(10 minutes);
            _swapAs(address(this), keyB, false, 1 ether);
        }
        // The market rises 7% and arbitrage moves the pool to tick 700: both ranges are now below the price.
        _skip(1 hours);
        _moveToTick(address(this), keyB, 700);
        _skip(1 hours);
    }

    // =================================================================================================
    //                                              FIXED
    // =================================================================================================

    // ------------------------------------------------------------------ dead pools

    /// Was: with every strategy in a pool out of range, the attacker moved the pool price for free, waited for
    /// the TWAP to follow, made a strategy rebalance around the fake price and sold into it (60% of the strategy).
    /// Now: a pool with no liquidity in range has no trusted price, so rebalancing in it is refused.
    function test_fixed_freePriceWalk_rebalanceRefusesDeadPool() public {
        (uint256 pilot,) = _narrowPoolB();
        uint160 market = _sqrtP(keyB);
        uint256 aliceBefore = _exitValue(alice, pilot, market);
        assertEq(poolManager.getLiquidity(keyB.toId()), 0, "pool B has no active liquidity");

        // the walk is still free ...
        (uint256 a0, uint256 a1) = _bals(attacker);
        _moveToTick(attacker, keyB, 10_000);
        (uint256 b0, uint256 b1) = _bals(attacker);
        assertEq(a0, b0);
        assertEq(a1, b1);
        _skip(31 minutes);
        _moveToTick(attacker, keyB, 10_450);

        // ... but it no longer leads anywhere
        vm.prank(attacker);
        vm.expectRevert(CuratorHook.DeadPool.selector);
        hook.rebalance(pilot);
        assertEq(_exitValue(alice, pilot, market), aliceBefore, "alice is untouched");
    }

    /// The same fake price must not be usable to mint shares against a strategy's holders either.
    function test_fixed_freePriceWalk_migrateRefusesDeadPool() public {
        (uint256 pilot,) = _narrowPoolB();
        _deposit(bob, wide, 1000 ether);
        _moveToTick(attacker, keyB, 10_000);
        _skip(31 minutes);

        vm.startPrank(attacker);
        (uint256 sh,,) = hook.deposit(wide, 100 ether, 100 ether, 0);
        vm.expectRevert(CuratorHook.DeadPool.selector);
        hook.migrate(wide, pilot, sh, 0);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ migrate pricing

    /// One transaction, no time passing: deposit into `from`, push `pushed`'s spot to the edge of the guard,
    /// migrate into `to`, push back, withdraw. Returns the attacker's profit at the market price.
    function _migrateRound(uint256 from, uint256 to, PoolKey memory pushed, uint256 perSide, int24 push)
        internal
        returns (int256 profit)
    {
        uint160 market = _sqrtP(pushed);
        uint256 w = _wealth(attacker, market);
        vm.prank(attacker);
        (uint256 sh,,) = hook.deposit(from, perSide, perSide, 0);
        _moveToTick(attacker, pushed, push);
        vm.prank(attacker);
        uint256 out = hook.migrate(from, to, sh, 0);
        _moveTo(attacker, pushed, market);
        vm.prank(attacker);
        hook.withdraw(to, out, 0, 0, attacker);
        profit = int256(_wealth(attacker, market)) - int256(w);
    }

    /// Was: the incoming bundle was valued at spot, which can sit 500 ticks from the TWAP for one transaction.
    /// One round took 1.9% of the destination, 20 rounds in one block took 38%.
    /// Now: the bundle is valued at spot and at the TWAP and the lower result wins.
    function test_fixed_migratePushedSpot_attackerLoses() public {
        uint256 pilot = hook.createStrategy(keyB, staticPolicy, abi.encode(int24(400)), address(this));
        _deposit(alice, pilot, 100 ether); // narrow strategy in pool B
        _deposit(bob, full, 1000 ether); // pool B
        _deposit(alice, tight, 100 ether); // narrow strategy in pool A
        _deposit(bob, wide, 1000 ether); // pool A
        _skip(1 hours);
        uint160 market = _sqrtP(keyA);

        // every direction: from, to, the pool whose spot is pushed
        uint256[2][4] memory routes = [[wide, pilot], [pilot, wide], [wide, tight], [tight, wide]];
        uint256[3] memory sizes = [uint256(100 ether), 10_000 ether, 100_000 ether];
        int256 best = type(int256).min;
        for (uint256 r; r < routes.length; ++r) {
            for (uint256 p; p < 4; ++p) {
                PoolKey memory pushed = p < 2 ? keyA : keyB;
                int24 push = p % 2 == 0 ? int24(-495) : int24(495);
                for (uint256 i; i < sizes.length; ++i) {
                    uint256 snap = vm.snapshotState();
                    uint256 a1 = _exitValue(alice, pilot, market) + _exitValue(alice, tight, market);
                    uint256 b1 = _exitValue(bob, full, market) + _exitValue(bob, wide, market);
                    int256 profit = _migrateRound(routes[r][0], routes[r][1], pushed, sizes[i], push);
                    if (profit > best) best = profit;
                    // LPs are not left worse off (a few wei of rounding at most)
                    assertGe(_exitValue(alice, pilot, market) + _exitValue(alice, tight, market) + 1e6, a1, "alice");
                    assertGe(_exitValue(bob, full, market) + _exitValue(bob, wide, market) + 1e6, b1, "bob");
                    vm.revertToState(snap);
                }
            }
        }
        console2.log("best attacker result over 48 variants:", _ei(best));
        assertLe(best, 0, "no variant is profitable");
    }

    function test_fixed_migratePushedSpot_twentyRoundsOneBlock() public {
        uint256 pilot = hook.createStrategy(keyB, staticPolicy, abi.encode(int24(400)), address(this));
        _deposit(alice, pilot, 100 ether);
        _deposit(bob, full, 1000 ether);
        _deposit(bob, wide, 1000 ether);
        _skip(1 hours);
        uint160 market = _sqrtP(keyB);
        uint256 aliceBefore = _exitValue(alice, pilot, market);

        int256 total;
        for (uint256 i; i < 20; ++i) {
            total += _migrateRound(wide, pilot, keyB, 10_000 ether, i % 2 == 0 ? int24(-495) : int24(495));
        }
        uint256 aliceAfter = _exitValue(alice, pilot, market);
        console2.log("alice exit value:", _e(aliceBefore), "->", _e(aliceAfter));
        console2.log("attacker result:", _ei(total));
        assertLt(total, 0, "the attacker pays for every round");
        assertGe(aliceAfter, aliceBefore, "and alice is not diluted");
    }

    /// The autopilot's quote is what the web app shows and what auto-follow measures against, so it has to be
    /// the number the hook actually mints, including fees not collected yet.
    function test_fixed_quoteMigrateMatchesTheHook() public {
        uint256 pilot = hook.createStrategy(keyB, staticPolicy, abi.encode(int24(400)), address(this));
        _deposit(alice, wide, 100 ether);
        _deposit(alice, tight, 50 ether);
        _deposit(bob, tight, 100 ether);
        _deposit(bob, pilot, 100 ether);
        _deposit(bob, full, 1000 ether);
        for (uint256 i; i < 6; ++i) {
            _skip(7 minutes);
            _swapAs(address(this), keyA, i % 2 == 0, 4 ether);
            _swapAs(address(this), keyB, i % 2 == 1, 3 ether);
        }
        _skip(3 minutes);
        _swapAs(address(this), keyA, true, 9 ether); // leave spot away from the TWAP, with fees uncollected
        _swapAs(address(this), keyB, false, 7 ether);

        uint256[2][3] memory routes = [[wide, tight], [tight, pilot], [wide, pilot]];
        for (uint256 r; r < routes.length; ++r) {
            uint256 snap = vm.snapshotState();
            uint256 shares = hook.balanceOf(alice, routes[r][0]) / 3;
            (uint256 quoted, uint256 fair) = autopilot.quoteMigrate(routes[r][0], routes[r][1], shares);
            vm.prank(alice);
            uint256 minted = hook.migrate(routes[r][0], routes[r][1], shares, 0);
            assertEq(quoted, minted, "quote == what the hook mints");
            assertApproxEqRel(fair, minted, 1e16, "and the TWAP-priced value is close in a calm market");
            vm.revertToState(snap);
        }
    }

    // ------------------------------------------------------------------ signed ranges

    /// Was: the signer alternated two lopsided ranges while pushing spot; each rebalance swapped nearly everything
    /// up to 1,000 ticks past the pushed price. Ten signals in one block took 23% of the strategy.
    /// Now: the rebalance swap may not trade outside the guard band around the TWAP.
    function test_fixed_signerCannotDrainThroughTheSwap() public {
        uint256 pilot = hook.createStrategy(keyB, staticPolicy, abi.encode(int24(400)), address(this));
        autopilot.setSigner(pilot, agent); // before any deposit: immediate
        _deposit(alice, pilot, 100 ether);
        _deposit(bob, full, 1000 ether);
        _skip(1 hours);

        uint160 market = _sqrtP(keyB);
        uint256 aliceBefore = _exitValue(alice, pilot, market);
        uint256 w = _wealth(attacker, market);
        for (uint256 i; i < 5; ++i) {
            _moveToTick(attacker, keyB, 495);
            _signal(pilot, -10, 39_990);
            _moveTo(attacker, keyB, market);
            _moveToTick(attacker, keyB, -495);
            _signal(pilot, -39_990, 10);
            _moveTo(attacker, keyB, market);
        }
        uint256 aliceAfter = _exitValue(alice, pilot, market);
        int256 profit = int256(_wealth(attacker, market)) - int256(w);
        console2.log("alice exit value:", _e(aliceBefore), "->", _e(aliceAfter));
        console2.log("attacker result:", _ei(profit));
        assertLe(profit, 0, "ten signals no longer pay");
        assertGe(aliceAfter, aliceBefore, "and alice keeps her value");
    }

    /// Was: the curator could install a signer at any moment and steer the range at once, which made the
    /// two-day upgrade timelock optional. Now a signer installed after the first deposit waits out the same delay.
    function test_fixed_signerInstallIsTimelocked() public {
        _deposit(alice, tight, 100 ether);
        autopilot.setSigner(tight, agent);
        assertEq(autopilot.signerOf(tight), address(0), "not active yet");

        uint64 deadline = uint64(vm.getBlockTimestamp() + 3 days);
        bytes memory sig = _sign(tight, -300, 360, deadline);
        vm.expectRevert(CuratorAutopilot.BadSignature.selector);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);

        vm.expectRevert(CuratorAutopilot.UpgradeNotReady.selector);
        autopilot.executeSigner(tight);
        (uint256 best,,) = autopilot.recommend(wide);
        assertEq(best, wide, "a strategy with a signer change pending is not recommended");

        _skip(2 days);
        vm.prank(bob); // anyone may apply it once it has matured
        autopilot.executeSigner(tight);
        assertEq(autopilot.signerOf(tight), agent);
        autopilot.rebalanceWithSignal(tight, -300, 360, deadline, sig);

        // taking a signer away is immediate
        autopilot.setSigner(tight, address(0));
        assertEq(autopilot.signerOf(tight), address(0));
    }

    // ------------------------------------------------------------------ rebalance

    /// Was: each of the two swap passes could run 500 ticks past wherever spot stood, so a rebalance could end
    /// up to 1,000 ticks beyond an already pushed price. Now the limit is the edge of the guard band itself.
    function test_fixed_rebalanceSwapStaysInsideTheGuardBand() public {
        _deposit(alice, tight, 1000 ether);
        _deposit(bob, wide, 1000 ether);
        _skip(1 hours);
        _moveToTick(address(this), keyA, -700); // tight is out of range
        _skip(31 minutes);
        int24 twap = _twap(keyA);

        _moveToTick(attacker, keyA, twap - 495); // pushed to the edge before the rebalance
        vm.prank(attacker);
        hook.rebalance(tight);
        int24 afterTick = _tick(keyA);
        console2.log("twap, pool tick after the rebalance:");
        console2.logInt(twap);
        console2.logInt(afterTick);
        assertGe(afterTick, twap - 500, "never further than the band");
    }

    /// Was: rebalance() applied whatever range a policy returned, and any contract could be a policy.
    /// Now the range must contain the TWAP, and a curator can only upgrade to a policy the owner approved.
    function test_fixed_policyRangesAreChecked() public {
        FarAwayPolicy far = new FarAwayPolicy();
        vm.expectRevert(CuratorAutopilot.PolicyNotAllowed.selector);
        autopilot.proposeUpgrade(tight, far, "");

        vm.prank(bob);
        vm.expectRevert(CuratorAutopilot.NotOwner.selector);
        autopilot.setPolicyAllowed(far, true);

        // even an approved policy cannot park the range away from the price
        autopilot.setPolicyAllowed(far, true);
        _deposit(alice, tight, 100 ether);
        autopilot.proposeUpgrade(tight, far, "");
        _skip(2 days);
        autopilot.executeUpgrade(tight);
        vm.expectRevert(CuratorHook.BadRange.selector);
        hook.rebalance(tight);

        // and an approval can be withdrawn while an upgrade is pending
        autopilot.proposeUpgrade(wide, far, "");
        autopilot.setPolicyAllowed(far, false);
        _skip(2 days);
        vm.expectRevert(CuratorAutopilot.PolicyNotAllowed.selector);
        autopilot.executeUpgrade(wide);
    }

    /// Was: the owner could set any guard at once, including none. Now it stays within fixed bounds.
    function test_fixed_guardCannotBeSwitchedOff() public {
        vm.expectRevert(CuratorHook.BadGuard.selector);
        hook.setGuard(0, 500);
        vm.expectRevert(CuratorHook.BadGuard.selector);
        hook.setGuard(30 minutes, 501);
        vm.expectRevert(CuratorHook.BadGuard.selector);
        hook.setGuard(30 minutes, 0);
        vm.expectRevert(CuratorHook.BadGuard.selector);
        hook.setGuard(30 minutes, -1);
        hook.setGuard(10 minutes, 100); // tightening is fine
        (uint32 window, int24 maxDeviation) = hook.guard();
        assertEq(window, 10 minutes);
        assertEq(maxDeviation, 100);
    }

    // ------------------------------------------------------------------ auto-follow

    function _followSetup() internal {
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _skip(1 hours);
        _moveToTick(address(this), keyA, -700); // market falls: tight is out of range and stops earning
        for (uint256 i; i < 9; ++i) {
            _skip(1 hours);
            uint256 out = _swapAs(address(this), keyA, true, 3 ether);
            _swapAs(address(this), keyA, false, out);
            autopilot.checkpointAll();
        }
        _skip(10 minutes);
        (uint256 best,,) = autopilot.recommend(tight);
        assertEq(best, wide, "wide is the measured winner");
    }

    /// Was: follow() migrated the user with minSharesOut = 0, so whoever called it could push spot first and
    /// keep 2.1% of the user's position. Now the user's own slippage limit is enforced against the TWAP value.
    function test_fixed_autoFollowSandwichReverts() public {
        _followSetup();
        vm.prank(alice);
        autopilot.setAutoFollow(true, 100, 50, 1 days, ALL); // at most 0.5% slippage
        uint160 market = _sqrtP(keyA);
        int24 twap = _twap(keyA);
        uint256 before = _exitValue(alice, tight, market);

        // attacker: own most of the destination, push spot, trigger the follow
        uint256 snap = vm.snapshotState();
        vm.prank(attacker);
        hook.deposit(wide, 100_000 ether, 100_000 ether, 0);
        _moveToTick(attacker, keyA, twap - 495);
        vm.prank(attacker);
        vm.expectRevert(CuratorHook.Slippage.selector);
        autopilot.follow(alice, tight);
        vm.revertToState(snap);

        // an honest keeper still gets it through
        vm.prank(bob);
        autopilot.follow(alice, tight);
        uint256 honest = _exitValue(alice, wide, market);
        console2.log("alice before / after an honest follow:", _e(before), _e(honest));
        assertApproxEqRel(honest, before, 5e15, "within her 0.5%");
    }

    /// Was: the app showed sliders for slippage, cooldown and allowed strategies, but none of them existed
    /// on-chain. Now they are the user's stored rules and follow() checks each one.
    function test_fixed_autoFollowEnforcesTheUsersRules() public {
        _followSetup();

        // rules are validated when they are saved
        vm.startPrank(alice);
        vm.expectRevert(CuratorAutopilot.BadConfig.selector);
        autopilot.setAutoFollow(true, 100, 1001, 1 days, ALL); // more than 10% slippage
        vm.expectRevert(CuratorAutopilot.BadConfig.selector);
        autopilot.setAutoFollow(true, 100, 50, 59 minutes, ALL); // cooldown under an hour

        // allowed strategies: wide is not on alice's list
        autopilot.setAutoFollow(true, 100, 50, 3 days, uint32(1 << tight));
        vm.stopPrank();
        vm.expectRevert(CuratorAutopilot.NoBetterStrategy.selector);
        autopilot.follow(alice, tight);

        // now it is
        vm.prank(alice);
        autopilot.setAutoFollow(true, 100, 50, 3 days, uint32(1 << wide));
        (uint256 toId,) = autopilot.follow(alice, tight);
        assertEq(toId, wide);

        // her own cooldown, not a fixed day
        _skip(2 days);
        vm.expectRevert(CuratorAutopilot.Cooldown.selector);
        autopilot.follow(alice, wide);
    }

    // ------------------------------------------------------------------ scorecards

    /// Was: fee APR was annualised over whatever history existed, so a fresh deployment showed millions of
    /// percent and a single block of fees could steer recommend(). Now it reads 0 until one interval has passed.
    function test_fixed_feeAprNeedsAFullInterval() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, tight, 100 ether);
        _skip(10 minutes);
        _swapAs(address(this), keyA, true, 5 ether);
        _swapAs(address(this), keyA, false, 5 ether);

        Scorecard memory c = autopilot.scorecard(tight);
        assertEq(c.window, 10 minutes);
        assertEq(c.feeAprBps, 0, "ten minutes of history is not an APR");
        (uint256 best,,) = autopilot.recommend(wide);
        assertEq(best, wide, "and nothing is recommended on it");

        _skip(50 minutes);
        assertGt(autopilot.scorecard(tight).feeAprBps, 0, "an hour is");
    }

    // =================================================================================================
    //                                 OPEN: see todos.md at the repo root
    // =================================================================================================

    /// todos.md #1. The dead-pool check above fails closed: once the market leaves every range in a pool,
    /// nobody can rebalance there, honest keeper and curator included. LPs can still withdraw.
    function test_open_deadPoolStrategiesAreStuck() public {
        (uint256 pilot,) = _narrowPoolB();
        vm.expectRevert(CuratorHook.DeadPool.selector);
        hook.rebalance(pilot); // the curator

        uint256 sh = hook.balanceOf(alice, pilot);
        vm.prank(alice);
        (uint256 a0, uint256 a1) = hook.withdraw(pilot, sh, 0, 0, alice);
        console2.log("alice can still withdraw (token0, token1):", _e(a0), _e(a1));
        assertGt(a1, 0);
    }

    /// todos.md #2. No price push on the victim's pool at all: migrate a lopsided bundle in, withdraw pro-rata
    /// out. The victims keep their value, but most of their working liquidity has been swapped for idle tokens,
    /// and because the strategy is still "in range" only the curator may rebalance it.
    function test_open_migrateHollowsOutDestination() public {
        uint256 pilot = hook.createStrategy(keyB, staticPolicy, abi.encode(int24(400)), address(this));
        _deposit(alice, pilot, 100 ether); // victim, pool B
        _deposit(bob, tight, 100 ether); // pool A
        _deposit(bob, wide, 1000 ether);
        _skip(1 hours);

        uint160 market = _sqrtP(keyB);
        uint256 aliceBefore = _exitValue(alice, pilot, market);
        uint128 liqBefore = hook.getStrategy(pilot).liquidity;
        uint256 w = _wealth(attacker, market);

        _moveToTick(attacker, keyA, -495); // pool A only: tight is now ~90% token0
        vm.prank(attacker);
        (uint256 sh,,) = hook.deposit(tight, 50_000 ether, 50_000 ether, 0);
        vm.prank(attacker);
        uint256 out = hook.migrate(tight, pilot, sh, 0);
        vm.prank(attacker);
        hook.withdraw(pilot, out, 0, 0, attacker);
        _moveTo(attacker, keyA, market);

        CuratorHook.Strategy memory s = hook.getStrategy(pilot);
        console2.log("victim strategy liquidity before / after:", liqBefore, s.liquidity);
        console2.log("victim strategy idle token0 / token1 after:", _e(s.idle0), _e(s.idle1));
        console2.log("alice exit value:", _e(aliceBefore), "->", _e(_exitValue(alice, pilot, market)));
        console2.log("still in range:", autopilot.scorecard(pilot).inRange);
        console2.log("attacker net cost:", _ei(int256(w) - int256(_wealth(attacker, market))));
        assertLt(s.liquidity, liqBefore / 4, "three quarters of the working liquidity is gone");
    }

    /// The market falls 6.8%, `victim` goes out of range, 31 minutes pass, someone calls rebalance() and then,
    /// in the same transaction, trades the pool back to the market price.
    function _rebalanceScenario(uint256 victim, uint256 other) internal {
        _skip(1 hours);
        _moveToTick(address(this), keyA, -700);
        _skip(31 minutes);
        uint160 market = _sqrtP(keyA);
        uint256 before = _exitValue(alice, victim, market);
        uint256 bobBefore = _exitValue(bob, other, market);

        uint256 w = _wealth(attacker, market);
        vm.prank(attacker);
        hook.rebalance(victim);
        int24 afterRebalance = _tick(keyA);
        CuratorHook.Strategy memory s = hook.getStrategy(victim);
        uint256 idle = _val(s.idle0, s.idle1, market);
        _moveTo(attacker, keyA, market);
        uint256 afterArb = _exitValue(alice, victim, market);

        console2.log("  market tick -700; pool tick right after the rebalance:");
        console2.logInt(afterRebalance);
        console2.log("  left idle by the rebalance:", _e(idle), "of", _e(before));
        console2.log("  alice (rebalanced strategy):", _e(before), "->", _e(afterArb));
        console2.log("  alice change:", _pct(afterArb, before));
        console2.log("  bob (other strategy):", _e(bobBefore), "->", _e(_exitValue(bob, other, market)));
        console2.log("  caller's back-run profit:", _ei(int256(_wealth(attacker, market)) - int256(w)));
        assertLt(afterRebalance, -1000, "the hook's own swap moved the pool more than 300 ticks");
        assertGt(idle, before / 20, "and still left more than 5% of the strategy idle");
    }

    /// todos.md #3. The rebalance swap goes through the strategy's own pool, where the only counterparties are
    /// its sibling strategies. Pool A in the proportions 01_DeployOmega seeds: Wide +-3000 at 206, Tight at 134.
    function test_open_rebalanceSwap_deployedProportions() public {
        uint256 wide3k = hook.createStrategy(keyA, staticPolicy, abi.encode(int24(3000)), address(this));
        _deposit(alice, tight, 134 ether);
        _deposit(bob, wide3k, 206 ether);
        _rebalanceScenario(tight, wide3k);
    }

    function test_open_rebalanceSwap_strategyAsBigAsItsPool() public {
        _deposit(alice, tight, 1000 ether);
        _deposit(bob, wide, 1000 ether);
        _rebalanceScenario(tight, wide);
    }

    /// todos.md #5. recommend() ranks by fee APR over a short window. A donation counts as fees, and whoever
    /// holds most of a strategy gets most of it back, so the ranking can be set for one transaction at almost
    /// no cost. The user's slippage limit and allowed list bound the damage; the ranking itself is still steerable.
    function test_open_donationFlipsRecommendation() public {
        _deposit(alice, wide, 100 ether);
        _deposit(bob, full, 100 ether);
        vm.prank(alice);
        autopilot.setAutoFollow(true, 500, 50, 1 days, ALL); // "only move me for +5% APR"

        // nine hours of real volume in pool A; pool B sees none
        for (uint256 i; i < 9; ++i) {
            _skip(1 hours);
            uint256 out = _swapAs(address(this), keyA, true, 3 ether);
            _swapAs(address(this), keyA, false, out);
            autopilot.checkpointAll();
        }
        _skip(10 minutes);
        (uint256 best,,) = autopilot.recommend(wide);
        assertEq(best, wide, "before: alice is already in the best strategy");

        uint160 market = _sqrtP(keyA);
        uint256 w = _wealth(attacker, market);
        vm.startPrank(attacker);
        (uint256 sh,,) = hook.deposit(full, 10_000 ether, 10_000 ether, 0);
        donor.donate(keyB, 20 ether, 20 ether);
        (uint256 toId,) = autopilot.follow(alice, wide);
        hook.withdraw(full, sh, 0, 0, attacker);
        vm.stopPrank();

        console2.log("alice was moved to strategy", toId, "(full range, in the pool with no volume)");
        console2.log("attacker net cost:", _ei(int256(w) - int256(_wealth(attacker, market))));
        assertEq(toId, full);
        assertEq(hook.balanceOf(alice, wide), 0);
    }

    /// todos.md #7. volTicks is an average of the tick move per swap, not per unit of time: the same trade reads
    /// as high or low volatility depending on how it is split, and dust swaps reset it.
    function test_open_volatilityDependsOnHowTradesAreSplit() public {
        _deposit(alice, full, 1000 ether);
        for (uint256 i; i < 20; ++i) {
            _skip(1 minutes);
            _swapAs(address(this), keyB, i % 2 == 0, 1 ether);
        }
        (, uint32 ordinary,) = hook.oracle(keyB.toId());

        uint256 snap = vm.snapshotState();
        _swapAs(attacker, keyB, true, 200 ether);
        (, uint32 oneSwap,) = hook.oracle(keyB.toId());
        vm.revertToState(snap);

        for (uint256 i; i < 200; ++i) {
            _swapAs(attacker, keyB, true, 1 ether);
        }
        (, uint32 split,) = hook.oracle(keyB.toId());
        for (uint256 i; i < 40; ++i) {
            _swapAs(attacker, keyB, i % 2 == 0, 1000);
        }
        (, uint32 afterDust,) = hook.oracle(keyB.toId());

        console2.log("volTicks after ordinary flow:", ordinary);
        console2.log("after one 200-token swap:", oneSwap);
        console2.log("after the same 200 tokens as 200 swaps:", split);
        console2.log("after 40 dust swaps:", afterDust);
        assertGt(oneSwap, split * 10);
        assertEq(afterDust, 0);
    }
}
