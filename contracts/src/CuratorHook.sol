// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/src/base/BaseHook.sol";
import {CurrencySettler} from "@openzeppelin/uniswap-hooks/src/utils/CurrencySettler.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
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

import {IRangePolicy, RangeContext} from "./interfaces/IRangePolicy.sol";
import {TickOracle} from "./libraries/TickOracle.sol";

/// @title CuratorHook
/// @notice A self-curating Uniswap v4 hook. Each pool that uses it is a marketplace of liquidity strategies.
///  - Measure:   every swap updates each strategy's scorecard (fees earned per share, time in range).
///  - Execute:   `migrate()` moves a position between strategies in one transaction with zero ERC-20 transfers
///               (flash accounting: liquidity removed from one range settles liquidity added to another).
///  - Rebalance: anyone may re-centre an out-of-range strategy; every price-sensitive action sits behind a
///               TWAP guard enforced here, whoever calls it.
/// Suggestion and automation (scorecards, recommend, auto-follow, AI range signals, upgrade timelock) live in
/// CuratorAutopilot, which drives this contract only through the `onlyAutopilot` entry points below.
/// Shares are ERC-6909 tokens on this contract, id = strategy id.
contract CuratorHook is BaseHook, IUnlockCallback, ERC6909TokenSupply, ReentrancyGuardTransient, Ownable {
    using StateLibrary for IPoolManager;
    using TickOracle for TickOracle.State;
    using CurrencySettler for Currency;

    // ---------------------------------------------------------------- constants

    uint256 public constant MIN_SHARES = 1000; // burned to a dead address on first deposit (inflation guard)
    address internal constant DEAD = address(0xdEaD);
    uint256 public constant MAX_STRATEGIES_PER_POOL = 4; // bounds the afterSwap loop
    uint256 public constant MAX_STRATEGIES = 16; // bounds the autopilot's recommend() loop
    uint32 public constant ORACLE_MIN_INTERVAL = 60;
    int24 public constant MAX_RANGE_WIDTH = 40_000; // cap on externally proposed ranges
    // setGuard() bounds: the owner can tighten the guard or return to these defaults, never switch it off
    uint32 internal constant MIN_TWAP_WINDOW = 5 minutes;
    int24 internal constant MAX_DEVIATION = 500;

    // ---------------------------------------------------------------- types

    struct Strategy {
        PoolKey key;
        IRangePolicy policy;
        address curator;
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint128 idle0; // held as PoolManager ERC-6909 claims by this hook
        uint128 idle1;
        // live scorecard
        uint32 inRangeSecs;
        uint32 trackedSecs;
        uint32 lastTrackTs;
        uint256 acc0; // realized fees per share, 1e18-scaled, token0
        uint256 acc1;
        bytes params;
    }

    struct Guard {
        uint32 twapWindow;
        int24 maxDeviation; // max |spot - twap| in ticks for price-sensitive actions
    }

    enum Op {
        Deposit,
        Withdraw,
        Migrate,
        Rebalance,
        Poke
    }

    // ---------------------------------------------------------------- storage

    uint256 public strategyCount;
    uint256[] internal _allIds;
    mapping(uint256 id => Strategy) internal _strategies;
    mapping(PoolId => uint256[]) internal _poolStrategies;
    mapping(PoolId => TickOracle.State) internal _oracles;

    Guard public guard;
    /// @notice CuratorAutopilot: may migrate opted-in users, apply validated ranges and swap policies after a timelock.
    address public autopilot;

    // ---------------------------------------------------------------- events & errors

    event StrategyCreated(uint256 indexed id, PoolId indexed poolId, address policy, address curator, bytes params);
    event Deposit(uint256 indexed id, address indexed user, uint256 shares, uint256 amount0, uint256 amount1);
    event Withdraw(uint256 indexed id, address indexed user, uint256 shares, uint256 amount0, uint256 amount1);
    event Migrate(
        address indexed user, uint256 indexed fromId, uint256 indexed toId, uint256 sharesIn, uint256 sharesOut
    );
    event Rebalance(uint256 indexed id, int24 tickLower, int24 tickUpper, uint128 liquidity, bool signal);
    event OutOfRange(uint256 indexed id, int24 tick);
    event PolicySet(uint256 indexed id, address policy, bytes params);
    event AutopilotSet(address autopilot);

    error OnlyHookLiquidity();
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
    error NotAutopilot();
    error AutopilotAlreadySet();
    error DeadPool();
    error BadGuard();

    modifier exists(uint256 id) {
        _exists(id);
        _;
    }

    modifier onlyAutopilot() {
        if (msg.sender != autopilot) revert NotAutopilot();
        _;
    }

    constructor(IPoolManager _manager, address _owner) BaseHook(_manager) Ownable(_owner) {
        guard = Guard({twapWindow: 30 minutes, maxDeviation: MAX_DEVIATION});
    }

    // ================================================================ hook permissions & callbacks

    function getHookPermissions() public pure override returns (Hooks.Permissions memory p) {
        p.afterInitialize = true;
        p.beforeAddLiquidity = true; // liquidity in these pools is managed only through strategies
        p.afterSwap = true; // oracle + scorecards
    }

    function _afterInitialize(address, PoolKey calldata key, uint160, int24 tick) internal override returns (bytes4) {
        _oracles[key.toId()].initialize(tick);
        return this.afterInitialize.selector;
    }

    /// @dev The hook's own modifyLiquidity calls skip this (v4 does not call a hook for its own actions),
    /// so this only ever fires for outsiders.
    function _beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        internal
        pure
        override
        returns (bytes4)
    {
        revert OnlyHookLiquidity();
    }

    function _afterSwap(address, PoolKey calldata key, SwapParams calldata, BalanceDelta, bytes calldata)
        internal
        override
        returns (bytes4, int128)
    {
        _onSwap(key.toId());
        return (this.afterSwap.selector, 0);
    }

    /// @dev Measure: credit time-in-range to every strategy for the period that just ended, then feed the oracle.
    /// Runs after every swap, including the hook's own rebalance swaps (which v4 does not route through the hook).
    function _onSwap(PoolId poolId) internal {
        TickOracle.State storage o = _oracles[poolId];
        int24 prevTick = o.lastTick;
        (, int24 tick,,) = poolManager.getSlot0(poolId);

        uint256[] storage ids = _poolStrategies[poolId];
        for (uint256 i; i < ids.length; ++i) {
            Strategy storage s = _strategies[ids[i]];
            _track(s, prevTick);
            bool wasIn = prevTick >= s.tickLower && prevTick < s.tickUpper;
            if (wasIn && (tick < s.tickLower || tick >= s.tickUpper) && s.liquidity > 0) emit OutOfRange(ids[i], tick);
        }
        o.update(tick, ORACLE_MIN_INTERVAL);
    }

    // ================================================================ curation (owner / curator)

    /// @notice List a strategy on a pool. The pool must already be initialized with this hook.
    function createStrategy(PoolKey calldata key, IRangePolicy policy, bytes calldata params, address curator)
        external
        onlyOwner
        returns (uint256 id)
    {
        if (address(key.hooks) != address(this)) revert WrongHook();
        if (key.currency0.isAddressZero()) revert NativeNotSupported();
        PoolId poolId = key.toId();
        if (_poolStrategies[poolId].length >= MAX_STRATEGIES_PER_POOL || _allIds.length >= MAX_STRATEGIES) {
            revert TooManyStrategies();
        }

        id = ++strategyCount;
        Strategy storage s = _strategies[id];
        s.key = key;
        s.policy = policy;
        s.params = params;
        s.curator = curator;
        (s.tickLower, s.tickUpper) = _policyRange(s);
        s.lastTrackTs = uint32(block.timestamp);
        _poolStrategies[poolId].push(id);
        _allIds.push(id);

        emit StrategyCreated(id, poolId, address(policy), curator, params);
    }

    /// @notice Tune the guard, within bounds: at least a 5 minute TWAP and at most 500 ticks of deviation.
    function setGuard(uint32 twapWindow, int24 maxDeviation) external onlyOwner {
        if (twapWindow < MIN_TWAP_WINDOW || maxDeviation <= 0 || maxDeviation > MAX_DEVIATION) revert BadGuard();
        guard = Guard(twapWindow, maxDeviation);
    }

    /// @notice One-time wiring of the autopilot (it is deployed after the hook, since it needs the hook's address).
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
            poolManager.unlock(abi.encode(Op.Deposit, abi.encode(id, msg.sender, amount0Max, amount1Max))),
            (uint256, uint256, uint256)
        );
        if (shares < minShares) revert Slippage();
        emit Deposit(id, msg.sender, shares, amount0, amount1);
    }

    /// @notice Burn `shares` for a pro-rata slice of the strategy's liquidity and idle balances.
    function withdraw(uint256 id, uint256 shares, uint256 amount0Min, uint256 amount1Min, address to)
        external
        nonReentrant
        exists(id)
        returns (uint256 amount0, uint256 amount1)
    {
        if (shares == 0) revert ZeroShares();
        (amount0, amount1) = abi.decode(
            poolManager.unlock(abi.encode(Op.Withdraw, abi.encode(id, msg.sender, shares, to))), (uint256, uint256)
        );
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

    /// @notice Auto-follow: the autopilot moves a user who opted in there. The TWAP guard still applies.
    function migrateFor(address user, uint256 fromId, uint256 toId, uint256 shares, uint256 minSharesOut)
        external
        nonReentrant
        onlyAutopilot
        returns (uint256 sharesOut)
    {
        sharesOut = _migrate(user, fromId, toId, shares, minSharesOut);
    }

    // ================================================================ rebalancing

    /// @notice Re-centre an out-of-range strategy on its policy's range. Permissionless, TWAP-guarded.
    /// The curator may also call it while in range (e.g. after an upgrade).
    function rebalance(uint256 id) external nonReentrant exists(id) {
        Strategy storage s = _strategies[id];
        if (msg.sender != s.curator) {
            (, int24 tick,,) = poolManager.getSlot0(s.key.toId());
            if (tick >= s.tickLower && tick < s.tickUpper) revert InRange();
        }
        (int24 lower, int24 upper) = _policyRange(s);
        _rebalance(id, lower, upper, false);
    }

    /// @notice Apply a range proposed off-chain (an AI signal verified by the autopilot). The hook itself checks
    /// it: aligned, within usable ticks, at most MAX_RANGE_WIDTH wide, containing the TWAP, and the TWAP guard passes.
    function rebalanceTo(uint256 id, int24 tickLower, int24 tickUpper) external nonReentrant onlyAutopilot exists(id) {
        int24 spacing = _strategies[id].key.tickSpacing;
        if (
            tickLower % spacing != 0 || tickUpper % spacing != 0 || tickLower < TickMath.minUsableTick(spacing)
                || tickUpper > TickMath.maxUsableTick(spacing) || tickUpper - tickLower > MAX_RANGE_WIDTH
        ) revert BadRange();
        _rebalance(id, tickLower, tickUpper, true);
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
        poolManager.unlock(abi.encode(Op.Poke, abi.encode(id)));
    }

    // ================================================================ unlock callback

    function unlockCallback(bytes calldata data) external onlyPoolManager returns (bytes memory) {
        (Op op, bytes memory args) = abi.decode(data, (Op, bytes));
        if (op == Op.Deposit) {
            (uint256 id, address user, uint256 a0, uint256 a1) = abi.decode(args, (uint256, address, uint256, uint256));
            return _deposit(id, user, a0, a1);
        }
        if (op == Op.Withdraw) {
            (uint256 id, address user, uint256 shares, address to) =
                abi.decode(args, (uint256, address, uint256, address));
            return _withdraw(id, user, shares, to);
        }
        if (op == Op.Migrate) {
            (uint256 fromId, uint256 toId, address user, uint256 shares) =
                abi.decode(args, (uint256, uint256, address, uint256));
            return abi.encode(_migrateLocked(fromId, toId, user, shares));
        }
        if (op == Op.Rebalance) {
            (uint256 id, int24 lower, int24 upper, int24 twap) = abi.decode(args, (uint256, int24, int24, int24));
            _rebalanceLocked(id, lower, upper, twap);
            return "";
        }
        _poke(abi.decode(args, (uint256)));
        return "";
    }

    function _deposit(uint256 id, address user, uint256 amount0Max, uint256 amount1Max)
        internal
        returns (bytes memory)
    {
        Strategy storage s = _strategies[id];
        _poke(id);
        uint256 supply = totalSupply(id);
        (uint160 sqrtP, int24 tick,,) = poolManager.getSlot0(s.key.toId());

        uint256 shares;
        uint128 dL;
        uint256 idlePart0;
        uint256 idlePart1;
        if (supply == 0) {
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
            dL = uint128(FullMath.mulDivRoundingUp(s.liquidity, shares, supply));
            idlePart0 = FullMath.mulDivRoundingUp(s.idle0, shares, supply);
            idlePart1 = FullMath.mulDivRoundingUp(s.idle1, shares, supply);
        }

        int256 owe0;
        int256 owe1;
        if (dL > 0) {
            BalanceDelta d = _modify(id, s, int256(uint256(dL)));
            owe0 = -int256(d.amount0());
            owe1 = -int256(d.amount1());
            s.liquidity += dL;
        }
        uint256 pay0 = uint256(owe0) + idlePart0;
        uint256 pay1 = uint256(owe1) + idlePart1;
        if (pay0 > amount0Max || pay1 > amount1Max) revert Slippage();

        // idle slice: mint claims to the hook, paid for by the depositor
        if (idlePart0 > 0) {
            poolManager.mint(address(this), s.key.currency0.toId(), idlePart0);
            s.idle0 += uint128(idlePart0);
        }
        if (idlePart1 > 0) {
            poolManager.mint(address(this), s.key.currency1.toId(), idlePart1);
            s.idle1 += uint128(idlePart1);
        }
        _mint(user, id, shares);
        s.key.currency0.settle(poolManager, user, pay0, false);
        s.key.currency1.settle(poolManager, user, pay1, false);
        return abi.encode(shares, pay0, pay1);
    }

    function _withdraw(uint256 id, address user, uint256 shares, address to) internal returns (bytes memory) {
        Strategy storage s = _strategies[id];
        _poke(id);
        uint256 supply = totalSupply(id);
        uint128 dL = uint128(FullMath.mulDiv(s.liquidity, shares, supply));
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
            s.idle0 -= uint128(part0);
            poolManager.burn(address(this), s.key.currency0.toId(), part0);
        }
        if (part1 > 0) {
            s.idle1 -= uint128(part1);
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
        _exists(fromId);
        _exists(toId);
        if (fromId == toId) revert PairMismatch();
        if (shares == 0) revert ZeroShares();
        sharesOut =
            abi.decode(poolManager.unlock(abi.encode(Op.Migrate, abi.encode(fromId, toId, user, shares))), (uint256));
        if (sharesOut < minSharesOut) revert Slippage();
        emit Migrate(user, fromId, toId, shares, sharesOut);
    }

    function _migrateLocked(uint256 fromId, uint256 toId, address user, uint256 shares)
        internal
        returns (uint256 sharesOut)
    {
        Strategy storage a = _strategies[fromId];
        Strategy storage b = _strategies[toId];
        if (
            Currency.unwrap(a.key.currency0) != Currency.unwrap(b.key.currency0)
                || Currency.unwrap(a.key.currency1) != Currency.unwrap(b.key.currency1)
        ) revert PairMismatch();
        _checkGuard(a.key.toId());
        (uint160 sqrtP, int24 tick, int24 twap) = _checkGuard(b.key.toId());
        _poke(fromId);
        _poke(toId);

        // 1. pull a pro-rata slice out of `from` (liquidity + idle); nothing is taken from the PoolManager
        uint256 bundle0;
        uint256 bundle1;
        int256 net0;
        int256 net1;
        {
            uint256 supplyA = totalSupply(fromId);
            uint128 dL = uint128(FullMath.mulDiv(a.liquidity, shares, supplyA));
            uint256 part0 = FullMath.mulDiv(a.idle0, shares, supplyA);
            uint256 part1 = FullMath.mulDiv(a.idle1, shares, supplyA);
            _burn(user, fromId, shares);
            a.idle0 -= uint128(part0);
            a.idle1 -= uint128(part1);
            if (dL > 0) {
                BalanceDelta d = _modify(fromId, a, -int256(uint256(dL)));
                a.liquidity -= dL;
                net0 = d.amount0();
                net1 = d.amount1();
            }
            bundle0 = uint256(net0) + part0;
            bundle1 = uint256(net1) + part1;
        }

        // 2. price the bundle against `to` (before it changes), rounding against the newcomer. Two valuations, at
        // spot and at the TWAP, and the lower one wins: spot can be pushed for one transaction and the TWAP lags
        // real moves, so neither alone can be trusted to mint shares against existing holders.
        uint256 supplyB = totalSupply(toId);
        if (supplyB > 0) {
            if (!_live(b.key.toId())) revert DeadPool();
            (uint256 t0, uint256 t1) = _totals(b, sqrtP, tick, true);
            sharesOut = _min(
                _sharesFor(bundle0, bundle1, t0, t1, sqrtP, supplyB),
                _sharesFor(bundle0, bundle1, t0, t1, TickMath.getSqrtPriceAtTick(twap), supplyB)
            );
        }

        // 3. add as much liquidity as the bundle allows; the rest becomes `to`'s idle balance
        uint128 addL = LiquidityAmounts.getLiquidityForAmounts(
            sqrtP,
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
        b.idle0 += uint128(bundle0 - cost0);
        b.idle1 += uint128(bundle1 - cost1);
        // net = removed - added; idle moved between strategies is pure bookkeeping on the same claims
        _settleClaims(b.key.currency0, net0 - int256(cost0));
        _settleClaims(b.key.currency1, net1 - int256(cost1));

        if (supplyB == 0) {
            if (addL <= MIN_SHARES) revert ZeroShares();
            sharesOut = addL - MIN_SHARES;
            _mint(DEAD, toId, MIN_SHARES);
        }
        if (sharesOut == 0) revert ZeroShares();
        _mint(user, toId, sharesOut);
    }

    function _rebalance(uint256 id, int24 lower, int24 upper, bool signal) internal {
        Strategy storage s = _strategies[id];
        PoolId poolId = s.key.toId();
        (,, int24 twap) = _checkGuard(poolId);
        // A pool with nothing in range has no price worth trusting: its spot, and with it the TWAP, moves for free.
        if (!_live(poolId)) revert DeadPool();
        // Whoever chose the range (policy or signer), it has to be a real range around the TWAP.
        if (lower >= upper || twap < lower || twap >= upper) revert BadRange();
        poolManager.unlock(abi.encode(Op.Rebalance, abi.encode(id, lower, upper, twap)));
        emit Rebalance(id, lower, upper, s.liquidity, signal);
    }

    function _rebalanceLocked(uint256 id, int24 lower, int24 upper, int24 twap) internal {
        Strategy storage s = _strategies[id];
        _poke(id);
        _track(s, _oracles[s.key.toId()].lastTick);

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

        // swap the surplus token through the pool so the new range can use (almost) everything.
        // The price limit sits at the edge of the guard band around the TWAP (not around wherever spot is now),
        // so the swap can never trade further from the TWAP than the guard allows, however many passes run.
        (uint160 sqrtP, int24 tick,,) = poolManager.getSlot0(s.key.toId());
        // two passes: the first swap's own price impact shifts the target ratio; the second trims the overshoot
        for (uint256 pass; pass < 2; ++pass) {
            (uint256 r0, uint256 r1) = _amountsFor(lower, upper, 1e18, sqrtP, tick, false);
            uint256 want0 = FullMath.mulDiv(_value1(total0, total1, sqrtP), r0, _value1(r0, r1, sqrtP));
            bool zeroForOne = total0 > want0;
            uint256 amountIn = zeroForOne
                ? total0 - want0
                : total1 - _min(total1, FullMath.mulDiv(_value1(total0, total1, sqrtP), r1, _value1(r0, r1, sqrtP)));
            uint160 limit =
                TickMath.getSqrtPriceAtTick(zeroForOne ? twap - guard.maxDeviation : twap + guard.maxDeviation);
            // Stop when there is nothing to swap, no room left inside the band, or nobody to trade with: a swap
            // into an empty pool fills nothing and only drags the price to the limit.
            if (amountIn == 0 || (zeroForOne ? sqrtP <= limit : sqrtP >= limit) || !_live(s.key.toId())) break;
            BalanceDelta sd = poolManager.swap(
                s.key,
                SwapParams({zeroForOne: zeroForOne, amountSpecified: -int256(amountIn), sqrtPriceLimitX96: limit}),
                ""
            );
            net0 += sd.amount0();
            net1 += sd.amount1();
            total0 = uint256(int256(total0) + sd.amount0());
            total1 = uint256(int256(total1) + sd.amount1());
            _onSwap(s.key.toId());
            (sqrtP, tick,,) = poolManager.getSlot0(s.key.toId());
        }

        uint128 newL = LiquidityAmounts.getLiquidityForAmounts(
            sqrtP, TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), _sub1(total0), _sub1(total1)
        );
        uint256 cost0;
        uint256 cost1;
        if (newL > 0) {
            BalanceDelta d = _modify(id, s, int256(uint256(newL)));
            s.liquidity = newL;
            cost0 = uint128(-d.amount0());
            cost1 = uint128(-d.amount1());
        }
        // dust the range could not use (swap fee, price impact, rounding) stays idle
        s.idle0 = uint128(total0 - cost0);
        s.idle1 = uint128(total1 - cost1);
        _settleClaims(s.key.currency0, net0 - int256(cost0));
        _settleClaims(s.key.currency1, net1 - int256(cost1));
    }

    // ================================================================ internals

    /// @dev Every strategy owns one position in its pool, keyed by salt = strategy id.
    function _modify(uint256 id, Strategy storage s, int256 liquidityDelta) internal returns (BalanceDelta delta) {
        (delta,) = poolManager.modifyLiquidity(
            s.key,
            ModifyLiquidityParams({
                tickLower: s.tickLower, tickUpper: s.tickUpper, liquidityDelta: liquidityDelta, salt: _salt(id)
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
            s.idle0 += uint128(f0);
            s.acc0 += FullMath.mulDiv(f0, 1e18, supply);
        }
        if (f1 > 0) {
            poolManager.mint(address(this), s.key.currency1.toId(), f1);
            s.idle1 += uint128(f1);
            s.acc1 += FullMath.mulDiv(f1, 1e18, supply);
        }
    }

    /// @dev Turn a leftover net delta into hook-held claims (positive) or pay a shortfall from claims (negative).
    function _settleClaims(Currency c, int256 net) internal {
        if (net > 0) poolManager.mint(address(this), c.toId(), uint256(net));
        else if (net < 0) poolManager.burn(address(this), c.toId(), uint256(-net));
    }

    function _checkGuard(PoolId poolId) internal view returns (uint160 sqrtP, int24 tick, int24 twap) {
        (sqrtP, tick,,) = poolManager.getSlot0(poolId);
        twap = _oracles[poolId].twapTick(guard.twapWindow);
        int24 diff = tick > twap ? tick - twap : twap - tick;
        if (diff > guard.maxDeviation) revert PriceGuard(tick, twap);
    }

    /// @dev True while some liquidity is in range at the pool's current price.
    function _live(PoolId poolId) internal view returns (bool) {
        return poolManager.getLiquidity(poolId) > 0;
    }

    /// @dev Shares for a bundle (b0, b1) joining holdings (t0, t1) that back `supply` shares, both valued at sqrtP.
    function _sharesFor(uint256 b0, uint256 b1, uint256 t0, uint256 t1, uint160 sqrtP, uint256 supply)
        internal
        pure
        returns (uint256)
    {
        uint256 value = _value1(t0, t1, sqrtP);
        return value == 0 ? 0 : FullMath.mulDiv(_value1(b0, b1, sqrtP), supply, value);
    }

    function _policyRange(Strategy storage s) internal view returns (int24, int24) {
        TickOracle.State storage o = _oracles[s.key.toId()];
        (, int24 tick,,) = poolManager.getSlot0(s.key.toId());
        RangeContext memory ctx = RangeContext({
            twapTick: o.twapTick(guard.twapWindow),
            spotTick: tick,
            volTicks: o.volTicks(),
            tickSpacing: s.key.tickSpacing
        });
        return s.policy.computeRange(ctx, s.params);
    }

    function _track(Strategy storage s, int24 tick) internal {
        uint32 t = uint32(block.timestamp);
        uint32 dt = t - s.lastTrackTs;
        if (dt == 0) return;
        s.trackedSecs += dt;
        if (s.liquidity > 0 && tick >= s.tickLower && tick < s.tickUpper) s.inRangeSecs += dt;
        s.lastTrackTs = t;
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

    function _salt(uint256 id) internal pure returns (bytes32) {
        return bytes32(id);
    }

    function _sub1(uint256 x) internal pure returns (uint256) {
        return x > 0 ? x - 1 : 0;
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    // ================================================================ views

    /// @dev Reverts for unknown ids, so the autopilot inherits the check.
    function getStrategy(uint256 id) external view exists(id) returns (Strategy memory) {
        return _strategies[id];
    }

    /// @notice Oracle state the autopilot needs: tick prevailing since the last swap, volatility, TWAP.
    function oracle(PoolId poolId) external view returns (int24 lastTick, uint32 vol, int24 twap) {
        TickOracle.State storage o = _oracles[poolId];
        return (o.lastTick, o.volTicks(), o.twapTick(guard.twapWindow));
    }

    function allStrategies() external view returns (uint256[] memory) {
        return _allIds;
    }
}
