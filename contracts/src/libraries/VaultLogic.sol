// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";

import {CuratorHook} from "../CuratorHook.sol";
import {OmegaTypes} from "../OmegaTypes.sol";
import {VaultOps} from "./VaultOps.sol";

/// @title VaultLogic
/// @notice The bulk of OmegaVault's logic (rebalancing, migration, joining and leaving a strategy pro-rata, fee
/// vesting bookkeeping), deployed as its own library so the vault stays under the contract size limit.
/// The vault calls it by delegatecall, so it reads and writes the vault's storage and acts as the vault at the
/// PoolManager; it holds nothing itself.
library VaultLogic {
    using StateLibrary for IPoolManager;

    int24 internal constant MAX_RANGE_WIDTH = 40_000;
    uint32 internal constant OUT_OF_RANGE_COOLDOWN = 10 minutes;

    /// @notice The rule every range must pass, whoever chose it (a rule contract or a signer): aligned, within
    /// usable ticks, and holding the TWAP well inside it, at least `maxDeviation` ticks and at least a quarter of
    /// the range's width from either edge. So a range cannot be placed where the next ordinary price move knocks
    /// it out, and nobody can flip a strategy between two lopsided ranges to push its whole balance through the
    /// pool: the token mix can only move so far per rebalance. A signed range is also capped in width.
    function checkRange(int24 spacing, int24 lower, int24 upper, int24 twap, int24 maxDeviation, bool capWidth)
        public
        pure
    {
        if (
            lower >= upper || lower % spacing != 0 || upper % spacing != 0 || lower < TickMath.minUsableTick(spacing)
                || upper > TickMath.maxUsableTick(spacing)
        ) revert OmegaTypes.BadRange();
        int24 margin = (upper - lower) / 4;
        if (margin < maxDeviation) margin = maxDeviation;
        if (twap - lower < margin || upper - twap <= margin || (capWidth && upper - lower > MAX_RANGE_WIDTH)) {
            revert OmegaTypes.BadRange();
        }
    }

    /// @notice Re-centre a strategy: on its policy's range, or on a manager-signed one (`signal`). All the checks
    /// (price guard, cooldown, range validation) are in here, so a simulation exercises them too.
    function run(
        OmegaTypes.Strategy storage s,
        IPoolManager poolManager,
        CuratorHook hook,
        OmegaTypes.Guard memory g,
        uint256 id,
        int24 lower,
        int24 upper,
        bool signal,
        uint256 supply
    ) external {
        PoolId poolId = s.key.toId();
        OmegaTypes.Market memory m = VaultOps.market(poolManager, hook, g, poolId, true);

        // a strategy that is earning may be moved once per cooldown; one that is not, sooner
        bool earning = m.twap >= s.tickLower && m.twap < s.tickUpper;
        if (s.lastRebalance != 0 && block.timestamp < s.lastRebalance + (earning ? g.cooldown : OUT_OF_RANGE_COOLDOWN))
        {
            revert OmegaTypes.RebalanceCooldown();
        }

        if (!signal) (lower, upper) = VaultOps.policyRange(s, m);
        checkRange(s.key.tickSpacing, lower, upper, m.twap, g.maxDeviation, signal);

        VaultOps.poke(poolManager, id, s, supply);
        int256 net0;
        int256 net1;
        if (s.liquidity > 0) {
            BalanceDelta d = VaultOps.modify(poolManager, id, s, -int256(uint256(s.liquidity)));
            s.liquidity = 0;
            net0 = d.amount0();
            net1 = d.amount1();
        }
        uint256 total0 = uint256(net0) + s.idle0;
        uint256 total1 = uint256(net1) + s.idle1;
        s.tickLower = lower;
        s.tickUpper = upper;
        s.lastRebalance = uint32(block.timestamp);

        // Swap the surplus token through the pool so the new range can use (almost) everything. The price limit
        // sits at the edge of the guard band around the TWAP, so the strategy never trades at a price further
        // than `maxDeviation` from the TWAP, however thin the pool is; whatever cannot be swapped inside the band
        // stays idle. With no other liquidity in the pool there is nothing to trade against, so no swap is made.
        if (poolManager.getLiquidity(poolId) > 0) {
            (uint160 sqrtP, int24 tick) = (m.sqrtP, m.tick);
            // two passes: the first swap's own price impact shifts the target ratio; the second trims the overshoot
            for (uint256 pass; pass < 2; ++pass) {
                (uint256 r0, uint256 r1) = VaultOps.amountsFor(lower, upper, 1e18, sqrtP, tick, false);
                uint256 value = VaultOps.value1(total0, total1, sqrtP);
                uint256 unit = VaultOps.value1(r0, r1, sqrtP);
                uint256 want0 = FullMath.mulDiv(value, r0, unit);
                bool zeroForOne = total0 > want0;
                uint256 amountIn =
                    zeroForOne ? total0 - want0 : total1 - VaultOps.min(total1, FullMath.mulDiv(value, r1, unit));
                uint160 limit =
                    TickMath.getSqrtPriceAtTick(zeroForOne ? m.twap - g.maxDeviation : m.twap + g.maxDeviation);
                if (amountIn == 0 || (zeroForOne ? limit >= sqrtP : limit <= sqrtP)) break;
                BalanceDelta sd = poolManager.swap(
                    s.key,
                    SwapParams({zeroForOne: zeroForOne, amountSpecified: -int256(amountIn), sqrtPriceLimitX96: limit}),
                    ""
                );
                net0 += sd.amount0();
                net1 += sd.amount1();
                total0 = uint256(int256(total0) + sd.amount0());
                total1 = uint256(int256(total1) + sd.amount1());
                (sqrtP, tick,,) = poolManager.getSlot0(poolId);
            }
            m.sqrtP = sqrtP;
        }

        uint128 newL = LiquidityAmounts.getLiquidityForAmounts(
            m.sqrtP, TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), VaultOps.sub1(total0), VaultOps.sub1(total1)
        );
        uint256 cost0;
        uint256 cost1;
        if (newL > 0) {
            BalanceDelta d = VaultOps.modify(poolManager, id, s, int256(uint256(newL)));
            s.liquidity = newL;
            cost0 = uint128(-d.amount0());
            cost1 = uint128(-d.amount1());
        }
        // what the range could not use (swap fee, price impact, rounding) stays idle
        s.idle0 = VaultOps.u128(total0 - cost0);
        s.idle1 = VaultOps.u128(total1 - cost1);
        VaultOps.settleClaims(poolManager, s.key.currency0, net0 - int256(cost0));
        VaultOps.settleClaims(poolManager, s.key.currency1, net1 - int256(cost1));

        hook.track(id, poolId, lower, upper);
        emit OmegaTypes.Rebalance(id, lower, upper, newL, signal);
    }

    /// @notice Move the slice of strategy `a` behind `shares` into strategy `b`, and return the shares of `b` it
    /// buys. The caller (the vault) burns and mints the shares; everything else happens here.
    function migrate(
        OmegaTypes.Strategy storage a,
        OmegaTypes.Strategy storage b,
        IPoolManager poolManager,
        CuratorHook hook,
        OmegaTypes.Guard memory g,
        uint256[2] memory ids, // fromId, toId
        uint256 shares,
        uint256 supplyA,
        uint256 supplyB,
        // sleeves: [0],[1] tokens already pulled out of `a`'s sleeve for these shares (owed to the vault by the
        // PoolManager, like the rest of the bundle); [2],[3] what `b`'s sleeve holds, part of what its shares are worth
        uint256[4] memory extra
    ) external returns (uint256 sharesOut) {
        if (shares == 0) revert OmegaTypes.ZeroShares();
        if (
            Currency.unwrap(a.key.currency0) != Currency.unwrap(b.key.currency0)
                || Currency.unwrap(a.key.currency1) != Currency.unwrap(b.key.currency1)
        ) revert OmegaTypes.PairMismatch();
        if (supplyB == 0) revert OmegaTypes.NotSeeded(); // the first money into a strategy comes from its curator
        OmegaTypes.Market memory m = VaultOps.market(poolManager, hook, g, a.key.toId(), true);
        int24 twapA = m.twap;
        m = VaultOps.market(poolManager, hook, g, b.key.toId(), true);
        // Each pool is checked against its own history; this checks them against each other. Two pools of the
        // same pair that disagree on the price are not one market, and moving value between them at either
        // pool's price would hand the difference to someone.
        if ((twapA > m.twap ? twapA - m.twap : m.twap - twapA) > g.maxDeviation) {
            revert OmegaTypes.PriceGuard(twapA, m.twap);
        }
        VaultOps.poke(poolManager, ids[0], a, supplyA);
        VaultOps.poke(poolManager, ids[1], b, supplyB);

        // 1. pull a pro-rata slice out of `from` (liquidity + idle); nothing is taken from the PoolManager
        uint256 bundle0;
        uint256 bundle1;
        int256 net0;
        int256 net1;
        {
            uint128 dL = VaultOps.u128(FullMath.mulDiv(a.liquidity, shares, supplyA));
            uint256 part0 = FullMath.mulDiv(a.idle0, shares, supplyA);
            uint256 part1 = FullMath.mulDiv(a.idle1, shares, supplyA);
            a.idle0 -= VaultOps.u128(part0);
            a.idle1 -= VaultOps.u128(part1);
            if (dL > 0) {
                BalanceDelta d = VaultOps.modify(poolManager, ids[0], a, -int256(uint256(dL)));
                a.liquidity -= dL;
                net0 = d.amount0();
                net1 = d.amount1();
            }
            net0 += int256(extra[0]);
            net1 += int256(extra[1]);
            bundle0 = uint256(net0) + part0;
            bundle1 = uint256(net1) + part1;
        }

        // 2. price the bundle against `to` (before it changes). A bundle in `to`'s own token mix is priced the
        // same at any price; only the mismatched part is price-sensitive, so it is valued at the worse of spot
        // and TWAP and charged the pool fee. Neither a pushed spot nor a stale TWAP can favour the newcomer.
        {
            (uint256 t0, uint256 t1) =
                VaultOps.amountsFor(b.tickLower, b.tickUpper, b.liquidity, m.sqrtP, m.tick, true);
            t0 += b.idle0 + extra[2];
            t1 += b.idle1 + extra[3];
            sharesOut = VaultOps.min(
                _sharesFor(bundle0, bundle1, t0, t1, supplyB, m.fee, m.sqrtP),
                _sharesFor(bundle0, bundle1, t0, t1, supplyB, m.fee, TickMath.getSqrtPriceAtTick(m.twap))
            );
        }

        // 3. add as much liquidity as the bundle allows; the rest becomes `to`'s idle balance
        uint128 addL = LiquidityAmounts.getLiquidityForAmounts(
            m.sqrtP,
            TickMath.getSqrtPriceAtTick(b.tickLower),
            TickMath.getSqrtPriceAtTick(b.tickUpper),
            VaultOps.sub1(bundle0),
            VaultOps.sub1(bundle1)
        );
        uint256 cost0;
        uint256 cost1;
        if (addL > 0) {
            BalanceDelta d = VaultOps.modify(poolManager, ids[1], b, int256(uint256(addL)));
            b.liquidity += addL;
            cost0 = uint128(-d.amount0());
            cost1 = uint128(-d.amount1());
        }
        // cost <= bundle thanks to the _sub1 margin, so this never underflows
        b.idle0 += VaultOps.u128(bundle0 - cost0);
        b.idle1 += VaultOps.u128(bundle1 - cost1);
        // net = removed - added; idle moved between strategies is pure bookkeeping on the same claims
        VaultOps.settleClaims(poolManager, b.key.currency0, net0 - int256(cost0));
        VaultOps.settleClaims(poolManager, b.key.currency1, net1 - int256(cost1));

        if (sharesOut == 0) revert OmegaTypes.ZeroShares();
    }

    /// @dev Shares of a strategy holding (t0, t1) that a bundle (b0, b1) buys at price `sqrtX`, after the pool fee
    /// on the part of the bundle that does not match the strategy's own token mix.
    function _sharesFor(uint256 b0, uint256 b1, uint256 t0, uint256 t1, uint256 supply, uint24 fee, uint160 sqrtX)
        internal
        pure
        returns (uint256)
    {
        uint256 vIn = VaultOps.value1(b0, b1, sqrtX);
        uint256 vB = VaultOps.value1(t0, t1, sqrtX);
        if (vB == 0) return 0;
        uint256 in0 = vIn - b1; // token0 side of the bundle, in token1
        uint256 like0 = FullMath.mulDiv(vIn, vB - t1, vB); // what a like-for-like bundle would hold in token0
        uint256 mismatch = in0 > like0 ? in0 - like0 : like0 - in0;
        return FullMath.mulDiv(vIn - FullMath.mulDivRoundingUp(mismatch, fee, 1_000_000), supply, vB);
    }

    /// @dev Add `shares` worth of a strategy pro-rata: liquidity and idle, rounded up, in favour of existing
    /// holders. Returns what that costs; the caller mints the shares and collects the cost.
    function join(OmegaTypes.Strategy storage s, IPoolManager poolManager, uint256 id, uint256 shares, uint256 supply)
        external
        returns (uint256 pay0, uint256 pay1)
    {
        uint128 dL = VaultOps.u128(FullMath.mulDivRoundingUp(s.liquidity, shares, supply));
        uint256 idle0 = FullMath.mulDivRoundingUp(s.idle0, shares, supply);
        uint256 idle1 = FullMath.mulDivRoundingUp(s.idle1, shares, supply);
        if (dL > 0) {
            BalanceDelta d = VaultOps.modify(poolManager, id, s, int256(uint256(dL)));
            pay0 = uint128(-d.amount0());
            pay1 = uint128(-d.amount1());
            s.liquidity += dL;
        }
        // idle slice: mint claims to the vault, paid for by whoever is joining
        if (idle0 > 0) {
            poolManager.mint(address(this), s.key.currency0.toId(), idle0);
            s.idle0 += VaultOps.u128(idle0);
            pay0 += idle0;
        }
        if (idle1 > 0) {
            poolManager.mint(address(this), s.key.currency1.toId(), idle1);
            s.idle1 += VaultOps.u128(idle1);
            pay1 += idle1;
        }
    }

    /// @dev Remove `shares` worth of a strategy pro-rata, rounded down. The tokens are left owed to the vault at
    /// the PoolManager; the caller burns the shares and decides where the tokens go.
    function exit(OmegaTypes.Strategy storage s, IPoolManager poolManager, uint256 id, uint256 shares, uint256 supply)
        external
        returns (uint256 out0, uint256 out1)
    {
        uint128 dL = VaultOps.u128(FullMath.mulDiv(s.liquidity, shares, supply));
        uint256 idle0 = FullMath.mulDiv(s.idle0, shares, supply);
        uint256 idle1 = FullMath.mulDiv(s.idle1, shares, supply);
        if (dL > 0) {
            BalanceDelta d = VaultOps.modify(poolManager, id, s, -int256(uint256(dL)));
            s.liquidity -= dL;
            out0 = uint128(d.amount0());
            out1 = uint128(d.amount1());
        }
        if (idle0 > 0) {
            s.idle0 -= VaultOps.u128(idle0);
            poolManager.burn(address(this), s.key.currency0.toId(), idle0);
            out0 += idle0;
        }
        if (idle1 > 0) {
            s.idle1 -= VaultOps.u128(idle1);
            poolManager.burn(address(this), s.key.currency1.toId(), idle1);
            out1 += idle1;
        }
    }

    /// @dev Fold `shares` arriving for a holder into their stake: entry time and entry index are share-weighted
    /// averages, carried fees add up. `bal` is the holder's balance before the shares arrive.
    function stakeIn(
        OmegaTypes.Stake storage k,
        uint256 bal,
        uint256 shares,
        uint32 since,
        uint256[2] memory carried,
        uint256[2] memory entryAcc
    ) external {
        uint256 sum = bal + shares;
        if (sum == 0) return;
        k.since = uint32((bal * k.since + shares * since) / sum);
        // rounded up: a holder's recorded entry index is never below the truth, so earned fees are never overstated
        k.entryAcc0 = FullMath.mulDiv(bal, k.entryAcc0, sum) + FullMath.mulDivRoundingUp(shares, entryAcc[0], sum);
        k.entryAcc1 = FullMath.mulDiv(bal, k.entryAcc1, sum) + FullMath.mulDivRoundingUp(shares, entryAcc[1], sum);
        k.carried0 += VaultOps.u128(carried[0]);
        k.carried1 += VaultOps.u128(carried[1]);
    }

    /// @dev Take `shares` out of a holder's stake of `bal` shares. Returns the fees those shares have earned (in
    /// this strategy since entry, plus their part of what was carried in) and the stake's clock.
    function stakeOut(OmegaTypes.Stake storage k, OmegaTypes.Strategy storage s, uint256 bal, uint256 shares)
        external
        returns (uint256 earned0, uint256 earned1, uint32 since)
    {
        since = k.since;
        if (bal == 0 || shares > bal) return (0, 0, since); // the burn that follows reverts
        uint256 c0 = uint256(k.carried0) * shares / bal;
        uint256 c1 = uint256(k.carried1) * shares / bal;
        k.carried0 -= uint128(c0);
        k.carried1 -= uint128(c1);
        earned0 = c0 + (s.acc0 > k.entryAcc0 ? FullMath.mulDiv(shares, s.acc0 - k.entryAcc0, 1e18) : 0);
        earned1 = c1 + (s.acc1 > k.entryAcc1 ? FullMath.mulDiv(shares, s.acc1 - k.entryAcc1, 1e18) : 0);
    }
}
