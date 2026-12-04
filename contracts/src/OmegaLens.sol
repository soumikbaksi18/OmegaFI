// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

import {CuratorHook} from "./CuratorHook.sol";
import {OmegaVault} from "./OmegaVault.sol";
import {OmegaTypes} from "./OmegaTypes.sol";
import {CuratorAutopilot, Scorecard} from "./CuratorAutopilot.sol";
import {RangeContext} from "./interfaces/IRangePolicy.sol";

/// @title OmegaLens
/// @notice Read-only companion to OmegaFI. It holds no funds and has no privileges.
///  - Views: the leaderboard, a wallet's positions, a pool's market state, in one call each.
///  - Previews: what a deposit, withdrawal, migration or rebalance would do. A preview does not re-implement the
///    vault's maths: it runs the vault's own code through `OmegaVault.simulate`, which rolls everything back and
///    returns the result. A quote therefore equals what the same call would execute, to the wei, as long as
///    nothing changes in between. Previews are not `view`; call them with eth_call.
contract OmegaLens {
    using StateLibrary for IPoolManager;

    OmegaVault public immutable vault;
    CuratorAutopilot public immutable autopilot;
    CuratorHook public immutable hook;
    IPoolManager public immutable poolManager;

    struct StrategyView {
        uint256 id;
        PoolId poolId;
        address currency0;
        address currency1;
        uint24 fee;
        address policy;
        string policyName;
        address curator;
        address signer; // manager key allowed to sign ranges, if any
        int24 tickLower;
        int24 tickUpper;
        uint256 totalShares;
        uint64 upgradeEta; // non-zero while a policy change is waiting in the timelock
        address pendingSigner; // a signer change waiting in the timelock, if any
        uint64 signerEta;
        uint32 lastRebalance;
        uint16 perfFeeBps; // the curator's share of new alpha
        uint16 sleeveLimitBps; // most of the strategy its sleeve may hold (0 = it never uses one)
        uint256 sleeveTarget; // where the sleeve is now, if one is out
        uint256 sleeveValue1; // and what it is worth, in token1
        Scorecard score;
    }

    struct PositionView {
        uint256 id;
        uint256 shares;
        uint256 amount0;
        uint256 amount1;
        uint256 value1; // in token1 at spot
    }

    struct MarketView {
        uint160 sqrtPriceX96;
        int24 tick;
        int24 twapTick;
        uint32 volTicks;
        uint24 fee;
        bool withinGuard; // false: deposits, migrations and rebalances are paused until the price settles
    }

    constructor(CuratorAutopilot _autopilot) {
        autopilot = _autopilot;
        vault = _autopilot.vault();
        hook = _autopilot.hook();
        poolManager = _autopilot.poolManager();
    }

    // ================================================================ views

    /// @notice Every strategy with its scorecard.
    function leaderboard() external view returns (StrategyView[] memory out) {
        uint256[] memory ids = vault.allStrategies();
        out = new StrategyView[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            out[i] = strategy(ids[i]);
        }
    }

    function strategy(uint256 id) public view returns (StrategyView memory v) {
        OmegaTypes.Strategy memory s = vault.getStrategy(id);
        v.id = id;
        v.poolId = s.key.toId();
        v.currency0 = address(uint160(s.key.currency0.toId()));
        v.currency1 = address(uint160(s.key.currency1.toId()));
        v.fee = s.key.fee;
        v.policy = address(s.policy);
        try s.policy.name() returns (string memory n) {
            v.policyName = n;
        } catch {}
        v.curator = s.curator;
        v.signer = autopilot.signerOf(id);
        v.tickLower = s.tickLower;
        v.tickUpper = s.tickUpper;
        v.totalShares = vault.totalSupply(id);
        (, v.upgradeEta,) = autopilot.pendingUpgrade(id);
        (v.pendingSigner, v.signerEta) = autopilot.pendingSigner(id);
        v.lastRebalance = s.lastRebalance;
        v.perfFeeBps = autopilot.perfFeeBps(id);
        {
            (uint256 target, uint256 held,,,, uint16 limitBps,) = vault.sleeves(id);
            v.sleeveLimitBps = limitBps;
            if (held != 0) (v.sleeveTarget, v.sleeveValue1) = (target, vault.sleeveValue(id));
        }
        v.score = autopilot.scorecard(id);
    }

    /// @notice Every strategy `user` holds shares in.
    function positions(address user) external view returns (PositionView[] memory out) {
        uint256[] memory ids = vault.allStrategies();
        out = new PositionView[](ids.length);
        uint256 n;
        for (uint256 i; i < ids.length; ++i) {
            uint256 shares = vault.balanceOf(user, ids[i]);
            if (shares == 0) continue;
            Scorecard memory c = autopilot.scorecard(ids[i]);
            uint256 supply = vault.totalSupply(ids[i]);
            out[n++] = PositionView({
                id: ids[i],
                shares: shares,
                amount0: FullMath.mulDiv(c.amount0, shares, supply),
                amount1: FullMath.mulDiv(c.amount1, shares, supply),
                value1: FullMath.mulDiv(c.tvl1, shares, supply)
            });
        }
        assembly {
            mstore(out, n)
        }
    }

    function market(PoolId poolId) public view returns (MarketView memory m) {
        (m.sqrtPriceX96, m.tick,, m.fee) = poolManager.getSlot0(poolId);
        (uint32 window, int24 maxDeviation,) = vault.guard();
        (, m.volTicks, m.twapTick) = hook.observe(poolId, window);
        int24 diff = m.tick > m.twapTick ? m.tick - m.twapTick : m.twapTick - m.tick;
        m.withinGuard = diff <= maxDeviation && poolManager.getLiquidity(poolId) > 0;
    }

    /// @notice The range a strategy's policy would choose right now (what `rebalance()` would apply).
    function targetRange(uint256 id) external view returns (int24, int24) {
        OmegaTypes.Strategy memory s = vault.getStrategy(id);
        MarketView memory m = market(s.key.toId());
        return s.policy.computeRange(
            RangeContext({twapTick: m.twapTick, spotTick: m.tick, volTicks: m.volTicks, tickSpacing: s.key.tickSpacing}),
            s.params
        );
    }

    // ================================================================ previews (eth_call)

    /// @notice Shares and token amounts a deposit of up to (amount0Max, amount1Max) would produce. Needs no approval.
    function previewDeposit(uint256 id, uint256 amount0Max, uint256 amount1Max)
        external
        returns (uint256 shares, uint256 amount0, uint256 amount1)
    {
        return abi.decode(
            _quote(OmegaTypes.Op.Deposit, abi.encode(id, msg.sender, amount0Max, amount1Max)),
            (uint256, uint256, uint256)
        );
    }

    /// @notice Tokens `user` would receive for burning `shares`.
    function previewWithdraw(uint256 id, address user, uint256 shares) external returns (uint256 amount0, uint256 amount1) {
        return abi.decode(_quote(OmegaTypes.Op.Withdraw, abi.encode(id, user, shares, user)), (uint256, uint256));
    }

    /// @notice Shares of `toId` that `user` would receive for migrating `shares` of `fromId`.
    function previewMigrate(address user, uint256 fromId, uint256 toId, uint256 shares)
        external
        returns (uint256 sharesOut)
    {
        return abi.decode(_quote(OmegaTypes.Op.Migrate, abi.encode(fromId, toId, user, shares)), (uint256));
    }

    /// @notice Dry run for managers: would the vault accept this signed range right now?
    /// @return ok true if `rebalanceWithSignal` would go through (given a valid signature)
    /// @return reason the vault's revert data when it would not (BadRange, PriceGuard, RebalanceCooldown, ...)
    function wouldAccept(uint256 id, int24 tickLower, int24 tickUpper) external returns (bool ok, bytes memory reason) {
        (ok, reason) = _simulate(OmegaTypes.Op.Rebalance, abi.encode(id, tickLower, tickUpper, true));
        if (ok) reason = "";
    }

    /// @notice Dry run of a policy rebalance. It does not check who may call `rebalance` (the curator at any
    /// time, anyone once the TWAP has left the range).
    function wouldRebalance(uint256 id) external returns (bool ok, bytes memory reason) {
        (ok, reason) = _simulate(OmegaTypes.Op.Rebalance, abi.encode(id, int24(0), int24(0), false));
        if (ok) reason = "";
    }

    // ---------------------------------------------------------------- internals

    /// @dev Result of a simulated operation; bubbles the vault's revert if the operation itself would fail.
    function _quote(OmegaTypes.Op op, bytes memory args) internal returns (bytes memory result) {
        bool ok;
        (ok, result) = _simulate(op, args);
        if (!ok) {
            assembly {
                revert(add(result, 32), mload(result))
            }
        }
    }

    /// @return ok whether the operation would succeed
    /// @return data its return data if so, the revert data otherwise
    function _simulate(OmegaTypes.Op op, bytes memory args) internal returns (bool ok, bytes memory data) {
        try vault.simulate(op, args) {}
        catch (bytes memory err) {
            if (err.length >= 4 && bytes4(err) == OmegaTypes.Simulated.selector) {
                assembly {
                    // drop the 4-byte selector in place
                    let len := mload(err)
                    err := add(err, 4)
                    mstore(err, sub(len, 4))
                }
                return (true, abi.decode(err, (bytes)));
            }
            return (false, err);
        }
    }
}
