// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

import {CuratorHook} from "../CuratorHook.sol";
import {OmegaTypes} from "../OmegaTypes.sol";
import {RangeContext} from "../interfaces/IRangePolicy.sol";

/// @notice The vault's building blocks, as internal functions shared by OmegaVault and VaultLogic. They run in
/// the vault's context either way, so `address(this)` is always the vault.
library VaultOps {
    using StateLibrary for IPoolManager;

    /// @dev Every strategy owns one position in its pool, keyed by salt = strategy id.
    function modify(IPoolManager pm, uint256 id, OmegaTypes.Strategy storage s, int256 liquidityDelta)
        internal
        returns (BalanceDelta delta)
    {
        (delta,) = pm.modifyLiquidity(
            s.key,
            ModifyLiquidityParams({
                tickLower: s.tickLower, tickUpper: s.tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(id)
            }),
            ""
        );
    }

    /// @dev Collect accrued fees into idle claims and credit them to every share.
    function poke(IPoolManager pm, uint256 id, OmegaTypes.Strategy storage s, uint256 supply) internal {
        if (s.liquidity == 0) return;
        BalanceDelta fees = modify(pm, id, s, 0);
        uint256 f0 = uint128(fees.amount0());
        uint256 f1 = uint128(fees.amount1());
        if (f0 > 0) {
            pm.mint(address(this), s.key.currency0.toId(), f0);
            s.idle0 += u128(f0);
            s.acc0 += FullMath.mulDiv(f0, 1e18, supply);
        }
        if (f1 > 0) {
            pm.mint(address(this), s.key.currency1.toId(), f1);
            s.idle1 += u128(f1);
            s.acc1 += FullMath.mulDiv(f1, 1e18, supply);
        }
    }

    /// @dev Turn a leftover net delta into vault-held claims (positive) or pay a shortfall from claims (negative).
    function settleClaims(IPoolManager pm, Currency c, int256 net) internal {
        if (net > 0) pm.mint(address(this), c.toId(), uint256(net));
        else if (net < 0) pm.burn(address(this), c.toId(), uint256(-net));
    }

    /// @dev Spot, TWAP, volatility and fee of a pool. With `enforce`, reverts unless the pool has liquidity at
    /// the current price and spot is within `g.maxDeviation` ticks of the TWAP.
    function market(IPoolManager pm, CuratorHook hook, OmegaTypes.Guard memory g, PoolId poolId, bool enforce)
        internal
        view
        returns (OmegaTypes.Market memory m)
    {
        (m.sqrtP, m.tick,, m.fee) = pm.getSlot0(poolId);
        (, m.vol, m.twap) = hook.observe(poolId, g.twapWindow);
        if (enforce) {
            // with no liquidity at the current price, spot and TWAP can both be moved for free: there is no price
            if (pm.getLiquidity(poolId) == 0) revert OmegaTypes.PriceUnanchored();
            int24 diff = m.tick > m.twap ? m.tick - m.twap : m.twap - m.tick;
            if (diff > g.maxDeviation) revert OmegaTypes.PriceGuard(m.tick, m.twap);
        }
    }

    function policyRange(OmegaTypes.Strategy storage s, OmegaTypes.Market memory m)
        internal
        view
        returns (int24, int24)
    {
        return s.policy.computeRange(
            RangeContext({twapTick: m.twap, spotTick: m.tick, volTicks: m.vol, tickSpacing: s.key.tickSpacing}),
            s.params
        );
    }

    function amountsFor(int24 lower, int24 upper, uint128 liq, uint160 sqrtP, int24 tick, bool roundUp)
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

    /// @dev Value of (a0, a1) in token1 at sqrtP.
    function value1(uint256 a0, uint256 a1, uint160 sqrtP) internal pure returns (uint256) {
        return FullMath.mulDiv(a0, FullMath.mulDiv(sqrtP, sqrtP, 1 << 64), 1 << 128) + a1;
    }

    /// @dev Checked narrowing. A silent wrap here would let a caller mint shares without paying for them.
    function u128(uint256 x) internal pure returns (uint128) {
        if (x > type(uint128).max) revert OmegaTypes.Overflow();
        return uint128(x);
    }

    function sub1(uint256 x) internal pure returns (uint256) {
        return x > 0 ? x - 1 : 0;
    }

    function min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }
}
