// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint128} from "@uniswap/v4-core/src/libraries/FixedPoint128.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

import {CuratorHook} from "./CuratorHook.sol";
import {OmegaVault} from "./OmegaVault.sol";
import {OmegaTypes} from "./OmegaTypes.sol";
import {IRangePolicy} from "./interfaces/IRangePolicy.sol";
import {PositionMath} from "./libraries/PositionMath.sol";

/// @notice A strategy's measured performance, computed from on-chain data only.
struct Scorecard {
    int256 alphaBps; // Proof of Alpha: one share now vs. just holding the tokens it held at the start of `window`
    uint256 feeAprBps; // fees earned / capital, annualised over `window`
    uint256 timeInRangeBps; // share of `window` the pool price spent inside the strategy's range
    uint32 volTicks; // EWMA |tick move| per swap for the pool
    uint32 window; // seconds of history behind the numbers
    uint256 amount0; // total assets: position + idle + fees not yet collected
    uint256 amount1;
    uint256 tvl1; // total value in token1 at spot
    uint256 sharePrice1e18; // token1 per share at spot, 1e18-scaled
    bool inRange;
}

/// @title CuratorAutopilot
/// @notice The measure-and-automate half of OmegaFI, paired 1:1 with an OmegaVault.
///  - Proof of Alpha: checkpoints record what one share of every strategy holds. A strategy's alpha is the value
///                    of a share now against the value of simply holding the tokens it held back then, both at
///                    the pool's TWAP. Fees, impermanent loss, rebalancing costs: everything is in that number.
///  - Auto-follow:    users opt in; anyone may then `follow()` them into another strategy, but only once a
///                    sequential test over the checkpoint history confirms that strategy has kept beating theirs.
///                    One lucky interval never moves anyone.
///  - Signed ranges:  a strategy's signer (an off-chain manager or agent) signs ranges; anyone may relay one.
///                    The vault validates the range itself, so a bad signer can only choose among safe ranges.
///  - Upgrades:       curators change policy only through a public timelock, giving LPs time to leave.
contract CuratorAutopilot {
    using StateLibrary for IPoolManager;

    uint256 internal constant YEAR = 365 days;
    uint256 internal constant CHECKPOINTS = 16;
    uint32 public constant UPGRADE_DELAY = 2 days;
    uint32 public constant FOLLOW_COOLDOWN = 1 days;
    /// @notice Intervals of shared history required before a switch can be confirmed.
    uint256 public constant MIN_SAMPLES = 4;
    /// @notice The most a curator may take of the alpha their strategy produces.
    uint16 public constant MAX_PERF_FEE_BPS = 2000;
    /// @notice ln(1 / 0.05) * 1e4: Wald's boundary for a nominal 5% false-switch rate.
    uint256 public constant EVIDENCE_NEEDED_E4 = 29_957;

    struct AutoFollow {
        bool enabled;
        uint16 minEdgeBps; // annualised alpha edge the other strategy must show
        uint16 maxLossBps; // most value (at TWAP) a move may cost, e.g. the fee on the mismatched part
        uint64 lastFollow;
    }

    /// @notice What one share of a strategy looked like at a point in time.
    struct Checkpoint {
        uint32 ts;
        uint32 inRangeSecs;
        int64 alphaE9; // alpha over the interval since the previous checkpoint, 1e9-scaled
        bool priced; // the strategy had shares, so per0 / per1 are meaningful
        bool hasAlpha; // alphaE9 is meaningful (this and the previous checkpoint were both priced)
        uint256 acc0; // fees per share, including fees accrued but not yet collected
        uint256 acc1;
        uint256 per0; // tokens per share, 1e18-scaled: position + idle + uncollected fees
        uint256 per1;
    }

    struct CheckpointRing {
        Checkpoint[16] items;
        uint8 index; // newest
        uint8 count;
    }

    struct PendingUpgrade {
        IRangePolicy policy;
        uint64 eta;
        bytes params;
    }

    struct Performance {
        uint128 indexE18;
        uint128 highE18;
    }

    /// @dev The last priced per-share snapshot of a strategy.
    struct Baseline {
        uint256 per0;
        uint256 per1;
        bool set;
    }

    struct PendingSigner {
        address signer;
        uint64 eta;
    }

    /// @dev A strategy as of now, with time and fees not yet folded into vault storage.
    struct Live {
        Checkpoint c;
        uint256 amount0; // what the strategy holds at the current price
        uint256 amount1;
        uint256 twap0; // what it would hold with the pool at its TWAP: the basis for scoring
        uint256 twap1;
        uint256 supply;
        uint160 sqrtP;
        uint160 sqrtTwap;
        int24 tick;
        int24 twap;
        uint32 vol;
        bool inRange;
        PoolId poolId;
    }

    OmegaVault public immutable vault;
    CuratorHook public immutable hook;
    IPoolManager public immutable poolManager;
    /// @notice Spacing between checkpoints; the scorecard window is up to 15x this.
    uint32 public immutable checkpointInterval;

    mapping(uint256 id => CheckpointRing) internal _rings;
    uint64 public lastCheckpoint;

    mapping(address user => AutoFollow) public autoFollow;
    mapping(uint256 id => address) public signerOf;
    mapping(uint256 id => uint64) public signalNonce;
    mapping(uint256 id => PendingUpgrade) public pendingUpgrade;
    mapping(uint256 id => PendingSigner) public pendingSigner;

    /// @notice Performance fee per strategy, in bps of new alpha. Set once, before the strategy has any LPs.
    mapping(uint256 id => uint16) public perfFeeBps;
    /// @notice Net-of-fee alpha index per strategy (1e18 = start) and its high-water mark.
    mapping(uint256 id => Performance) public performance;
    mapping(uint256 id => Baseline) internal baselines;

    event CheckpointWritten(uint256 indexed id, uint32 ts, int64 alphaE9, uint256 per0, uint256 per1);
    event AutoFollowSet(address indexed user, bool enabled, uint16 minEdgeBps, uint16 maxLossBps);
    event Followed(address indexed user, uint256 indexed fromId, uint256 indexed toId, int256 edgeBps, uint256 llrE4);
    event PerfFeeSet(uint256 indexed id, uint16 bps);
    event PerfFeePaid(uint256 indexed id, uint256 shares, uint256 indexE18);
    event SignerSet(uint256 indexed id, address signer);
    event SignerProposed(uint256 indexed id, address signer, uint64 eta);
    event SignalApplied(uint256 indexed id, address indexed signer, int24 tickLower, int24 tickUpper, uint64 nonce);
    event SleeveSignalApplied(uint256 indexed id, address indexed signer, uint256 target, uint256 bps, uint64 nonce);
    event UpgradeProposed(uint256 indexed id, address policy, uint64 eta, bytes params);
    event UpgradeExecuted(uint256 indexed id, address policy);
    event UpgradeCancelled(uint256 indexed id);

    error NotCurator();
    error NotFollowing();
    error Cooldown();
    error NothingToMove();
    error NoBetterStrategy();
    error Slippage();
    error BadSignature();
    error SignalExpired();
    error NoUpgrade();
    error UpgradeNotReady();
    error TooSoon();
    error NotVaultOwner();
    error FeeLocked();

    constructor(OmegaVault _vault, uint32 _checkpointInterval) {
        vault = _vault;
        hook = _vault.hook();
        poolManager = _vault.poolManager();
        checkpointInterval = _checkpointInterval;
    }

    modifier onlyCurator(uint256 id) {
        if (msg.sender != vault.getStrategy(id).curator) revert NotCurator();
        _;
    }

    // ================================================================ measure: checkpoints

    /// @notice Snapshot every strategy at once, so their histories line up interval by interval. Permissionless and
    /// rate-limited, so keepers can run it on a timer; every number comes from the vault, the hook and the
    /// PoolManager, so the caller cannot influence them. A snapshot records what a share holds at the current
    /// price, so a strategy whose pool is unsettled (spot away from the TWAP, or no liquidity at the current
    /// price) is recorded as unpriced: it gets no alpha for the intervals touching this checkpoint, and nobody
    /// else is held up by it.
    function checkpoint() external {
        if (lastCheckpoint != 0 && block.timestamp < lastCheckpoint + checkpointInterval) revert TooSoon();
        lastCheckpoint = uint64(block.timestamp);
        (, int24 maxDeviation,) = vault.guard();
        uint256[] memory ids = vault.allStrategies();
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            Live memory l = _live(id);
            CheckpointRing storage r = _rings[id];
            Checkpoint memory c = l.c;
            if (_absDiff(l.tick, l.twap) > maxDeviation || poolManager.getLiquidity(l.poolId) == 0) {
                (c.priced, c.per0, c.per1) = (false, 0, 0);
            }
            if (r.count > 0) {
                Checkpoint storage prev = r.items[r.index];
                if (prev.priced && c.priced) {
                    (c.alphaE9, c.hasAlpha) = _alphaE9(prev.per0, prev.per1, c.per0, c.per1, l.sqrtTwap);
                }
            }
            if (c.priced) {
                // Performance is measured from the last priced snapshot, however many unpriced checkpoints lie
                // in between: an interval can be left out of the ring, never out of the index. So nobody can
                // make a loss disappear by getting a checkpoint recorded as unpriced.
                Baseline storage base = baselines[id];
                if (base.set) {
                    (int64 since, bool ok) = _alphaE9(base.per0, base.per1, c.per0, c.per1, l.sqrtTwap);
                    // fee shares dilute everyone: record the share as it is after the mint, so the fee is
                    // counted once (in the index) and not again as a "loss" in the next interval's alpha
                    uint256 minted = ok ? _settlePerformance(id, since, l.supply) : 0;
                    if (minted != 0) {
                        c.per0 = FullMath.mulDiv(c.per0, l.supply, l.supply + minted);
                        c.per1 = FullMath.mulDiv(c.per1, l.supply, l.supply + minted);
                    }
                }
                (base.per0, base.per1, base.set) = (c.per0, c.per1, true);
            }
            uint8 next = r.count == 0 ? 0 : uint8((r.index + 1) % CHECKPOINTS);
            r.items[next] = c;
            r.index = next;
            if (r.count < CHECKPOINTS) r.count++;
            emit CheckpointWritten(id, c.ts, c.alphaE9, c.per0, c.per1);
        }
    }

    /// @notice Set a strategy's performance fee. Only the vault's owner (the registry), only once, and only
    /// before anyone but the curator could have deposited, so no LP ever sees the fee change under them.
    function setPerfFee(uint256 id, uint16 bps) external {
        if (msg.sender != vault.owner()) revert NotVaultOwner();
        if (bps > MAX_PERF_FEE_BPS || perfFeeBps[id] != 0 || vault.totalSupply(id) != 0) revert FeeLocked();
        perfFeeBps[id] = bps;
        emit PerfFeeSet(id, bps);
    }

    /// @dev Compound the interval's alpha into the strategy's index. When the index passes its high-water mark,
    /// the curator is paid `perfFeeBps` of the new ground, in freshly minted shares, and the mark moves up to the
    /// index net of that fee. Alpha is measured against simply holding, so fees are only ever paid for beating
    /// that, and never twice for the same ground.
    function _settlePerformance(uint256 id, int64 alphaE9, uint256 supply) internal returns (uint256 shares) {
        Performance storage p = performance[id];
        uint256 index = p.indexE18 == 0 ? 1e18 : p.indexE18;
        uint256 high = p.highE18 == 0 ? 1e18 : p.highE18;
        int256 factor = 1e9 + int256(alphaE9);
        index = factor <= 0 ? 0 : index * uint256(factor) / 1e9;
        if (index > type(uint128).max) index = type(uint128).max;

        uint256 bps = perfFeeBps[id];
        if (index > high) {
            if (bps != 0 && supply != 0) {
                // fraction of the strategy's value owed: fee rate x the gain since the mark, as a share of now
                uint256 owedE18 = (index - high) * bps * 1e14 / index;
                shares = supply * owedE18 / (1e18 - owedE18);
                uint256 cap = supply / 20; // the vault's own ceiling per mint
                if (shares > cap) (shares, owedE18) = (cap, cap * 1e18 / (supply + cap));
                if (shares != 0) {
                    vault.mintFee(id, shares);
                    index = index * (1e18 - owedE18) / 1e18;
                    emit PerfFeePaid(id, shares, index);
                }
            }
            high = index;
        }
        (p.indexE18, p.highE18) = (uint128(index), uint128(high));
    }

    /// @notice The i-th newest checkpoint of a strategy (0 = newest).
    function getCheckpoint(uint256 id, uint256 i) external view returns (Checkpoint memory) {
        return _at(_rings[id], i);
    }

    function checkpointCount(uint256 id) external view returns (uint256) {
        return _rings[id].count;
    }

    // ================================================================ suggest

    /// @notice Measured performance over the checkpoint window (up to 15 checkpoint intervals).
    function scorecard(uint256 id) public view returns (Scorecard memory c) {
        Live memory l = _live(id);
        c.amount0 = l.amount0;
        c.amount1 = l.amount1;
        c.tvl1 = PositionMath.value1(l.amount0, l.amount1, l.sqrtP);
        if (l.supply > 0) c.sharePrice1e18 = FullMath.mulDiv(c.tvl1, 1e18, l.supply);
        c.inRange = l.inRange;
        c.volTicks = l.vol;

        // measure from the oldest checkpoint in the ring to now; skip any taken before the strategy had shares
        CheckpointRing storage r = _rings[id];
        if (r.count == 0) return c;
        uint256 oldest = r.count - 1;
        while (oldest > 0 && !_at(r, oldest).priced) --oldest;
        Checkpoint memory ck = _at(r, oldest);
        c.window = l.c.ts - ck.ts;
        if (c.window == 0) return c;
        c.timeInRangeBps = uint256(l.c.inRangeSecs - ck.inRangeSecs) * 10_000 / c.window;
        if (ck.priced && l.c.priced) {
            (int64 alphaE9,) = _alphaE9(ck.per0, ck.per1, l.c.per0, l.c.per1, l.sqrtTwap);
            c.alphaBps = int256(alphaE9) / 1e5;
        }
        if (c.sharePrice1e18 > 0) {
            uint256 feePerShare1e18 = PositionMath.value1(l.c.acc0 - ck.acc0, l.c.acc1 - ck.acc1, l.sqrtP);
            c.feeAprBps = FullMath.mulDiv(feePerShare1e18, 10_000 * YEAR, c.sharePrice1e18 * c.window);
        }
    }

    /// @notice Best strategy for the same pair as `fromId`, ranked by alpha over the checkpoint window. A ranking
    /// for people to read; auto-follow acts only on `evidence`. Skips empty strategies and pending upgrades.
    /// @return bestId fromId itself when nothing beats it
    function recommend(uint256 fromId) public view returns (uint256 bestId, int256 fromAlphaBps, int256 bestAlphaBps) {
        OmegaTypes.Strategy memory a = vault.getStrategy(fromId);
        fromAlphaBps = scorecard(fromId).alphaBps;
        (bestId, bestAlphaBps) = (fromId, fromAlphaBps);

        uint256[] memory ids = vault.allStrategies();
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            if (id == fromId || !_eligible(a, id)) continue;
            int256 alpha = scorecard(id).alphaBps;
            if (alpha > bestAlphaBps) (bestId, bestAlphaBps) = (id, alpha);
        }
    }

    /// @notice The sequential test behind auto-follow: has `toId` kept beating `fromId`?
    /// For every checkpoint interval the two strategies share, x = alpha(to) - alpha(from). The test is Wald's
    /// sequential likelihood-ratio test with the edge estimated from the data (a generalised likelihood ratio):
    /// evidence = n * mean(x)^2 / (2 * var(x)), confirmed at ln(1 / 0.05), the boundary for a nominal 5%
    /// false-switch rate. Evidence builds only when the other strategy wins interval after interval: one lucky
    /// interval raises the variance as fast as the mean, so it cannot confirm, however large it is.
    /// The measured edge must also reach `minEdgeBps` a year.
    /// @return edgeBps measured edge of `toId` over `fromId`, annualised
    /// @return llrE4 the evidence (log-likelihood ratio), 1e4-scaled; compare with `EVIDENCE_NEEDED_E4`
    /// @return samples shared intervals used
    function evidence(uint256 fromId, uint256 toId, uint16 minEdgeBps)
        public
        view
        returns (int256 edgeBps, uint256 llrE4, uint256 samples, bool confirmed)
    {
        CheckpointRing storage ra = _rings[fromId];
        CheckpointRing storage rb = _rings[toId];
        // newest-first walk to find how far back the two histories line up
        uint256 limit = ra.count < rb.count ? ra.count : rb.count;
        if (limit < 2) return (0, 0, 0, false);
        --limit; // the oldest checkpoint only starts the first interval
        while (samples < limit) {
            Checkpoint storage ca = _at(ra, samples);
            Checkpoint storage cb = _at(rb, samples);
            if (ca.ts != cb.ts || !ca.hasAlpha || !cb.hasAlpha) break;
            ++samples;
        }
        if (samples == 0) return (0, 0, 0, false);

        int256 sum;
        uint256 sumSq;
        for (uint256 k; k < samples; ++k) {
            int256 x = int256(_at(rb, k).alphaE9) - int256(_at(ra, k).alphaE9);
            sum += x;
            sumSq += uint256(x * x);
        }
        uint256 span = _at(rb, 0).ts - _at(rb, samples).ts;
        edgeBps = sum * int256(YEAR) / int256(span * 1e5); // alpha is 1e9-scaled: 1 bp = 1e5
        if (sum > 0) {
            uint256 sq = uint256(sum * sum);
            uint256 spread = samples * sumSq - sq; // n^2 * variance, >= 0 by Cauchy-Schwarz
            llrE4 = spread == 0 ? type(uint256).max : FullMath.mulDiv(sq, samples * 1e4, 2 * spread);
        }
        confirmed = samples >= MIN_SAMPLES && llrE4 >= EVIDENCE_NEEDED_E4 && edgeBps >= int256(uint256(minEdgeBps));
    }

    /// @notice Where auto-follow would move `user` out of `fromId` right now, if anywhere.
    /// @return toId 0 when no strategy has confirmed evidence against `fromId`
    function followTarget(address user, uint256 fromId) public view returns (uint256 toId, int256 edgeBps, uint256 llrE4) {
        AutoFollow memory f = autoFollow[user];
        OmegaTypes.Strategy memory a = vault.getStrategy(fromId);
        uint256 moving = _valueAtTwap(fromId, vault.balanceOf(user, fromId));
        uint256[] memory ids = vault.allStrategies();
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            if (id == fromId || !_eligible(a, id)) continue;
            (int256 edge, uint256 llr,, bool ok) = evidence(fromId, id, f.minEdgeBps);
            if (!ok || edge <= edgeBps) continue;
            // never move someone into a strategy smaller than their own position
            if (_valueAtTwap(id, vault.totalSupply(id)) < moving) continue;
            (toId, edgeBps, llrE4) = (id, edge, llr);
        }
    }

    // ================================================================ auto-follow

    /// @notice Opt in (or out). Your shares may be moved to a strategy that has kept beating the one you hold by
    /// `minEdgeBps` a year, as confirmed by `evidence`, provided the move costs you at most `maxLossBps`.
    /// You can always withdraw or migrate yourself.
    function setAutoFollow(bool enabled, uint16 minEdgeBps, uint16 maxLossBps) external {
        AutoFollow storage f = autoFollow[msg.sender];
        f.enabled = enabled;
        f.minEdgeBps = minEdgeBps;
        f.maxLossBps = maxLossBps;
        emit AutoFollowSet(msg.sender, enabled, minEdgeBps, maxLossBps);
    }

    /// @notice Keeper entry point. Permissionless: the rules live here, not with the caller.
    function follow(address user, uint256 fromId) external returns (uint256 toId, uint256 sharesOut) {
        AutoFollow storage f = autoFollow[user];
        if (!f.enabled) revert NotFollowing();
        if (f.lastFollow != 0 && block.timestamp < uint256(f.lastFollow) + FOLLOW_COOLDOWN) revert Cooldown();
        uint256 shares = vault.balanceOf(user, fromId);
        if (shares == 0) revert NothingToMove();
        int256 edgeBps;
        uint256 llrE4;
        (toId, edgeBps, llrE4) = followTarget(user, fromId);
        if (toId == 0) revert NoBetterStrategy();
        f.lastFollow = uint64(block.timestamp);

        // the caller is a stranger, so the user's floor is enforced here: value in vs. value out, both at TWAP
        uint256 valueIn = _valueAtTwap(fromId, shares);
        sharesOut = vault.migrateFor(user, fromId, toId, shares, 0);
        if (_valueAtTwap(toId, sharesOut) * 10_000 < valueIn * (10_000 - _min(f.maxLossBps, 10_000))) {
            revert Slippage();
        }
        emit Followed(user, fromId, toId, edgeBps, llrE4);
    }

    // ================================================================ signed ranges

    /// @notice Choose the key that may sign ranges for a strategy. A signed range takes effect at once and
    /// overrides the strategy's rule, so handing out that power is a change of strategy like any other: once the
    /// strategy has LPs it waits out the same public delay as a policy upgrade (`executeSigner` applies it).
    /// Taking the power away (signer = 0) and setting it before anyone has deposited are immediate.
    function setSigner(uint256 id, address signer) external onlyCurator(id) {
        if (signer == address(0) || vault.totalSupply(id) == 0) {
            delete pendingSigner[id];
            signerOf[id] = signer;
            emit SignerSet(id, signer);
        } else {
            uint64 eta = uint64(block.timestamp + UPGRADE_DELAY);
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

    /// @notice Submit a signed range. Anyone may relay it; the vault decides whether the range is acceptable and
    /// enforces the rebalance cooldown, so a signer cannot churn a strategy.
    function rebalanceWithSignal(uint256 id, int24 tickLower, int24 tickUpper, uint64 deadline, bytes calldata sig)
        external
    {
        (address signer, uint64 nonce) = _useSignal(id, signalHash(id, tickLower, tickUpper, deadline), deadline, sig);
        vault.rebalanceTo(id, tickLower, tickUpper);
        emit SignalApplied(id, signer, tickLower, tickUpper, nonce);
    }

    /// @notice The hash a strategy's signer signs to send its sleeve out (`bps` of the strategy into `target`) or,
    /// with bps = 0, to bring it home. Same nonce as range signals.
    function sleeveHash(uint256 id, uint256 target, uint256 bps, uint64 deadline) public view returns (bytes32) {
        return keccak256(
            abi.encode(block.chainid, address(this), "sleeve", id, signalNonce[id], target, bps, deadline)
        );
    }

    /// @notice Submit a signed sleeve instruction. Anyone may relay it; the vault enforces the strategy's sleeve
    /// terms, the price guard and the cooldown.
    function sleeveWithSignal(uint256 id, uint256 target, uint256 bps, uint64 deadline, bytes calldata sig) external {
        (address signer, uint64 nonce) = _useSignal(id, sleeveHash(id, target, bps, deadline), deadline, sig);
        if (bps == 0) vault.recallSleeve(id);
        else vault.deploySleeve(id, target, bps);
        emit SleeveSignalApplied(id, signer, target, bps, nonce);
    }

    /// @dev Check a signal's deadline and signature against the strategy's signer, and consume its nonce.
    function _useSignal(uint256 id, bytes32 hash, uint64 deadline, bytes calldata sig)
        internal
        returns (address signer, uint64 nonce)
    {
        if (block.timestamp > deadline) revert SignalExpired();
        signer = signerOf[id];
        if (signer == address(0) || ECDSA.recover(MessageHashUtils.toEthSignedMessageHash(hash), sig) != signer) {
            revert BadSignature();
        }
        nonce = signalNonce[id]++;
    }

    // ================================================================ timelocked upgrades

    /// @notice Curator schedules a policy change. LPs get UPGRADE_DELAY to leave (withdrawals are never blocked).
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
        vault.setPolicy(id, u.policy, u.params);
        emit UpgradeExecuted(id, address(u.policy));
    }

    // ---------------------------------------------------------------- internals

    /// @dev The i-th newest checkpoint in a ring.
    function _at(CheckpointRing storage r, uint256 i) internal view returns (Checkpoint storage) {
        return r.items[(r.index + CHECKPOINTS - i) % CHECKPOINTS];
    }

    /// @dev Same pair as `a`, has shares, and is not about to change policy or signer.
    function _eligible(OmegaTypes.Strategy memory a, uint256 id) internal view returns (bool) {
        if (vault.totalSupply(id) == 0 || pendingUpgrade[id].eta != 0 || pendingSigner[id].eta != 0) return false;
        OmegaTypes.Strategy memory b = vault.getStrategy(id);
        return Currency.unwrap(a.key.currency0) == Currency.unwrap(b.key.currency0)
            && Currency.unwrap(a.key.currency1) == Currency.unwrap(b.key.currency1);
    }

    /// @dev Alpha of a share that held (old0, old1) and now holds (new0, new1), against holding, at `sqrtX`.
    function _alphaE9(uint256 old0, uint256 old1, uint256 new0, uint256 new1, uint160 sqrtX)
        internal
        pure
        returns (int64, bool)
    {
        uint256 hold = PositionMath.value1(old0, old1, sqrtX);
        if (hold == 0) return (0, false);
        uint256 cur = PositionMath.value1(new0, new1, sqrtX);
        int256 a = cur >= hold
            ? int256(FullMath.mulDiv(cur - hold, 1e9, hold))
            : -int256(FullMath.mulDiv(hold - cur, 1e9, hold));
        if (a > type(int64).max) a = type(int64).max;
        return (int64(a), true);
    }

    /// @dev Value in token1, at the pool's TWAP, of `shares` of a strategy.
    function _valueAtTwap(uint256 id, uint256 shares) internal view returns (uint256) {
        if (shares == 0) return 0;
        Live memory l = _live(id);
        return FullMath.mulDiv(PositionMath.value1(l.twap0, l.twap1, l.sqrtTwap), shares, l.supply);
    }

    function _live(uint256 id) internal view returns (Live memory l) {
        OmegaTypes.Strategy memory s = vault.getStrategy(id);
        PoolId poolId = s.key.toId();
        l.poolId = poolId;
        (l.sqrtP, l.tick,,) = poolManager.getSlot0(poolId);
        (uint32 window,,) = vault.guard();
        (, l.vol, l.twap) = hook.observe(poolId, window);
        l.sqrtTwap = TickMath.getSqrtPriceAtTick(l.twap);
        l.supply = vault.totalSupply(id);
        l.inRange = s.liquidity > 0 && l.tick >= s.tickLower && l.tick < s.tickUpper;

        (l.amount0, l.amount1) = PositionMath.amountsFor(s.tickLower, s.tickUpper, s.liquidity, l.sqrtP, l.tick);
        l.amount0 += s.idle0;
        l.amount1 += s.idle1;
        // Scores are built from the position as it would stand with the pool at its TWAP. A position's token mix
        // is a function of the price, so this takes the spot price out of the measurement altogether: pushing
        // spot around inside the guard band at checkpoint time changes nothing that is recorded.
        (l.twap0, l.twap1) = PositionMath.amountsFor(s.tickLower, s.tickUpper, s.liquidity, l.sqrtTwap, l.twap);
        l.twap0 += s.idle0;
        l.twap1 += s.idle1;
        (l.c.acc0, l.c.acc1) = (s.acc0, s.acc1);
        if (s.liquidity > 0 && l.supply > 0) {
            // fees accrued in the position and not yet collected by a poke
            (uint256 fg0, uint256 fg1) = poolManager.getFeeGrowthInside(poolId, s.tickLower, s.tickUpper);
            (, uint256 last0, uint256 last1) =
                poolManager.getPositionInfo(poolId, address(vault), s.tickLower, s.tickUpper, bytes32(id));
            uint256 f0;
            uint256 f1;
            unchecked {
                f0 = FullMath.mulDiv(fg0 - last0, s.liquidity, FixedPoint128.Q128);
                f1 = FullMath.mulDiv(fg1 - last1, s.liquidity, FixedPoint128.Q128);
            }
            l.amount0 += f0;
            l.amount1 += f1;
            l.twap0 += f0;
            l.twap1 += f1;
            l.c.acc0 += FullMath.mulDiv(f0, 1e18, l.supply);
            l.c.acc1 += FullMath.mulDiv(f1, 1e18, l.supply);
        }

        // a sleeve is part of the strategy: its share of the target strategy's assets counts as its own
        {
            (uint256 target, uint256 held,,,,,) = vault.sleeves(id);
            if (held != 0) {
                Live memory t = _live(target); // a target never has a sleeve itself, so this goes one level deep
                l.amount0 += FullMath.mulDiv(t.amount0, held, t.supply);
                l.amount1 += FullMath.mulDiv(t.amount1, held, t.supply);
                l.twap0 += FullMath.mulDiv(t.twap0, held, t.supply);
                l.twap1 += FullMath.mulDiv(t.twap1, held, t.supply);
            }
        }

        l.c.ts = uint32(block.timestamp);
        (l.c.inRangeSecs,) = hook.timeInRange(id, poolId);
        if (l.supply > 0) {
            l.c.priced = true;
            l.c.per0 = FullMath.mulDiv(l.twap0, 1e18, l.supply);
            l.c.per1 = FullMath.mulDiv(l.twap1, 1e18, l.supply);
        }
    }

    function _absDiff(int24 a, int24 b) internal pure returns (int24) {
        return a > b ? a - b : b - a;
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }
}
