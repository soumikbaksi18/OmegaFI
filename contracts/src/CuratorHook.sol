// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/src/base/BaseHook.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

import {TickOracle} from "./libraries/TickOracle.sol";

/// @title CuratorHook
/// @notice The gate and the measuring instrument of OmegaFI. It holds no funds.
///  - Gate:    only the OmegaVault may add liquidity to a pool that uses this hook, and donations are refused,
///             so every unit of liquidity and every fee in the pool is accounted for by a strategy.
///  - Measure: after every swap it feeds its own TWAP + volatility oracle, updates each strategy's
///             time-in-range, and adds the swap to the pool's volume map (how much traded at each price band).
///             Nobody reports these numbers; they come from the swaps themselves.
///  - Price:   in a pool created with a dynamic fee, the swap fee follows the measured volatility: cheap when the
///             market is calm, dearer when it is moving and LPs are losing more to arbitrage.
/// Funds, shares, migration and rebalancing live in OmegaVault.
contract CuratorHook is BaseHook {
    using StateLibrary for IPoolManager;
    using TickOracle for TickOracle.State;

    uint32 public constant ORACLE_MIN_INTERVAL = 60;
    uint256 public constant MAX_STRATEGIES_PER_POOL = 8; // bounds the afterSwap loop
    /// @notice Dynamic-fee pools: fee = MIN_DYNAMIC_FEE + volatility (ticks per oracle snapshot) * FEE_PER_VOL_TICK,
    /// capped at MAX_DYNAMIC_FEE. In hundredths of a basis point: 500 = 0.05%, 10_000 = 1%.
    uint24 public constant MIN_DYNAMIC_FEE = 500;
    uint24 public constant MAX_DYNAMIC_FEE = 10_000;
    uint24 public constant FEE_PER_VOL_TICK = 50;
    /// @notice The volume map is kept per day; readers add today's and yesterday's, so they always see 24-48h.
    uint32 public constant VOLUME_EPOCH = 1 days;

    /// @notice A strategy's range and how long the pool price has spent inside it. One storage slot.
    /// Written only when the price crosses a range edge (or the range changes), not on every swap.
    struct Tracker {
        int24 tickLower;
        int24 tickUpper;
        uint32 inRangeSecs; // settled in-range time, up to `sinceTs`
        uint32 sinceTs; // start of the current in-range stretch (meaningful only while in range)
        uint32 createdTs;
    }

    address public immutable deployer;
    /// @notice The OmegaVault: the only liquidity provider these pools accept.
    address public vault;

    mapping(PoolId => TickOracle.State) internal _oracles;
    mapping(PoolId => uint256[]) internal _poolStrategies;
    mapping(uint256 id => Tracker) internal _trackers;
    /// @dev token1 volume per price band: key = (epoch << 24) | uint24(band), band = floor(tick / tickSpacing)
    mapping(PoolId => mapping(uint256 => uint256)) internal _volume;

    event VaultSet(address vault);
    event OutOfRange(uint256 indexed id, int24 tick);

    error OnlyVaultLiquidity();
    error DonationsDisabled();
    error NotVault();
    error NotDeployer();
    error VaultAlreadySet();
    error TooManyStrategies();

    constructor(IPoolManager _manager, address _deployer) BaseHook(_manager) {
        deployer = _deployer;
    }

    /// @notice One-time wiring (the vault is deployed after the hook, since it needs the hook's address).
    function setVault(address _vault) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (vault != address(0)) revert VaultAlreadySet();
        vault = _vault;
        emit VaultSet(_vault);
    }

    // ================================================================ hook permissions & callbacks

    function getHookPermissions() public pure override returns (Hooks.Permissions memory p) {
        p.afterInitialize = true; // start the oracle
        p.beforeAddLiquidity = true; // liquidity only through the vault's strategies
        p.afterSwap = true; // oracle + time in range
        p.beforeDonate = true; // fees can only come from swaps
    }

    function _afterInitialize(address, PoolKey calldata key, uint160, int24 tick) internal override returns (bytes4) {
        _oracles[key.toId()].initialize(tick);
        if (LPFeeLibrary.isDynamicFee(key.fee)) poolManager.updateDynamicLPFee(key, MIN_DYNAMIC_FEE);
        return this.afterInitialize.selector;
    }

    function _beforeAddLiquidity(address sender, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        internal
        view
        override
        returns (bytes4)
    {
        if (sender != vault) revert OnlyVaultLiquidity();
        return this.beforeAddLiquidity.selector;
    }

    /// @dev A donation would pay "fees" to in-range strategies without any trading, which could be used to fake a
    /// strategy's measured performance. Refusing them keeps every recorded fee tied to a real swap.
    function _beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        internal
        pure
        override
        returns (bytes4)
    {
        revert DonationsDisabled();
    }

    function _afterSwap(address, PoolKey calldata key, SwapParams calldata, BalanceDelta delta, bytes calldata)
        internal
        override
        returns (bytes4, int128)
    {
        PoolId poolId = key.toId();
        TickOracle.State storage o = _oracles[poolId];
        int24 prevTick = o.lastTick;
        (, int24 tick,, uint24 lpFee) = poolManager.getSlot0(poolId);

        // volume map: credit the swap's token1 leg to the band halfway between where it started and ended
        {
            int128 a1 = delta.amount1();
            _volume[poolId][_volumeKey(
                uint32(block.timestamp) / VOLUME_EPOCH, _band((prevTick + tick) / 2, key.tickSpacing)
            )] += uint256(uint128(a1 < 0 ? -a1 : a1));
        }

        if (tick != prevTick) {
            uint32 t = uint32(block.timestamp);
            uint256[] storage ids = _poolStrategies[poolId];
            for (uint256 i; i < ids.length; ++i) {
                Tracker storage k = _trackers[ids[i]];
                (int24 lower, int24 upper) = (k.tickLower, k.tickUpper);
                bool wasIn = prevTick >= lower && prevTick < upper;
                bool isIn = tick >= lower && tick < upper;
                if (wasIn == isIn) continue;
                if (wasIn) {
                    k.inRangeSecs += t - k.sinceTs;
                    emit OutOfRange(ids[i], tick);
                } else {
                    k.sinceTs = t;
                }
            }
        }
        o.update(tick, ORACLE_MIN_INTERVAL);
        // dynamic fee: follows volatility, which is re-sampled at most once per oracle snapshot, so this
        // writes at most that often. The fee applies from the next swap on.
        if (LPFeeLibrary.isDynamicFee(key.fee)) {
            uint24 fee = dynamicFee(o.volTicks());
            if (fee != lpFee) poolManager.updateDynamicLPFee(key, fee);
        }
        return (this.afterSwap.selector, 0);
    }

    // ================================================================ vault entry point

    /// @notice Register a strategy's range, or move it after a rebalance. In-range time earned under the old
    /// range is settled first.
    function track(uint256 id, PoolId poolId, int24 tickLower, int24 tickUpper) external {
        if (msg.sender != vault) revert NotVault();
        Tracker storage k = _trackers[id];
        uint32 t = uint32(block.timestamp);
        int24 last = _oracles[poolId].lastTick;
        if (k.createdTs == 0) {
            uint256[] storage ids = _poolStrategies[poolId];
            if (ids.length >= MAX_STRATEGIES_PER_POOL) revert TooManyStrategies();
            ids.push(id);
            k.createdTs = t;
        } else if (last >= k.tickLower && last < k.tickUpper) {
            k.inRangeSecs += t - k.sinceTs;
        }
        k.tickLower = tickLower;
        k.tickUpper = tickUpper;
        k.sinceTs = t;
    }

    /// @notice Stop tracking a delisted strategy and free its slot in the pool.
    function untrack(uint256 id, PoolId poolId) external {
        if (msg.sender != vault) revert NotVault();
        uint256[] storage ids = _poolStrategies[poolId];
        for (uint256 i; i < ids.length; ++i) {
            if (ids[i] == id) {
                ids[i] = ids[ids.length - 1];
                ids.pop();
                break;
            }
        }
        delete _trackers[id];
    }

    // ================================================================ views

    /// @notice Oracle state: the tick prevailing since the last swap, volatility, and the TWAP over `window`.
    function observe(PoolId poolId, uint32 window) external view returns (int24 lastTick, uint32 vol, int24 twap) {
        TickOracle.State storage o = _oracles[poolId];
        return (o.lastTick, o.volTicks(), o.twapTick(window));
    }

    /// @notice Seconds the pool price has spent inside the strategy's range, and seconds since it was listed.
    function timeInRange(uint256 id, PoolId poolId) external view returns (uint32 inRangeSecs, uint32 trackedSecs) {
        Tracker storage k = _trackers[id];
        if (k.createdTs == 0) return (0, 0);
        uint32 t = uint32(block.timestamp);
        int24 last = _oracles[poolId].lastTick;
        inRangeSecs = k.inRangeSecs;
        if (last >= k.tickLower && last < k.tickUpper) inRangeSecs += t - k.sinceTs;
        trackedSecs = t - k.createdTs;
    }

    /// @notice The swap fee a dynamic-fee pool charges at a given volatility.
    function dynamicFee(uint32 volTicks) public pure returns (uint24) {
        uint256 fee = uint256(MIN_DYNAMIC_FEE) + uint256(volTicks) * FEE_PER_VOL_TICK;
        return fee > MAX_DYNAMIC_FEE ? MAX_DYNAMIC_FEE : uint24(fee);
    }

    /// @notice The volume map: token1 traded in each of `count` consecutive price bands starting at `firstBand`,
    /// over the current and the previous day. Band b covers ticks [b * tickSpacing, (b + 1) * tickSpacing).
    function volumeMap(PoolId poolId, int24 firstBand, uint256 count) external view returns (uint256[] memory out) {
        out = new uint256[](count);
        uint32 epoch = uint32(block.timestamp) / VOLUME_EPOCH;
        mapping(uint256 => uint256) storage v = _volume[poolId];
        for (uint256 i; i < count; ++i) {
            int24 band = firstBand + int24(int256(i));
            out[i] = v[_volumeKey(epoch, band)] + (epoch == 0 ? 0 : v[_volumeKey(epoch - 1, band)]);
        }
    }

    /// @notice The price band a tick falls in.
    function bandOf(int24 tick, int24 tickSpacing) external pure returns (int24) {
        return _band(tick, tickSpacing);
    }

    function _band(int24 tick, int24 spacing) internal pure returns (int24 band) {
        band = tick / spacing;
        if (tick < 0 && tick % spacing != 0) --band; // floor, not truncate
    }

    function _volumeKey(uint32 epoch, int24 band) internal pure returns (uint256) {
        return (uint256(epoch) << 24) | uint24(band);
    }

    function tracker(uint256 id) external view returns (Tracker memory) {
        return _trackers[id];
    }

    function poolStrategies(PoolId poolId) external view returns (uint256[] memory) {
        return _poolStrategies[poolId];
    }
}
