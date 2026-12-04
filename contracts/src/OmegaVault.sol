// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {CurrencySettler} from "@openzeppelin/uniswap-hooks/src/utils/CurrencySettler.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";

import {ERC6909TokenSupply} from "@openzeppelin/contracts/token/ERC6909/extensions/ERC6909TokenSupply.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {CuratorHook} from "./CuratorHook.sol";
import {IRangePolicy, RangeContext} from "./interfaces/IRangePolicy.sol";

/// @title OmegaVault
/// @notice The shared layer that holds all OmegaFI liquidity. Every strategy is one Uniswap v4 position owned by
/// this contract, in a pool gated by CuratorHook; LPs hold ERC-6909 shares (id = strategy id).
///  - Deposit / withdraw: always pro-rata in kind. Withdrawals are never blocked. Deposits are refused while
///    the price is away from the TWAP, and carry a `minShares` floor.
///  - Migrate: move between strategies in one transaction with zero ERC-20 transfers (flash accounting). The
///    like-for-like part of a position moves for free; the part that changes token mix is priced at the worse of
///    spot and TWAP and pays the pool fee to the strategy that absorbs it, so migration is never a free swap.
///  - Rebalance: re-centre a strategy on its policy's range, or on a range signed by its manager. Every range is
///    validated here, behind a TWAP guard and a cooldown, whoever asks.
/// Managers never hold funds: they can only choose a range, and only among ranges this contract accepts.
contract OmegaVault is IUnlockCallback, ERC6909TokenSupply, ReentrancyGuardTransient, Ownable {
    using StateLibrary for IPoolManager;
    using CurrencySettler for Currency;

    // ---------------------------------------------------------------- constants

    uint256 public constant MIN_SHARES = 1000; // burned to a dead address on first deposit (inflation guard)
    address internal constant DEAD = address(0xdEaD);
    uint256 public constant MAX_STRATEGIES = 16; // bounds the autopilot's loops
    int24 public constant MAX_RANGE_WIDTH = 40_000; // cap on manager-signed ranges
    uint32 public constant OUT_OF_RANGE_COOLDOWN = 10 minutes; // between rebalances of a strategy that is not earning

    // ---------------------------------------------------------------- types

    struct Strategy {
        PoolKey key;
        IRangePolicy policy;
        address curator;
        int24 tickLower;
        int24 tickUpper;
        uint32 lastRebalance;
        uint128 liquidity;
        uint128 idle0; // held as PoolManager ERC-6909 claims by this vault
        uint128 idle1;
        uint256 acc0; // realized fees per share, 1e18-scaled, token0
        uint256 acc1;
        bytes params;
    }

    struct Guard {
        uint32 twapWindow;
        int24 maxDeviation; // max |spot - twap| in ticks for price-sensitive actions
        uint32 cooldown; // min seconds between rebalances of a strategy that is still in range
    }

    /// @dev A pool's price state as every price-sensitive action sees it.
    struct Market {
        uint160 sqrtP;
        int24 tick;
        int24 twap;
        uint32 vol;
        uint24 fee;
    }

    enum Op {
        Deposit,
        Withdraw,
        Migrate,
        Rebalance,
        Poke
    }

    // ---------------------------------------------------------------- storage

    IPoolManager public immutable poolManager;
    CuratorHook public immutable hook;

    uint256 public strategyCount;
    uint256[] internal _allIds;
    mapping(uint256 id => Strategy) internal _strategies;

    Guard public guard;
    /// @notice CuratorAutopilot: may migrate opted-in users, relay signed ranges and swap policies after a timelock.
    address public autopilot;

    // ---------------------------------------------------------------- events & errors

    event StrategyCreated(uint256 indexed id, PoolId indexed poolId, address policy, address curator, bytes params);
    event Deposit(uint256 indexed id, address indexed user, uint256 shares, uint256 amount0, uint256 amount1);
    event Withdraw(uint256 indexed id, address indexed user, uint256 shares, uint256 amount0, uint256 amount1);
    event Migrate(
        address indexed user, uint256 indexed fromId, uint256 indexed toId, uint256 sharesIn, uint256 sharesOut
    );
    event Rebalance(uint256 indexed id, int24 tickLower, int24 tickUpper, uint128 liquidity, bool signal);
    event PolicySet(uint256 indexed id, address policy, bytes params);
    event AutopilotSet(address autopilot);

    error NotPoolManager();
    error UnknownStrategy();
    error WrongHook();
    error NativeNotSupported();
    error TooManyStrategies();
    error PairMismatch();
    error Slippage();
    error ZeroShares();
    error PriceGuard(int24 spot, int24 twap);
    error InRange();
    error BadRange();
    error RebalanceCooldown();
    error Overflow();
    error PriceUnanchored();
    error NotSeeded();
    error NotAutopilot();
    error AutopilotAlreadySet();
    /// @dev How `simulate` returns its result: the whole call is rolled back, only the answer survives.
    error Simulated(bytes result);

    modifier exists(uint256 id) {
        _exists(id);
        _;
    }

    modifier onlyAutopilot() {
        if (msg.sender != autopilot) revert NotAutopilot();
        _;
    }

    constructor(IPoolManager _manager, CuratorHook _hook, address _owner) Ownable(_owner) {
        poolManager = _manager;
        hook = _hook;
        guard = Guard({twapWindow: 30 minutes, maxDeviation: 100, cooldown: 4 hours});
    }

    // ================================================================ curation (owner)

    /// @notice List a strategy on a pool. The pool must already be initialized with the CuratorHook.
    function createStrategy(PoolKey calldata key, IRangePolicy policy, bytes calldata params, address curator)
        external
        onlyOwner
        returns (uint256 id)
    {
        if (address(key.hooks) != address(hook)) revert WrongHook();
        if (key.currency0.isAddressZero()) revert NativeNotSupported();
        if (_allIds.length >= MAX_STRATEGIES) revert TooManyStrategies();
        PoolId poolId = key.toId();

        id = ++strategyCount;
        Strategy storage s = _strategies[id];
        s.key = key;
        s.policy = policy;
        s.params = params;
        s.curator = curator;
        (s.tickLower, s.tickUpper) = _policyRange(s, _market(poolId, false));
        _allIds.push(id);
        hook.track(id, poolId, s.tickLower, s.tickUpper);

        emit StrategyCreated(id, poolId, address(policy), curator, params);
    }

    function setGuard(uint32 twapWindow, int24 maxDeviation, uint32 cooldown) external onlyOwner {
        guard = Guard(twapWindow, maxDeviation, cooldown);
    }

    /// @notice One-time wiring of the autopilot (it is deployed after the vault, since it needs the vault's address).
    function setAutopilot(address _autopilot) external onlyOwner {
        if (autopilot != address(0)) revert AutopilotAlreadySet();
        autopilot = _autopilot;
        emit AutopilotSet(_autopilot);
    }

    // ================================================================ LP actions

    /// @notice Deposit up to (amount0Max, amount1Max), pro-rata to the strategy's current holdings.
    /// The caller must have approved this contract for both tokens.
    function deposit(uint256 id, uint256 amount0Max, uint256 amount1Max, uint256 minShares)
        external
        nonReentrant
        exists(id)
        returns (uint256 shares, uint256 amount0, uint256 amount1)
    {
        (shares, amount0, amount1) = abi.decode(
            _unlock(Op.Deposit, abi.encode(id, msg.sender, amount0Max, amount1Max)), (uint256, uint256, uint256)
        );
        if (shares < minShares) revert Slippage();
        emit Deposit(id, msg.sender, shares, amount0, amount1);
    }

    /// @notice Burn `shares` for a pro-rata slice of the strategy's liquidity and idle balances. Never blocked.
    function withdraw(uint256 id, uint256 shares, uint256 amount0Min, uint256 amount1Min, address to)
        external
        nonReentrant
        exists(id)
        returns (uint256 amount0, uint256 amount1)
    {
        (amount0, amount1) =
            abi.decode(_unlock(Op.Withdraw, abi.encode(id, msg.sender, shares, to)), (uint256, uint256));
        if (amount0 < amount0Min || amount1 < amount1Min) revert Slippage();
        emit Withdraw(id, msg.sender, shares, amount0, amount1);
    }

    /// @notice Move `shares` of `fromId` into `toId` in one transaction. No tokens leave the PoolManager.
    function migrate(uint256 fromId, uint256 toId, uint256 shares, uint256 minSharesOut)
        external
        nonReentrant
        returns (uint256 sharesOut)
    {
        sharesOut = _migrate(msg.sender, fromId, toId, shares, minSharesOut);
    }

    /// @notice Auto-follow: the autopilot moves a user who opted in there. Guard and pricing rules still apply.
    function migrateFor(address user, uint256 fromId, uint256 toId, uint256 shares, uint256 minSharesOut)
        external
        nonReentrant
        onlyAutopilot
        returns (uint256 sharesOut)
    {
        sharesOut = _migrate(user, fromId, toId, shares, minSharesOut);
    }

    // ================================================================ rebalancing

    /// @notice Re-centre a strategy on its policy's range. Anyone may call it once the TWAP has left the range
    /// (a single manipulated block cannot trigger it); the curator may also call it while in range.
    function rebalance(uint256 id) external nonReentrant exists(id) {
        Strategy storage s = _strategies[id];
        if (msg.sender != s.curator) {
            int24 twap = _market(s.key.toId(), false).twap;
            if (twap >= s.tickLower && twap < s.tickUpper) revert InRange();
        }
        _unlock(Op.Rebalance, abi.encode(id, int24(0), int24(0), false));
    }

    /// @notice Apply a range signed by the strategy's manager (verified by the autopilot). The vault checks the
    /// range itself: aligned, within usable ticks, at most MAX_RANGE_WIDTH wide, and holding the TWAP at least
    /// `guard.maxDeviation` and a quarter of the range's width away from either edge.
    function rebalanceTo(uint256 id, int24 tickLower, int24 tickUpper) external nonReentrant onlyAutopilot exists(id) {
        _unlock(Op.Rebalance, abi.encode(id, tickLower, tickUpper, true));
    }

    /// @notice Swap a strategy's policy. Only reachable through the autopilot's timelocked upgrade flow.
    function setPolicy(uint256 id, IRangePolicy policy, bytes calldata params) external onlyAutopilot exists(id) {
        Strategy storage s = _strategies[id];
        s.policy = policy;
        s.params = params;
        emit PolicySet(id, address(policy), params);
    }

    /// @notice Collect accrued fees into the strategy's idle balance. Permissionless.
    function poke(uint256 id) external nonReentrant exists(id) {
        _unlock(Op.Poke, abi.encode(id));
    }

    /// @notice Run any operation for real, then roll it back and report the result in `Simulated`. Always
    /// reverts, so it can never change state; OmegaLens uses it to quote deposits, withdrawals, migrations and
    /// rebalances with the vault's own code, which is why its quotes match execution exactly.
    /// Deposits are simulated without pulling tokens, so no approval is needed to get a quote.
    function simulate(Op op, bytes calldata args) external nonReentrant {
        poolManager.unlock(abi.encode(op, args, true));
    }

    // ================================================================ unlock callback

    function _unlock(Op op, bytes memory args) internal returns (bytes memory) {
        return poolManager.unlock(abi.encode(op, args, false));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory r) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (Op op, bytes memory args, bool sim) = abi.decode(data, (Op, bytes, bool));
        if (op == Op.Deposit) {
            (uint256 id, address user, uint256 a0, uint256 a1) = abi.decode(args, (uint256, address, uint256, uint256));
            _exists(id);
            (uint256 shares, uint256 pay0, uint256 pay1) = _deposit(id, user, a0, a1);
            r = abi.encode(shares, pay0, pay1);
            if (!sim) {
                PoolKey storage key = _strategies[id].key;
                key.currency0.settle(poolManager, user, pay0, false);
                key.currency1.settle(poolManager, user, pay1, false);
            }
        } else if (op == Op.Withdraw) {
            (uint256 id, address user, uint256 shares, address to) =
                abi.decode(args, (uint256, address, uint256, address));
            _exists(id);
            r = _withdraw(id, user, shares, to);
        } else if (op == Op.Migrate) {
            (uint256 fromId, uint256 toId, address user, uint256 shares) =
                abi.decode(args, (uint256, uint256, address, uint256));
            r = abi.encode(_migrateLocked(fromId, toId, user, shares));
        } else if (op == Op.Rebalance) {
            (uint256 id, int24 lower, int24 upper, bool signal) = abi.decode(args, (uint256, int24, int24, bool));
            _exists(id);
            _rebalanceLocked(id, lower, upper, signal);
        } else {
            uint256 id = abi.decode(args, (uint256));
            _exists(id);
            _poke(id);
        }
        if (sim) revert Simulated(r);
    }

    function _deposit(uint256 id, address user, uint256 amount0Max, uint256 amount1Max)
        internal
        returns (uint256 shares, uint256 pay0, uint256 pay1)
    {
        Strategy storage s = _strategies[id];
        _poke(id);
        uint256 supply = totalSupply(id);
        // A deposit matches the strategy's token mix at the current price, so a pushed price would have the
        // depositor pay in a distorted mix. Refuse while spot is away from the TWAP. (In a pool with no liquidity
        // at the current price there is nothing to compare with; `minShares` is the depositor's protection there,
        // as it is against anything that happens between their quote and their transaction.)
        PoolId poolId = s.key.toId();
        (uint160 sqrtP, int24 tick) = (0, 0);
        {
            Market memory m = _market(poolId, poolManager.getLiquidity(poolId) > 0);
            (sqrtP, tick) = (m.sqrtP, m.tick);
        }

        uint128 dL;
        uint256 idlePart0;
        uint256 idlePart1;
        if (supply == 0) {
            // The first deposit sets the token mix everyone after it has to match, at whatever the pool price is,
            // and an empty pool's price can be set by anyone for free. So a strategy is seeded by its curator (or
            // the owner), who answers for that price; nobody else can be the first one in.
            if (user != s.curator && user != owner()) revert NotSeeded();
            dL = LiquidityAmounts.getLiquidityForAmounts(
                sqrtP,
                TickMath.getSqrtPriceAtTick(s.tickLower),
                TickMath.getSqrtPriceAtTick(s.tickUpper),
                _sub1(amount0Max),
                _sub1(amount1Max)
            );
            if (dL <= MIN_SHARES) revert ZeroShares();
            shares = dL - MIN_SHARES;
            _mint(DEAD, id, MIN_SHARES);
        } else {
            (uint256 t0, uint256 t1) = _totals(s, sqrtP, tick, true);
            shares = type(uint256).max;
            // 1 ppm haircut on the budget absorbs liquidity rounding, so the cost never exceeds amountMax
            if (t0 > 0) shares = FullMath.mulDiv(amount0Max, supply * 999_999, t0 * 1_000_000);
            if (t1 > 0) shares = _min(shares, FullMath.mulDiv(amount1Max, supply * 999_999, t1 * 1_000_000));
            if (shares == 0 || shares == type(uint256).max) revert ZeroShares();
            // round everything the depositor pays up, in favour of existing holders
            dL = _u128(FullMath.mulDivRoundingUp(s.liquidity, shares, supply));
            idlePart0 = FullMath.mulDivRoundingUp(s.idle0, shares, supply);
            idlePart1 = FullMath.mulDivRoundingUp(s.idle1, shares, supply);
        }

        if (dL > 0) {
            BalanceDelta d = _modify(id, s, int256(uint256(dL)));
            pay0 = uint128(-d.amount0());
            pay1 = uint128(-d.amount1());
            s.liquidity += dL;
        }
        pay0 += idlePart0;
        pay1 += idlePart1;
        if (pay0 > amount0Max || pay1 > amount1Max) revert Slippage();

        // idle slice: mint claims to the vault, paid for by the depositor
        if (idlePart0 > 0) {
            poolManager.mint(address(this), s.key.currency0.toId(), idlePart0);
            s.idle0 += _u128(idlePart0);
        }
        if (idlePart1 > 0) {
            poolManager.mint(address(this), s.key.currency1.toId(), idlePart1);
            s.idle1 += _u128(idlePart1);
        }
        _mint(user, id, shares);
    }

    function _withdraw(uint256 id, address user, uint256 shares, address to) internal returns (bytes memory) {
        if (shares == 0) revert ZeroShares();
        Strategy storage s = _strategies[id];
        _poke(id);
        uint256 supply = totalSupply(id);
        uint128 dL = _u128(FullMath.mulDiv(s.liquidity, shares, supply));
        uint256 part0 = FullMath.mulDiv(s.idle0, shares, supply);
        uint256 part1 = FullMath.mulDiv(s.idle1, shares, supply);
        _burn(user, id, shares);

        uint256 out0 = part0;
        uint256 out1 = part1;
        if (dL > 0) {
            BalanceDelta d = _modify(id, s, -int256(uint256(dL)));
            s.liquidity -= dL;
            out0 += uint128(d.amount0());
            out1 += uint128(d.amount1());
        }
        if (part0 > 0) {
            s.idle0 -= _u128(part0);
            poolManager.burn(address(this), s.key.currency0.toId(), part0);
        }
        if (part1 > 0) {
            s.idle1 -= _u128(part1);
            poolManager.burn(address(this), s.key.currency1.toId(), part1);
        }
        s.key.currency0.take(poolManager, to, out0, false);
        s.key.currency1.take(poolManager, to, out1, false);
        return abi.encode(out0, out1);
    }

    function _migrate(address user, uint256 fromId, uint256 toId, uint256 shares, uint256 minSharesOut)
        internal
        returns (uint256 sharesOut)
    {
        sharesOut = abi.decode(_unlock(Op.Migrate, abi.encode(fromId, toId, user, shares)), (uint256));
        if (sharesOut < minSharesOut) revert Slippage();
        emit Migrate(user, fromId, toId, shares, sharesOut);
    }

    function _migrateLocked(uint256 fromId, uint256 toId, address user, uint256 shares)
        internal
        returns (uint256 sharesOut)
    {
        _exists(fromId);
        _exists(toId);
        if (fromId == toId) revert PairMismatch();
        if (shares == 0) revert ZeroShares();
        Strategy storage a = _strategies[fromId];
        Strategy storage b = _strategies[toId];
        if (
            Currency.unwrap(a.key.currency0) != Currency.unwrap(b.key.currency0)
                || Currency.unwrap(a.key.currency1) != Currency.unwrap(b.key.currency1)
        ) revert PairMismatch();
        uint256 supplyB = totalSupply(toId);
        if (supplyB == 0) revert NotSeeded(); // the first money into a strategy comes from its curator's deposit
        _market(a.key.toId(), true);
        Market memory m = _market(b.key.toId(), true);
        _poke(fromId);
        _poke(toId);

        // 1. pull a pro-rata slice out of `from` (liquidity + idle); nothing is taken from the PoolManager
        uint256 bundle0;
        uint256 bundle1;
        int256 net0;
        int256 net1;
        {
            uint256 supplyA = totalSupply(fromId);
            uint128 dL = _u128(FullMath.mulDiv(a.liquidity, shares, supplyA));
            uint256 part0 = FullMath.mulDiv(a.idle0, shares, supplyA);
            uint256 part1 = FullMath.mulDiv(a.idle1, shares, supplyA);
            _burn(user, fromId, shares);
            a.idle0 -= _u128(part0);
            a.idle1 -= _u128(part1);
            if (dL > 0) {
                BalanceDelta d = _modify(fromId, a, -int256(uint256(dL)));
                a.liquidity -= dL;
                net0 = d.amount0();
                net1 = d.amount1();
            }
            bundle0 = uint256(net0) + part0;
            bundle1 = uint256(net1) + part1;
        }

        // 2. price the bundle against `to` (before it changes). A bundle in `to`'s own token mix is priced the
        // same at any price; only the mismatched part is price-sensitive, so it is valued at the worse of spot
        // and TWAP and charged the pool fee. Neither a pushed spot nor a stale TWAP can favour the newcomer.
        {
            (uint256 t0, uint256 t1) = _totals(b, m.sqrtP, m.tick, true);
            sharesOut = _min(
                _sharesFor(bundle0, bundle1, t0, t1, supplyB, m.fee, m.sqrtP),
                _sharesFor(bundle0, bundle1, t0, t1, supplyB, m.fee, TickMath.getSqrtPriceAtTick(m.twap))
            );
        }

        // 3. add as much liquidity as the bundle allows; the rest becomes `to`'s idle balance
        uint128 addL = LiquidityAmounts.getLiquidityForAmounts(
            m.sqrtP,
            TickMath.getSqrtPriceAtTick(b.tickLower),
            TickMath.getSqrtPriceAtTick(b.tickUpper),
            _sub1(bundle0),
            _sub1(bundle1)
        );
        uint256 cost0;
        uint256 cost1;
        if (addL > 0) {
            BalanceDelta d = _modify(toId, b, int256(uint256(addL)));
            b.liquidity += addL;
            cost0 = uint128(-d.amount0());
            cost1 = uint128(-d.amount1());
        }
        // cost <= bundle thanks to the _sub1 margin, so this never underflows
        b.idle0 += _u128(bundle0 - cost0);
        b.idle1 += _u128(bundle1 - cost1);
        // net = removed - added; idle moved between strategies is pure bookkeeping on the same claims
        _settleClaims(b.key.currency0, net0 - int256(cost0));
        _settleClaims(b.key.currency1, net1 - int256(cost1));

        if (sharesOut == 0) revert ZeroShares();
        _mint(user, toId, sharesOut);
    }

    /// @dev Shares of a strategy holding (t0, t1) that a bundle (b0, b1) buys at price `sqrtX`, after the pool fee
    /// on the part of the bundle that does not match the strategy's own token mix.
    function _sharesFor(uint256 b0, uint256 b1, uint256 t0, uint256 t1, uint256 supply, uint24 fee, uint160 sqrtX)
        internal
        pure
        returns (uint256)
    {
        uint256 vIn = _value1(b0, b1, sqrtX);
        uint256 vB = _value1(t0, t1, sqrtX);
        if (vB == 0) return 0;
        uint256 in0 = vIn - b1; // token0 side of the bundle, in token1
        uint256 like0 = FullMath.mulDiv(vIn, vB - t1, vB); // what a like-for-like bundle would hold in token0
        uint256 mismatch = in0 > like0 ? in0 - like0 : like0 - in0;
        return FullMath.mulDiv(vIn - FullMath.mulDivRoundingUp(mismatch, fee, 1_000_000), supply, vB);
    }

    function _rebalanceLocked(uint256 id, int24 lower, int24 upper, bool signal) internal {
        Strategy storage s = _strategies[id];
        PoolId poolId = s.key.toId();
        Market memory m = _market(poolId, true);
        Guard memory g = guard;

        // a strategy that is earning may be moved once per cooldown; one that is not, sooner
        bool earning = m.twap >= s.tickLower && m.twap < s.tickUpper;
        if (s.lastRebalance != 0 && block.timestamp < s.lastRebalance + (earning ? g.cooldown : OUT_OF_RANGE_COOLDOWN))
        {
            revert RebalanceCooldown();
        }

        if (!signal) (lower, upper) = _policyRange(s, m);
        int24 spacing = s.key.tickSpacing;
        if (
            lower >= upper || lower % spacing != 0 || upper % spacing != 0 || lower < TickMath.minUsableTick(spacing)
                || upper > TickMath.maxUsableTick(spacing)
        ) revert BadRange();
        // A manager-signed range must also be bounded and hold the TWAP well inside it: at least `maxDeviation`
        // and at least a quarter of the range's width from either edge. So it cannot be placed where the next
        // ordinary price move knocks it out of range, and a signer cannot flip a strategy between two lopsided
        // ranges to push its whole balance through the pool: the token mix can only move so far per rebalance.
        if (signal) {
            int24 margin = (upper - lower) / 4;
            if (margin < g.maxDeviation) margin = g.maxDeviation;
            if (upper - lower > MAX_RANGE_WIDTH || m.twap - lower < margin || upper - m.twap <= margin) {
                revert BadRange();
            }
        }

        _poke(id);
        int256 net0;
        int256 net1;
        if (s.liquidity > 0) {
            BalanceDelta d = _modify(id, s, -int256(uint256(s.liquidity)));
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
                (uint256 r0, uint256 r1) = _amountsFor(lower, upper, 1e18, sqrtP, tick, false);
                uint256 value = _value1(total0, total1, sqrtP);
                uint256 unit = _value1(r0, r1, sqrtP);
                uint256 want0 = FullMath.mulDiv(value, r0, unit);
                bool zeroForOne = total0 > want0;
                uint256 amountIn =
                    zeroForOne ? total0 - want0 : total1 - _min(total1, FullMath.mulDiv(value, r1, unit));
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
            m.sqrtP, TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), _sub1(total0), _sub1(total1)
        );
        uint256 cost0;
        uint256 cost1;
        if (newL > 0) {
            BalanceDelta d = _modify(id, s, int256(uint256(newL)));
            s.liquidity = newL;
            cost0 = uint128(-d.amount0());
            cost1 = uint128(-d.amount1());
        }
        // what the range could not use (swap fee, price impact, rounding) stays idle
        s.idle0 = _u128(total0 - cost0);
        s.idle1 = _u128(total1 - cost1);
        _settleClaims(s.key.currency0, net0 - int256(cost0));
        _settleClaims(s.key.currency1, net1 - int256(cost1));

        hook.track(id, poolId, lower, upper);
        emit Rebalance(id, lower, upper, newL, signal);
    }

    // ================================================================ internals

    /// @dev Every strategy owns one position in its pool, keyed by salt = strategy id.
    function _modify(uint256 id, Strategy storage s, int256 liquidityDelta) internal returns (BalanceDelta delta) {
        (delta,) = poolManager.modifyLiquidity(
            s.key,
            ModifyLiquidityParams({
                tickLower: s.tickLower, tickUpper: s.tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(id)
            }),
            ""
        );
    }

    /// @dev Collect accrued fees into idle claims and credit them to every share.
    function _poke(uint256 id) internal {
        Strategy storage s = _strategies[id];
        if (s.liquidity == 0) return;
        BalanceDelta fees = _modify(id, s, 0);
        uint256 f0 = uint128(fees.amount0());
        uint256 f1 = uint128(fees.amount1());
        uint256 supply = totalSupply(id);
        if (f0 > 0) {
            poolManager.mint(address(this), s.key.currency0.toId(), f0);
            s.idle0 += _u128(f0);
            s.acc0 += FullMath.mulDiv(f0, 1e18, supply);
        }
        if (f1 > 0) {
            poolManager.mint(address(this), s.key.currency1.toId(), f1);
            s.idle1 += _u128(f1);
            s.acc1 += FullMath.mulDiv(f1, 1e18, supply);
        }
    }

    /// @dev Turn a leftover net delta into vault-held claims (positive) or pay a shortfall from claims (negative).
    function _settleClaims(Currency c, int256 net) internal {
        if (net > 0) poolManager.mint(address(this), c.toId(), uint256(net));
        else if (net < 0) poolManager.burn(address(this), c.toId(), uint256(-net));
    }

    /// @dev Spot, TWAP, volatility and fee of a pool. With `enforce`, reverts unless the pool has liquidity at
    /// the current price and spot is within `guard.maxDeviation` ticks of the TWAP.
    function _market(PoolId poolId, bool enforce) internal view returns (Market memory m) {
        (m.sqrtP, m.tick,, m.fee) = poolManager.getSlot0(poolId);
        (, m.vol, m.twap) = hook.observe(poolId, guard.twapWindow);
        if (enforce) {
            // with no liquidity at the current price, spot and TWAP can both be moved for free: there is no price
            if (poolManager.getLiquidity(poolId) == 0) revert PriceUnanchored();
            int24 diff = m.tick > m.twap ? m.tick - m.twap : m.twap - m.tick;
            if (diff > guard.maxDeviation) revert PriceGuard(m.tick, m.twap);
        }
    }

    function _policyRange(Strategy storage s, Market memory m) internal view returns (int24, int24) {
        return s.policy.computeRange(
            RangeContext({twapTick: m.twap, spotTick: m.tick, volTicks: m.vol, tickSpacing: s.key.tickSpacing}),
            s.params
        );
    }

    function _totals(Strategy storage s, uint160 sqrtP, int24 tick, bool roundUp)
        internal
        view
        returns (uint256 t0, uint256 t1)
    {
        (t0, t1) = _amountsFor(s.tickLower, s.tickUpper, s.liquidity, sqrtP, tick, roundUp);
        t0 += s.idle0;
        t1 += s.idle1;
    }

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

    /// @dev Value of (a0, a1) in token1 at sqrtP.
    function _value1(uint256 a0, uint256 a1, uint160 sqrtP) internal pure returns (uint256) {
        return FullMath.mulDiv(a0, FullMath.mulDiv(sqrtP, sqrtP, 1 << 64), 1 << 128) + a1;
    }

    function _exists(uint256 id) internal view {
        if (id == 0 || id > strategyCount) revert UnknownStrategy();
    }

    /// @dev Checked narrowing. A silent wrap here would let a caller mint shares without paying for them.
    function _u128(uint256 x) internal pure returns (uint128) {
        if (x > type(uint128).max) revert Overflow();
        return uint128(x);
    }

    function _sub1(uint256 x) internal pure returns (uint256) {
        return x > 0 ? x - 1 : 0;
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    // ================================================================ views

    /// @dev Reverts for unknown ids, so callers inherit the check.
    function getStrategy(uint256 id) external view exists(id) returns (Strategy memory) {
        return _strategies[id];
    }

    function allStrategies() external view returns (uint256[] memory) {
        return _allIds;
    }
}
