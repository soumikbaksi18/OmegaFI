// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint128} from "@uniswap/v4-core/src/libraries/FixedPoint128.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

import {CuratorHook} from "./CuratorHook.sol";
import {IRangePolicy, RangeContext} from "./interfaces/IRangePolicy.sol";

/// @notice A strategy's measured performance, computed from on-chain data only.
struct Scorecard {
    uint256 feeAprBps; // fees earned / capital, annualised over `window`; 0 until one checkpoint interval has passed
    uint256 timeInRangeBps; // share of tracked time the position was earning, over `window`
    uint32 volTicks; // EWMA |tick move| per swap for the pool
    uint32 window; // seconds of history behind the numbers
    uint256 amount0; // total assets: position + idle
    uint256 amount1;
    uint256 tvl1; // total value in token1 at spot
    uint256 sharePrice1e18; // token1 per share, 1e18-scaled
    bool inRange;
}

/// @title CuratorAutopilot
/// @notice The suggest-and-automate half of OmegaFI, paired 1:1 with a CuratorHook.
///  - Suggest:     `scorecard()` and `recommend()` turn the hook's on-chain records into rankings.
///  - Auto-follow: users opt in with their own rules (minimum gain, maximum slippage, cooldown, allowed
///                 strategies); anyone may then `follow()` them, and the call reverts unless every rule holds.
///                 The hook's TWAP guard still applies.
///  - AI signals:  a strategy's signer (an off-chain agent) signs ranges; anyone may submit one. The hook validates
///                 the range itself and bounds the rebalance swap to the guard band around the TWAP.
///  - Upgrades:    curators change a strategy's policy or install a signer only through a public timelock, and only
///                 to policies the hook's owner has approved. LPs get the delay to leave for free.
contract CuratorAutopilot {
    using StateLibrary for IPoolManager;

    uint256 internal constant YEAR = 365 days;
    uint256 internal constant CHECKPOINTS = 8;
    /// @notice Shortest cooldown a user may choose between automatic moves.
    uint32 public constant MIN_FOLLOW_COOLDOWN = 1 hours;
    /// @notice Largest slippage a user may accept for an automatic move.
    uint16 public constant MAX_FOLLOW_SLIPPAGE_BPS = 1_000;

    struct AutoFollow {
        bool enabled;
        uint16 minGainBps; // move me only if the destination's measured fee APR beats mine by at least this
        uint16 maxSlippageBps; // revert the move if it mints fewer shares than the TWAP-priced quote less this
        uint32 cooldown; // seconds between automatic moves
        uint32 allowed; // destinations I accept: bit n set = strategy id n
        uint64 lastFollow;
    }

    /// @notice Snapshot of a strategy's cumulative counters; scorecards are deltas between now and the oldest one.
    struct Checkpoint {
        uint32 ts;
        uint32 inRangeSecs;
        uint32 trackedSecs;
        uint256 acc0; // fees per share, including fees accrued but not yet collected
        uint256 acc1;
    }

    struct CheckpointRing {
        Checkpoint[8] items;
        uint8 index; // newest
        uint8 count;
    }

    struct PendingUpgrade {
        IRangePolicy policy;
        uint64 eta;
        bytes params;
    }

    struct PendingSigner {
        address signer;
        uint64 eta;
    }

    CuratorHook public immutable hook;
    /// @notice Minimum spacing between checkpoints; the scorecard window is up to 8x this.
    uint32 public immutable checkpointInterval;
    /// @notice Seconds between proposing and applying a policy change or a new signer.
    uint32 public immutable upgradeDelay;

    mapping(uint256 id => CheckpointRing) internal _rings;

    mapping(address user => AutoFollow) public autoFollow;
    mapping(uint256 id => address) public signerOf;
    mapping(uint256 id => uint64) public signalNonce;
    mapping(uint256 id => PendingUpgrade) public pendingUpgrade;
    mapping(uint256 id => PendingSigner) public pendingSigner;
    /// @notice Policies a curator may upgrade to. Set by the hook's owner.
    mapping(IRangePolicy policy => bool) public policyAllowed;

    event CheckpointWritten(uint256 indexed id, uint32 ts, uint256 acc0, uint256 acc1);
    event AutoFollowSet(
        address indexed user, bool enabled, uint16 minGainBps, uint16 maxSlippageBps, uint32 cooldown, uint32 allowed
    );
    event Followed(
        address indexed user, uint256 indexed fromId, uint256 indexed toId, uint256 fromAprBps, uint256 toAprBps
    );
    event SignerProposed(uint256 indexed id, address signer, uint64 eta);
    event SignerSet(uint256 indexed id, address signer);
    event SignalApplied(uint256 indexed id, address indexed signer, int24 tickLower, int24 tickUpper, uint64 nonce);
    event PolicyAllowed(address indexed policy, bool allowed);
    event UpgradeProposed(uint256 indexed id, address policy, uint64 eta, bytes params);
    event UpgradeExecuted(uint256 indexed id, address policy);
    event UpgradeCancelled(uint256 indexed id);

    error NotCurator();
    error NotOwner();
    error NotFollowing();
    error BadConfig();
    error Cooldown();
    error NoBetterStrategy();
    error BadSignature();
    error SignalExpired();
    error PolicyNotAllowed();
    error NoUpgrade();
    error UpgradeNotReady();
    error TooSoon();

    constructor(CuratorHook _hook, uint32 _checkpointInterval, uint32 _upgradeDelay) {
        hook = _hook;
        checkpointInterval = _checkpointInterval;
        upgradeDelay = _upgradeDelay;
    }

    modifier onlyCurator(uint256 id) {
        if (msg.sender != hook.getStrategy(id).curator) revert NotCurator();
        _;
    }

    // ================================================================ auto-follow

    /// @notice Opt in (or out) and set your rules. Your shares may then be moved by anyone, but only:
    ///  - to a strategy in `allowed` (bit n = strategy id n) whose measured fee APR beats yours by `minGainBps`,
    ///  - for at least the TWAP-priced quote less `maxSlippageBps`,
    ///  - and at most once per `cooldown` seconds.
    /// You can always withdraw or migrate yourself.
    function setAutoFollow(bool enabled, uint16 minGainBps, uint16 maxSlippageBps, uint32 cooldown, uint32 allowed)
        external
    {
        if (enabled && (maxSlippageBps > MAX_FOLLOW_SLIPPAGE_BPS || cooldown < MIN_FOLLOW_COOLDOWN)) {
            revert BadConfig();
        }
        AutoFollow storage f = autoFollow[msg.sender];
        f.enabled = enabled;
        f.minGainBps = minGainBps;
        f.maxSlippageBps = maxSlippageBps;
        f.cooldown = cooldown;
        f.allowed = allowed;
        emit AutoFollowSet(msg.sender, enabled, minGainBps, maxSlippageBps, cooldown, allowed);
    }

    /// @notice Keeper entry point. Permissionless: the rules live here, not with the caller.
    function follow(address user, uint256 fromId) external returns (uint256 toId, uint256 sharesOut) {
        AutoFollow storage f = autoFollow[user];
        if (!f.enabled) revert NotFollowing();
        if (f.lastFollow != 0 && block.timestamp < uint256(f.lastFollow) + f.cooldown) revert Cooldown();
        uint256 fromApr;
        uint256 bestApr;
        (toId, fromApr, bestApr) = _recommend(fromId, f.allowed);
        if (toId == fromId || bestApr < fromApr + f.minGainBps) revert NoBetterStrategy();
        f.lastFollow = uint64(block.timestamp);

        // The caller picks the moment, so the minimum cannot come from them or from spot: it is the user's own
        // tolerance below what the move is worth at the TWAP. The hook reverts with Slippage() if it mints less.
        uint256 shares = hook.balanceOf(user, fromId);
        (, uint256 fair) = quoteMigrate(fromId, toId, shares);
        sharesOut = hook.migrateFor(user, fromId, toId, shares, fair * (10_000 - f.maxSlippageBps) / 10_000);
        emit Followed(user, fromId, toId, fromApr, bestApr);
    }

    // ================================================================ AI range signals

    /// @notice Choose who may sign ranges for a strategy. Removing a signer is immediate. Installing or replacing
    /// one waits out `upgradeDelay` (then anyone may call `executeSigner`), unless the strategy has no deposits yet.
    function setSigner(uint256 id, address signer) external onlyCurator(id) {
        if (signer == address(0) || hook.totalSupply(id) == 0) {
            delete pendingSigner[id];
            signerOf[id] = signer;
            emit SignerSet(id, signer);
        } else {
            uint64 eta = uint64(block.timestamp + upgradeDelay);
            pendingSigner[id] = PendingSigner(signer, eta);
            emit SignerProposed(id, signer, eta);
        }
    }

    /// @notice Anyone may apply a matured signer change.
    function executeSigner(uint256 id) external {
        PendingSigner memory p = pendingSigner[id];
        if (p.eta == 0) revert NoUpgrade();
        if (block.timestamp < p.eta) revert UpgradeNotReady();
        delete pendingSigner[id];
        signerOf[id] = p.signer;
        emit SignerSet(id, p.signer);
    }

    /// @notice The hash a strategy's signer signs with personal_sign (EIP-191).
    function signalHash(uint256 id, int24 tickLower, int24 tickUpper, uint64 deadline) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), id, signalNonce[id], tickLower, tickUpper, deadline));
    }

    /// @notice Submit a signed range. Anyone may relay it; the hook decides whether the range is acceptable.
    function rebalanceWithSignal(uint256 id, int24 tickLower, int24 tickUpper, uint64 deadline, bytes calldata sig)
        external
    {
        if (block.timestamp > deadline) revert SignalExpired();
        address signer = signerOf[id];
        bytes32 digest = MessageHashUtils.toEthSignedMessageHash(signalHash(id, tickLower, tickUpper, deadline));
        if (signer == address(0) || ECDSA.recover(digest, sig) != signer) revert BadSignature();
        uint64 nonce = signalNonce[id]++;
        hook.rebalanceTo(id, tickLower, tickUpper);
        emit SignalApplied(id, signer, tickLower, tickUpper, nonce);
    }

    // ================================================================ timelocked upgrades

    /// @notice The hook's owner approves the policies curators may upgrade to.
    function setPolicyAllowed(IRangePolicy policy, bool allowed) external {
        if (msg.sender != hook.owner()) revert NotOwner();
        policyAllowed[policy] = allowed;
        emit PolicyAllowed(address(policy), allowed);
    }

    /// @notice Curator schedules a policy change. LPs get `upgradeDelay` to leave (withdraw / migrate are always free).
    function proposeUpgrade(uint256 id, IRangePolicy policy, bytes calldata params) external onlyCurator(id) {
        if (!policyAllowed[policy]) revert PolicyNotAllowed();
        uint64 eta = uint64(block.timestamp + upgradeDelay);
        pendingUpgrade[id] = PendingUpgrade(policy, eta, params);
        emit UpgradeProposed(id, address(policy), eta, params);
    }

    function cancelUpgrade(uint256 id) external onlyCurator(id) {
        if (pendingUpgrade[id].eta == 0) revert NoUpgrade();
        delete pendingUpgrade[id];
        emit UpgradeCancelled(id);
    }

    /// @notice Anyone may apply a matured upgrade, as long as its policy is still approved.
    function executeUpgrade(uint256 id) external {
        PendingUpgrade memory u = pendingUpgrade[id];
        if (u.eta == 0) revert NoUpgrade();
        if (block.timestamp < u.eta) revert UpgradeNotReady();
        if (!policyAllowed[u.policy]) revert PolicyNotAllowed();
        delete pendingUpgrade[id];
        hook.setPolicy(id, u.policy, u.params);
        emit UpgradeExecuted(id, address(u.policy));
    }

    // ================================================================ measure: checkpoints

    /// @notice Snapshot a strategy's counters. Permissionless and rate-limited, so keepers can run it on a timer;
    /// the numbers come from the hook and the PoolManager, so the caller cannot influence them.
    function checkpoint(uint256 id) public {
        CheckpointRing storage r = _rings[id];
        if (r.count > 0 && block.timestamp < uint256(r.items[r.index].ts) + checkpointInterval) revert TooSoon();
        Checkpoint memory c = _live(id);
        uint8 next = r.count == 0 ? 0 : uint8((r.index + 1) % CHECKPOINTS);
        r.items[next] = c;
        r.index = next;
        if (r.count < CHECKPOINTS) r.count++;
        emit CheckpointWritten(id, c.ts, c.acc0, c.acc1);
    }

    /// @notice Checkpoint every strategy that is due. Convenience for keepers.
    function checkpointAll() external {
        uint256[] memory ids = hook.allStrategies();
        for (uint256 i; i < ids.length; ++i) {
            CheckpointRing storage r = _rings[ids[i]];
            if (r.count == 0 || block.timestamp >= uint256(r.items[r.index].ts) + checkpointInterval) {
                checkpoint(ids[i]);
            }
        }
    }

    function getCheckpoint(uint256 id, uint256 i) external view returns (Checkpoint memory) {
        return _rings[id].items[i];
    }

    /// @dev The strategy's counters as of now, including time and fees not yet folded into hook storage.
    function _live(uint256 id) internal view returns (Checkpoint memory c) {
        CuratorHook.Strategy memory s = hook.getStrategy(id);
        (int24 lastTick,,) = hook.oracle(s.key.toId());
        uint32 dt = uint32(block.timestamp) - s.lastTrackTs;
        c.ts = uint32(block.timestamp);
        c.trackedSecs = s.trackedSecs + dt;
        c.inRangeSecs = s.inRangeSecs;
        if (s.liquidity > 0 && lastTick >= s.tickLower && lastTick < s.tickUpper) c.inRangeSecs += dt;
        (c.acc0, c.acc1) = _liveAcc(hook.poolManager(), address(hook), id, s, hook.totalSupply(id));
    }

    // ================================================================ suggest

    /// @notice Measured performance over the checkpoint window (up to 8 hook checkpoint intervals).
    function scorecard(uint256 id) public view returns (Scorecard memory c) {
        CuratorHook h = hook;
        CuratorHook.Strategy memory s = h.getStrategy(id);
        IPoolManager pm = h.poolManager();
        PoolId poolId = s.key.toId();
        (uint160 sqrtP, int24 tick,,) = pm.getSlot0(poolId);
        (, uint32 vol,) = h.oracle(poolId);

        (c.amount0, c.amount1) = _amountsFor(s.tickLower, s.tickUpper, s.liquidity, sqrtP, tick, false);
        c.amount0 += s.idle0;
        c.amount1 += s.idle1;
        c.tvl1 = _value1(c.amount0, c.amount1, sqrtP);
        uint256 supply = h.totalSupply(id);
        if (supply > 0) c.sharePrice1e18 = FullMath.mulDiv(c.tvl1, 1e18, supply);
        c.inRange = s.liquidity > 0 && tick >= s.tickLower && tick < s.tickUpper;
        c.volTicks = vol;

        // measure from the oldest checkpoint in the ring to now
        CheckpointRing storage r = _rings[id];
        if (r.count == 0) return c;
        Checkpoint memory ck = r.items[r.count < CHECKPOINTS ? 0 : (r.index + 1) % CHECKPOINTS];
        Checkpoint memory now_ = _live(id);
        c.window = now_.ts - ck.ts;
        if (now_.trackedSecs > ck.trackedSecs) {
            c.timeInRangeBps = uint256(now_.inRangeSecs - ck.inRangeSecs) * 10_000 / (now_.trackedSecs - ck.trackedSecs);
        }
        // An APR needs history behind it: annualising a few seconds of fees gives numbers in the millions of
        // percent, and a one-block burst could steer recommend(). Report 0 until a full interval has passed.
        if (c.window > 0 && c.window >= checkpointInterval && c.sharePrice1e18 > 0) {
            uint256 feePerShare1e18 = _value1(now_.acc0 - ck.acc0, now_.acc1 - ck.acc1, sqrtP);
            c.feeAprBps = FullMath.mulDiv(feePerShare1e18, 10_000 * YEAR, c.sharePrice1e18 * c.window);
        }
    }

    /// @notice The range a strategy's policy would choose right now (what `rebalance()` would apply).
    function targetRange(uint256 id) external view returns (int24, int24) {
        CuratorHook.Strategy memory s = hook.getStrategy(id);
        PoolId poolId = s.key.toId();
        (, int24 tick,,) = hook.poolManager().getSlot0(poolId);
        (, uint32 vol, int24 twap) = hook.oracle(poolId);
        RangeContext memory ctx =
            RangeContext({twapTick: twap, spotTick: tick, volTicks: vol, tickSpacing: s.key.tickSpacing});
        return s.policy.computeRange(ctx, s.params);
    }

    /// @notice Best strategy for the same pair as `fromId`, by measured fee APR. Skips empty strategies and those
    /// with a pending policy or signer change.
    /// @return bestId fromId itself when nothing beats it
    function recommend(uint256 fromId) public view returns (uint256 bestId, uint256 fromAprBps, uint256 bestAprBps) {
        return _recommend(fromId, type(uint32).max);
    }

    /// @notice What `hook.migrate(fromId, toId, shares, ...)` would mint right now, and what the move is worth.
    /// @return sharesOut the hook's own rule: the lower of the spot-priced and the TWAP-priced share amounts
    /// @return fairShares the same slice priced as if the destination pool stood at its TWAP. Spot can be pushed
    /// for one transaction; this cannot, so auto-follow measures slippage against it.
    function quoteMigrate(uint256 fromId, uint256 toId, uint256 shares)
        public
        view
        returns (uint256 sharesOut, uint256 fairShares)
    {
        CuratorHook h = hook;
        IPoolManager pm = h.poolManager();
        CuratorHook.Strategy memory a = h.getStrategy(fromId);
        CuratorHook.Strategy memory b = h.getStrategy(toId);
        uint256 supplyA = h.totalSupply(fromId);
        uint256 supplyB = h.totalSupply(toId);
        if (supplyA == 0 || supplyB == 0) return (0, 0);

        // the slice that leaves `from`: its liquidity at that pool's spot, plus idle balances and uncollected fees
        uint256 in0;
        uint256 in1;
        {
            (uint160 sqrtA, int24 tickA,,) = pm.getSlot0(a.key.toId());
            (uint256 f0, uint256 f1) = _pendingFees(pm, address(h), fromId, a);
            uint128 dL = uint128(FullMath.mulDiv(a.liquidity, shares, supplyA));
            (in0, in1) = _amountsFor(a.tickLower, a.tickUpper, dL, sqrtA, tickA, false);
            in0 += FullMath.mulDiv(a.idle0 + f0, shares, supplyA);
            in1 += FullMath.mulDiv(a.idle1 + f1, shares, supplyA);
        }

        PoolId poolB = b.key.toId();
        (uint160 sqrtB, int24 tickB,,) = pm.getSlot0(poolB);
        (,, int24 twap) = h.oracle(poolB);
        uint160 sqrtTwap = TickMath.getSqrtPriceAtTick(twap);
        // what `to` holds outside its position: idle balances and uncollected fees
        (uint256 g0, uint256 g1) = _pendingFees(pm, address(h), toId, b);
        g0 += b.idle0;
        g1 += b.idle1;

        // as the hook prices it: what `to` holds at spot, valued at spot and at the TWAP; the lower result wins
        (uint256 t0, uint256 t1) = _amountsFor(b.tickLower, b.tickUpper, b.liquidity, sqrtB, tickB, true);
        sharesOut = _sharesFor(in0, in1, t0 + g0, t1 + g1, sqrtB, supplyB);
        uint256 atTwap = _sharesFor(in0, in1, t0 + g0, t1 + g1, sqrtTwap, supplyB);
        if (atTwap < sharesOut) sharesOut = atTwap;

        // what the move is worth: `to` as it would stand at the TWAP, valued at the TWAP
        (t0, t1) = _amountsFor(b.tickLower, b.tickUpper, b.liquidity, sqrtTwap, twap, true);
        fairShares = _sharesFor(in0, in1, t0 + g0, t1 + g1, sqrtTwap, supplyB);
    }

    // ---------------------------------------------------------------- internals

    /// @dev recommend(), restricted to the destinations whose bit is set in `allowed`.
    function _recommend(uint256 fromId, uint32 allowed)
        internal
        view
        returns (uint256 bestId, uint256 fromAprBps, uint256 bestAprBps)
    {
        CuratorHook.Strategy memory a = hook.getStrategy(fromId);
        fromAprBps = scorecard(fromId).feeAprBps;
        (bestId, bestAprBps) = (fromId, fromAprBps);

        uint256[] memory ids = hook.allStrategies();
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            if (
                id == fromId || (allowed >> id) & 1 == 0 || hook.totalSupply(id) == 0 || pendingUpgrade[id].eta != 0
                    || pendingSigner[id].eta != 0
            ) continue;
            CuratorHook.Strategy memory b = hook.getStrategy(id);
            if (
                Currency.unwrap(a.key.currency0) != Currency.unwrap(b.key.currency0)
                    || Currency.unwrap(a.key.currency1) != Currency.unwrap(b.key.currency1)
            ) continue;
            uint256 apr = scorecard(id).feeAprBps;
            if (apr > bestAprBps) (bestId, bestAprBps) = (id, apr);
        }
    }

    /// @dev Fees the strategy's position has earned and the hook has not collected yet.
    function _pendingFees(IPoolManager pm, address owner, uint256 id, CuratorHook.Strategy memory s)
        internal
        view
        returns (uint256 f0, uint256 f1)
    {
        if (s.liquidity == 0) return (0, 0);
        PoolId poolId = s.key.toId();
        (uint256 fg0, uint256 fg1) = pm.getFeeGrowthInside(poolId, s.tickLower, s.tickUpper);
        (, uint256 last0, uint256 last1) = pm.getPositionInfo(poolId, owner, s.tickLower, s.tickUpper, bytes32(id));
        unchecked {
            f0 = FullMath.mulDiv(fg0 - last0, s.liquidity, FixedPoint128.Q128);
            f1 = FullMath.mulDiv(fg1 - last1, s.liquidity, FixedPoint128.Q128);
        }
    }

    /// @dev Realized fees per share plus fees accrued in the position and not yet collected.
    function _liveAcc(IPoolManager pm, address owner, uint256 id, CuratorHook.Strategy memory s, uint256 supply)
        internal
        view
        returns (uint256 acc0, uint256 acc1)
    {
        (acc0, acc1) = (s.acc0, s.acc1);
        if (supply == 0) return (acc0, acc1);
        (uint256 f0, uint256 f1) = _pendingFees(pm, owner, id, s);
        acc0 += FullMath.mulDiv(f0, 1e18, supply);
        acc1 += FullMath.mulDiv(f1, 1e18, supply);
    }

    /// @dev Token amounts behind `liq` in [lower, upper) at the given price.
    function _amountsFor(int24 lower, int24 upper, uint128 liq, uint160 sqrtP, int24 tick, bool roundUp)
        internal
        pure
        returns (uint256 a0, uint256 a1)
    {
        if (liq == 0) return (0, 0);
        uint160 sa = TickMath.getSqrtPriceAtTick(lower);
        uint160 sb = TickMath.getSqrtPriceAtTick(upper);
        if (tick < lower) {
            a0 = SqrtPriceMath.getAmount0Delta(sa, sb, liq, roundUp);
        } else if (tick < upper) {
            a0 = SqrtPriceMath.getAmount0Delta(sqrtP, sb, liq, roundUp);
            a1 = SqrtPriceMath.getAmount1Delta(sa, sqrtP, liq, roundUp);
        } else {
            a1 = SqrtPriceMath.getAmount1Delta(sa, sb, liq, roundUp);
        }
    }

    /// @dev Shares for a bundle (b0, b1) joining holdings (t0, t1) that back `supply` shares, both valued at sqrtP.
    /// Mirrors CuratorHook._sharesFor.
    function _sharesFor(uint256 b0, uint256 b1, uint256 t0, uint256 t1, uint160 sqrtP, uint256 supply)
        internal
        pure
        returns (uint256)
    {
        uint256 value = _value1(t0, t1, sqrtP);
        return value == 0 ? 0 : FullMath.mulDiv(_value1(b0, b1, sqrtP), supply, value);
    }

    function _value1(uint256 a0, uint256 a1, uint160 sqrtP) internal pure returns (uint256) {
        return FullMath.mulDiv(a0, FullMath.mulDiv(sqrtP, sqrtP, 1 << 64), 1 << 128) + a1;
    }
}
