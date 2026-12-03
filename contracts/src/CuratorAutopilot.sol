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
    uint256 feeAprBps; // fees earned / capital, annualised over `window`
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
///  - Auto-follow: users opt in; anyone may then `follow()` them into a strategy that beats theirs by their own
///                 minimum gain, at most once per cooldown. The hook's TWAP guard still applies.
///  - AI signals:  a strategy's signer (an off-chain agent) signs ranges; anyone may submit one. The hook validates
///                 the range itself, so a bad or compromised agent can only choose among safe ranges.
///  - Upgrades:    curators change policy only through a public timelock, giving LPs time to leave for free.
contract CuratorAutopilot {
    using StateLibrary for IPoolManager;

    uint256 internal constant YEAR = 365 days;
    uint256 internal constant CHECKPOINTS = 8;
    uint32 public constant UPGRADE_DELAY = 2 days;
    uint32 public constant FOLLOW_COOLDOWN = 1 days;

    struct AutoFollow {
        bool enabled;
        uint16 minGainBps;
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

    CuratorHook public immutable hook;
    /// @notice Minimum spacing between checkpoints; the scorecard window is up to 8x this.
    uint32 public immutable checkpointInterval;

    mapping(uint256 id => CheckpointRing) internal _rings;

    mapping(address user => AutoFollow) public autoFollow;
    mapping(uint256 id => address) public signerOf;
    mapping(uint256 id => uint64) public signalNonce;
    mapping(uint256 id => PendingUpgrade) public pendingUpgrade;

    event CheckpointWritten(uint256 indexed id, uint32 ts, uint256 acc0, uint256 acc1);
    event AutoFollowSet(address indexed user, bool enabled, uint16 minGainBps);
    event Followed(
        address indexed user, uint256 indexed fromId, uint256 indexed toId, uint256 fromAprBps, uint256 toAprBps
    );
    event SignerSet(uint256 indexed id, address signer);
    event SignalApplied(uint256 indexed id, address indexed signer, int24 tickLower, int24 tickUpper, uint64 nonce);
    event UpgradeProposed(uint256 indexed id, address policy, uint64 eta, bytes params);
    event UpgradeExecuted(uint256 indexed id, address policy);
    event UpgradeCancelled(uint256 indexed id);

    error NotCurator();
    error NotFollowing();
    error Cooldown();
    error NoBetterStrategy();
    error BadSignature();
    error SignalExpired();
    error NoUpgrade();
    error UpgradeNotReady();
    error TooSoon();

    constructor(CuratorHook _hook, uint32 _checkpointInterval) {
        hook = _hook;
        checkpointInterval = _checkpointInterval;
    }

    modifier onlyCurator(uint256 id) {
        if (msg.sender != hook.getStrategy(id).curator) revert NotCurator();
        _;
    }

    // ================================================================ auto-follow

    /// @notice Opt in (or out). Your shares may be moved to a strategy whose measured fee APR beats the one you
    /// hold by at least `minGainBps`. You can always withdraw or migrate yourself.
    function setAutoFollow(bool enabled, uint16 minGainBps) external {
        AutoFollow storage f = autoFollow[msg.sender];
        f.enabled = enabled;
        f.minGainBps = minGainBps;
        emit AutoFollowSet(msg.sender, enabled, minGainBps);
    }

    /// @notice Keeper entry point. Permissionless: the rules live here, not with the caller.
    function follow(address user, uint256 fromId) external returns (uint256 toId, uint256 sharesOut) {
        AutoFollow storage f = autoFollow[user];
        if (!f.enabled) revert NotFollowing();
        if (f.lastFollow != 0 && block.timestamp < uint256(f.lastFollow) + FOLLOW_COOLDOWN) revert Cooldown();
        (uint256 best, uint256 fromApr, uint256 bestApr) = recommend(fromId);
        if (best == fromId || bestApr < fromApr + f.minGainBps) revert NoBetterStrategy();
        f.lastFollow = uint64(block.timestamp);
        toId = best;
        sharesOut = hook.migrateFor(user, fromId, toId, hook.balanceOf(user, fromId), 0);
        emit Followed(user, fromId, toId, fromApr, bestApr);
    }

    // ================================================================ AI range signals

    function setSigner(uint256 id, address signer) external onlyCurator(id) {
        signerOf[id] = signer;
        emit SignerSet(id, signer);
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

    /// @notice Curator schedules a policy change. LPs get UPGRADE_DELAY to leave (withdraw / migrate are always free).
    function proposeUpgrade(uint256 id, IRangePolicy policy, bytes calldata params) external onlyCurator(id) {
        uint64 eta = uint64(block.timestamp + UPGRADE_DELAY);
        pendingUpgrade[id] = PendingUpgrade(policy, eta, params);
        emit UpgradeProposed(id, address(policy), eta, params);
    }

    function cancelUpgrade(uint256 id) external onlyCurator(id) {
        if (pendingUpgrade[id].eta == 0) revert NoUpgrade();
        delete pendingUpgrade[id];
        emit UpgradeCancelled(id);
    }

    /// @notice Anyone may apply a matured upgrade.
    function executeUpgrade(uint256 id) external {
        PendingUpgrade memory u = pendingUpgrade[id];
        if (u.eta == 0) revert NoUpgrade();
        if (block.timestamp < u.eta) revert UpgradeNotReady();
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

        (c.amount0, c.amount1) = _amounts(s, sqrtP, tick);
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
        if (c.window > 0 && c.sharePrice1e18 > 0) {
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
    /// with a pending upgrade.
    /// @return bestId fromId itself when nothing beats it
    function recommend(uint256 fromId) public view returns (uint256 bestId, uint256 fromAprBps, uint256 bestAprBps) {
        CuratorHook.Strategy memory a = hook.getStrategy(fromId);
        fromAprBps = scorecard(fromId).feeAprBps;
        (bestId, bestAprBps) = (fromId, fromAprBps);

        uint256[] memory ids = hook.allStrategies();
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            if (id == fromId || hook.totalSupply(id) == 0 || pendingUpgrade[id].eta != 0) continue;
            CuratorHook.Strategy memory b = hook.getStrategy(id);
            if (
                Currency.unwrap(a.key.currency0) != Currency.unwrap(b.key.currency0)
                    || Currency.unwrap(a.key.currency1) != Currency.unwrap(b.key.currency1)
            ) continue;
            uint256 apr = scorecard(id).feeAprBps;
            if (apr > bestAprBps) (bestId, bestAprBps) = (id, apr);
        }
    }

    // ---------------------------------------------------------------- internals

    /// @dev Realized fees per share plus fees accrued in the position and not yet collected.
    function _liveAcc(IPoolManager pm, address owner, uint256 id, CuratorHook.Strategy memory s, uint256 supply)
        internal
        view
        returns (uint256 acc0, uint256 acc1)
    {
        (acc0, acc1) = (s.acc0, s.acc1);
        if (s.liquidity == 0 || supply == 0) return (acc0, acc1);
        PoolId poolId = s.key.toId();
        (uint256 fg0, uint256 fg1) = pm.getFeeGrowthInside(poolId, s.tickLower, s.tickUpper);
        (, uint256 last0, uint256 last1) = pm.getPositionInfo(poolId, owner, s.tickLower, s.tickUpper, bytes32(id));
        unchecked {
            acc0 += FullMath.mulDiv(FullMath.mulDiv(fg0 - last0, s.liquidity, FixedPoint128.Q128), 1e18, supply);
            acc1 += FullMath.mulDiv(FullMath.mulDiv(fg1 - last1, s.liquidity, FixedPoint128.Q128), 1e18, supply);
        }
    }

    function _amounts(CuratorHook.Strategy memory s, uint160 sqrtP, int24 tick)
        internal
        pure
        returns (uint256 a0, uint256 a1)
    {
        if (s.liquidity > 0) {
            uint160 sa = TickMath.getSqrtPriceAtTick(s.tickLower);
            uint160 sb = TickMath.getSqrtPriceAtTick(s.tickUpper);
            if (tick < s.tickLower) {
                a0 = SqrtPriceMath.getAmount0Delta(sa, sb, s.liquidity, false);
            } else if (tick < s.tickUpper) {
                a0 = SqrtPriceMath.getAmount0Delta(sqrtP, sb, s.liquidity, false);
                a1 = SqrtPriceMath.getAmount1Delta(sa, sqrtP, s.liquidity, false);
            } else {
                a1 = SqrtPriceMath.getAmount1Delta(sa, sb, s.liquidity, false);
            }
        }
        a0 += s.idle0;
        a1 += s.idle1;
    }

    function _value1(uint256 a0, uint256 a1, uint160 sqrtP) internal pure returns (uint256) {
        return FullMath.mulDiv(a0, FullMath.mulDiv(sqrtP, sqrtP, 1 << 64), 1 << 128) + a1;
    }
}
