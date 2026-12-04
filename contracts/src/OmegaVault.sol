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
import {OmegaTypes} from "./OmegaTypes.sol";
import {VaultOps} from "./libraries/VaultOps.sol";
import {VaultLogic} from "./libraries/VaultLogic.sol";
import {IRangePolicy, RangeContext} from "./interfaces/IRangePolicy.sol";

/// @title OmegaVault
/// @notice The shared layer that holds all OmegaFI liquidity. Every strategy is one Uniswap v4 position owned by
/// this contract, in a pool gated by CuratorHook; LPs hold ERC-6909 shares (id = strategy id).
///  - Fee vesting: fees a holder earns unlock over 7 days from when they entered. Leaving OmegaFI early leaves
///    the locked part to the holders who stay; moving between strategies keeps the clock. Principal is never
///    locked and never forfeited.
///  - Deposit / withdraw: always pro-rata in kind. Withdrawals are never blocked. Deposits are refused while
///    the price is away from the TWAP, and carry a `minShares` floor.
///  - Migrate: move between strategies in one transaction with zero ERC-20 transfers (flash accounting). The
///    like-for-like part of a position moves for free; the part that changes token mix is priced at the worse of
///    spot and TWAP and pays the pool fee to the strategy that absorbs it, so migration is never a free swap.
///  - Rebalance: re-centre a strategy on its policy's range, or on a range signed by its manager. Every range is
///    validated here, behind a TWAP guard and a cooldown, whoever asks.
/// Managers never hold funds: they can only choose a range, and only among ranges this contract accepts.
contract OmegaVault is OmegaTypes, IUnlockCallback, ERC6909TokenSupply, ReentrancyGuardTransient, Ownable {
    using StateLibrary for IPoolManager;
    using CurrencySettler for Currency;

    // ---------------------------------------------------------------- constants

    uint256 public constant MIN_SHARES = 1000; // burned to a dead address on first deposit (inflation guard)
    address internal constant DEAD = address(0xdEaD);
    uint256 public constant MAX_STRATEGIES = 16; // bounds the autopilot's loops
    /// @notice Fees a holder earns vest linearly over this long, counted from when they entered OmegaFI.
    uint32 public constant VESTING = 7 days;
    /// @notice The most of a strategy that its sleeve may ever hold.
    uint16 public constant MAX_SLEEVE_BPS = 2000;

    // ---------------------------------------------------------------- types

    // ---------------------------------------------------------------- storage

    IPoolManager public immutable poolManager;
    CuratorHook public immutable hook;

    uint256 public strategyCount;
    uint256[] internal _allIds;
    mapping(uint256 id => Strategy) internal _strategies;

    /// @notice Fee-vesting state per holder and strategy.
    mapping(address user => mapping(uint256 id => Stake)) public stakes;

    /// @notice Each strategy's sleeve: its terms, and what is out at the moment.
    mapping(uint256 id => Sleeve) public sleeves;
    /// @notice How many strategies currently hold a sleeve in this one.
    mapping(uint256 id => uint256) public heldBy;

    Guard public guard;
    /// @notice CuratorAutopilot: may migrate opted-in users, relay signed ranges and swap policies after a timelock.
    address public autopilot;

    // ---------------------------------------------------------------- events & errors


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
        {
            Market memory m = _market(poolId, false);
            (s.tickLower, s.tickUpper) = VaultOps.policyRange(s, m);
            VaultLogic.checkRange(key.tickSpacing, s.tickLower, s.tickUpper, m.twap, guard.maxDeviation, false);
        }
        _allIds.push(id);
        hook.track(id, poolId, s.tickLower, s.tickUpper);

        emit StrategyCreated(id, poolId, address(policy), curator, params);
    }

    /// @notice Take a strategy off the list and free its slot. It stops being scored, takes no new money and has
    /// no curator any more; whoever is still in it can withdraw or migrate out as before.
    function delist(uint256 id) external onlyOwner exists(id) {
        Strategy storage s = _strategies[id];
        if (s.curator == address(0) || heldBy[id] != 0 || sleeves[id].shares != 0) revert SleeveNotAllowed();
        s.curator = address(0);
        for (uint256 i; i < _allIds.length; ++i) {
            if (_allIds[i] == id) {
                _allIds[i] = _allIds[_allIds.length - 1];
                _allIds.pop();
                break;
            }
        }
        hook.untrack(id, s.key.toId());
        emit Delisted(id);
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

    // ================================================================ scout sleeve

    /// @notice Decide, once and before anyone else has deposited, whether this strategy may use a sleeve and on
    /// what terms. LPs see the terms before they join; they cannot change afterwards.
    function setSleeveTerms(uint256 id, uint16 limitBps, uint32 maxDuration, uint16 stopBps) external exists(id) {
        if (msg.sender != _strategies[id].curator) revert NotCurator();
        if (totalSupply(id) != 0 || limitBps > MAX_SLEEVE_BPS || stopBps > 10_000) revert SleeveNotAllowed();
        Sleeve storage sl = sleeves[id];
        (sl.limitBps, sl.maxDuration, sl.stopBps) = (limitBps, maxDuration, stopBps);
        emit SleeveTermsSet(id, limitBps, maxDuration, stopBps);
    }

    /// @notice Place `bps` of a strategy's funds in `target`, another strategy of the same pair. It is a migration
    /// like any LP's: no tokens leave the PoolManager, both pools must pass the price guard, and the part that
    /// has to change token mix pays the pool fee to `target`'s holders. By the curator, or by the strategy's
    /// signer through the autopilot.
    function deploySleeve(uint256 id, uint256 target, uint256 bps) external nonReentrant exists(id) exists(target) {
        if (msg.sender != _strategies[id].curator && msg.sender != autopilot) revert NotCurator();
        if (bps == 0) revert SleeveNotAllowed();
        _unlock(Op.Sleeve, abi.encode(id, target, bps));
    }

    /// @notice Bring a sleeve home. The curator or signer may at any time; anyone may once it has been out for
    /// `maxDuration` or is worth `stopBps` less than when it went out.
    function recallSleeve(uint256 id) external nonReentrant exists(id) {
        Sleeve storage sl = sleeves[id];
        uint256 age = block.timestamp - sl.deployedAt;
        // out of time or past its stop: anyone. Otherwise only its manager, and not before one cooldown has
        // passed, so a sleeve cannot dip into another strategy for a block and leave with its fees.
        if (age < sl.maxDuration && sleeveValue(id) * 10_000 >= sl.basis1 * (10_000 - sl.stopBps)) {
            if ((msg.sender != _strategies[id].curator && msg.sender != autopilot) || age < guard.cooldown) {
                revert NotCurator();
            }
        }
        _unlock(Op.Sleeve, abi.encode(id, uint256(0), uint256(0)));
    }

    /// @notice What a strategy's sleeve is worth now, in token1 at the TWAP of the strategy's own pool.
    function sleeveValue(uint256 id) public view returns (uint256) {
        Sleeve storage sl = sleeves[id];
        if (sl.shares == 0) return 0;
        (uint256 x0, uint256 x1) = _sleeveAmounts(id, false);
        return _value1(x0, x1, TickMath.getSqrtPriceAtTick(_market(_strategies[id].key.toId(), false).twap));
    }

    function _sleeveLocked(uint256 id, uint256 target, uint256 bps) internal {
        Sleeve storage sl = sleeves[id];
        uint256[4] memory none;
        if (bps != 0) {
            // one sleeve at a time, never nested: a strategy that holds a sleeve cannot be one, and vice versa
            if (
                sl.shares != 0 || bps > sl.limitBps || target == id || heldBy[id] != 0 || sleeves[target].shares != 0
                    || _strategies[target].curator == address(0)
                    || (sl.deployedAt != 0 && block.timestamp < uint256(sl.deployedAt) + guard.cooldown)
            ) revert SleeveNotAllowed();
            uint256 supply = totalSupply(id);
            uint256 got = VaultLogic.migrate(
                _strategies[id],
                _strategies[target],
                poolManager,
                hook,
                guard,
                [id, target],
                supply * bps / 10_000,
                supply,
                totalSupply(target),
                none
            );
            _mint(address(this), target, got);
            (sl.target, sl.shares, sl.deployedAt) = (target, got, uint32(block.timestamp));
            sl.basis1 = sleeveValue(id);
            heldBy[target]++;
            emit SleeveDeployed(id, target, got, sl.basis1);
        } else {
            uint256 held = sl.shares;
            if (held == 0) revert NoSleeve();
            target = sl.target;
            // the same migration in reverse; the funds land in this strategy and no shares are minted for them
            VaultLogic.migrate(
                _strategies[target],
                _strategies[id],
                poolManager,
                hook,
                guard,
                [target, id],
                held,
                totalSupply(target),
                totalSupply(id),
                none
            );
            _burn(address(this), target, held);
            sl.shares = 0;
            heldBy[target]--;
            emit SleeveRecalled(id, target, held);
        }
    }

    /// @dev The tokens behind a strategy's sleeve: its part of the target's position and idle balances.
    function _sleeveAmounts(uint256 id, bool roundUp) internal view returns (uint256 x0, uint256 x1) {
        Sleeve storage sl = sleeves[id];
        if (sl.shares == 0) return (0, 0);
        Strategy storage t = _strategies[sl.target];
        (uint160 sqrtP, int24 tick,,) = poolManager.getSlot0(t.key.toId());
        (x0, x1) = _totals(t, sqrtP, tick, roundUp);
        uint256 supply = totalSupply(sl.target);
        if (roundUp) {
            (x0, x1) = (FullMath.mulDivRoundingUp(x0, sl.shares, supply), FullMath.mulDivRoundingUp(x1, sl.shares, supply));
        } else {
            (x0, x1) = (FullMath.mulDiv(x0, sl.shares, supply), FullMath.mulDiv(x1, sl.shares, supply));
        }
    }

    function _join(uint256 id, uint256 shares, uint256 supply) internal returns (uint256, uint256) {
        return VaultLogic.join(_strategies[id], poolManager, id, shares, supply);
    }

    function _exit(uint256 id, uint256 shares, uint256 supply) internal returns (uint256, uint256) {
        return VaultLogic.exit(_strategies[id], poolManager, id, shares, supply);
    }

    /// @dev The sleeve's side of a deposit: the newcomer also funds their part of the sleeve, in kind.
    function _joinSleeve(uint256 id, uint256 shares, uint256 supply) internal returns (uint256 pay0, uint256 pay1) {
        Sleeve storage sl = sleeves[id];
        if (sl.shares == 0) return (0, 0);
        uint256 part = FullMath.mulDivRoundingUp(sl.shares, shares, supply);
        (pay0, pay1) = _join(sl.target, part, totalSupply(sl.target));
        _mint(address(this), sl.target, part);
        // the stop-loss measures the sleeve against what went into it, so that grows with it
        sl.basis1 += FullMath.mulDiv(sl.basis1, part, sl.shares);
        sl.shares += part;
    }

    /// @dev The sleeve's side of leaving: the holder's part of the sleeve comes out with them, in kind.
    function _exitSleeve(uint256 id, uint256 shares, uint256 supply) internal returns (uint256 out0, uint256 out1) {
        Sleeve storage sl = sleeves[id];
        if (sl.shares == 0) return (0, 0);
        _poke(sl.target);
        uint256 part = FullMath.mulDiv(sl.shares, shares, supply);
        if (part == 0) return (0, 0);
        (out0, out1) = _exit(sl.target, part, totalSupply(sl.target));
        _burn(address(this), sl.target, part);
        sl.basis1 -= FullMath.mulDiv(sl.basis1, part, sl.shares);
        sl.shares -= part;
    }

    /// @notice Mint performance-fee shares to a strategy's curator. Only the autopilot can, when a strategy's alpha
    /// sets a new high; the vault caps a single mint at 5% of supply whatever the autopilot asks for.
    function mintFee(uint256 id, uint256 shares) external onlyAutopilot exists(id) {
        Strategy storage s = _strategies[id];
        if (shares == 0 || shares > totalSupply(id) / 20) revert Overflow();
        _stakeIn(s.curator, id, shares, uint32(block.timestamp), 0, 0, s.acc0, s.acc1);
        _mint(s.curator, id, shares);
        emit FeeShares(id, s.curator, shares);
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
        } else if (op == Op.Sleeve) {
            (uint256 id, uint256 target, uint256 bps) = abi.decode(args, (uint256, uint256, uint256));
            _exists(id);
            if (bps != 0) _exists(target);
            _sleeveLocked(id, target, bps);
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
        if (s.curator == address(0)) revert UnknownStrategy(); // delisted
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

        if (supply == 0) {
            // The first deposit sets the token mix everyone after it has to match, at whatever the pool price is,
            // and an empty pool's price can be set by anyone for free. So a strategy is seeded by its curator (or
            // the owner), who answers for that price; nobody else can be the first one in.
            if (user != s.curator && user != owner()) revert NotSeeded();
            uint128 dL = LiquidityAmounts.getLiquidityForAmounts(
                sqrtP,
                TickMath.getSqrtPriceAtTick(s.tickLower),
                TickMath.getSqrtPriceAtTick(s.tickUpper),
                _sub1(amount0Max),
                _sub1(amount1Max)
            );
            if (dL <= MIN_SHARES) revert ZeroShares();
            shares = dL - MIN_SHARES;
            _mint(DEAD, id, MIN_SHARES);
            BalanceDelta d = _modify(id, s, int256(uint256(dL)));
            pay0 = uint128(-d.amount0());
            pay1 = uint128(-d.amount1());
            s.liquidity += dL;
        } else {
            if (sleeves[id].shares != 0) _poke(sleeves[id].target);
            (uint256 t0, uint256 t1) = _totals(s, sqrtP, tick, true);
            {
                (uint256 x0, uint256 x1) = _sleeveAmounts(id, true);
                t0 += x0;
                t1 += x1;
            }
            shares = type(uint256).max;
            // 1 ppm haircut on the budget absorbs liquidity rounding, so the cost never exceeds amountMax
            if (t0 > 0) shares = FullMath.mulDiv(amount0Max, supply * 999_999, t0 * 1_000_000);
            if (t1 > 0) shares = _min(shares, FullMath.mulDiv(amount1Max, supply * 999_999, t1 * 1_000_000));
            if (shares == 0 || shares == type(uint256).max) revert ZeroShares();
            // pro-rata in kind, everything the depositor pays rounded up: the strategy's own position and idle
            // balances, and their part of its sleeve if one is out
            (pay0, pay1) = _join(id, shares, supply);
            (uint256 q0, uint256 q1) = _joinSleeve(id, shares, supply);
            pay0 += q0;
            pay1 += q1;
        }
        if (pay0 > amount0Max || pay1 > amount1Max) revert Slippage();
        _stakeIn(user, id, shares, uint32(block.timestamp), 0, 0, s.acc0, s.acc1);
        _mint(user, id, shares);
    }

    function _withdraw(uint256 id, address user, uint256 shares, address to) internal returns (bytes memory) {
        if (shares == 0) revert ZeroShares();
        Strategy storage s = _strategies[id];
        _poke(id);
        uint256 supply = totalSupply(id);
        (uint256 keep0, uint256 keep1, uint32 since) = _stakeOut(user, id, shares);
        (uint256 out0, uint256 out1) = _exit(id, shares, supply);
        {
            (uint256 x0, uint256 x1) = _exitSleeve(id, shares, supply);
            out0 += x0;
            out1 += x1;
        }
        _burn(user, id, shares);

        // Fee vesting: the fees these shares earned unlock linearly over VESTING from the holder's entry. Whatever
        // is still locked stays in the strategy, for the holders who remain. Only fees are ever at stake: a
        // withdrawal always returns the principal. (keep = fees earned; turned into the locked part here.)
        uint256 age = block.timestamp - since;
        if (age < VESTING) {
            keep0 = _min(out0, keep0 * (VESTING - age) / VESTING);
            keep1 = _min(out1, keep1 * (VESTING - age) / VESTING);
            if (keep0 > 0) {
                out0 -= keep0;
                s.idle0 += _u128(keep0);
                poolManager.mint(address(this), s.key.currency0.toId(), keep0);
            }
            if (keep1 > 0) {
                out1 -= keep1;
                s.idle1 += _u128(keep1);
                poolManager.mint(address(this), s.key.currency1.toId(), keep1);
            }
            if (keep0 | keep1 != 0) emit Forfeited(id, user, keep0, keep1);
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
        if (_strategies[toId].curator == address(0)) revert UnknownStrategy(); // delisted
        uint256[4] memory extra;
        // leaving a strategy with a sleeve out: the holder's part of the sleeve comes along
        (extra[0], extra[1]) = _exitSleeve(fromId, shares, totalSupply(fromId));
        // joining one: its sleeve is part of what its shares are worth
        if (sleeves[toId].shares != 0) {
            _poke(sleeves[toId].target);
            (extra[2], extra[3]) = _sleeveAmounts(toId, true);
        }
        sharesOut = VaultLogic.migrate(
            _strategies[fromId],
            _strategies[toId],
            poolManager,
            hook,
            guard,
            [fromId, toId],
            shares,
            totalSupply(fromId),
            totalSupply(toId),
            extra
        );
        // the vesting clock and the fees earned so far travel with the position: moving inside OmegaFI neither
        // forfeits anything nor resets anything
        (uint256 earned0, uint256 earned1, uint32 since) = _stakeOut(user, fromId, shares);
        _burn(user, fromId, shares);
        Strategy storage b = _strategies[toId];
        _stakeIn(user, toId, sharesOut, since, earned0, earned1, b.acc0, b.acc1);
        _mint(user, toId, sharesOut);
    }

    function _rebalanceLocked(uint256 id, int24 lower, int24 upper, bool signal) internal {
        VaultLogic.run(_strategies[id], poolManager, hook, guard, id, lower, upper, signal, totalSupply(id));
    }


    // ================================================================ fee vesting

    /// @dev Vesting bookkeeping for shares arriving for `user`. Call before they are minted or credited.
    function _stakeIn(
        address user,
        uint256 id,
        uint256 shares,
        uint32 since,
        uint256 carried0,
        uint256 carried1,
        uint256 entryAcc0,
        uint256 entryAcc1
    ) internal {
        VaultLogic.stakeIn(
            stakes[user][id], balanceOf(user, id), shares, since, [carried0, carried1], [entryAcc0, entryAcc1]
        );
    }

    /// @dev Vesting bookkeeping for shares leaving `user`. Call after a poke, before they are burned or debited.
    function _stakeOut(address user, uint256 id, uint256 shares) internal returns (uint256, uint256, uint32) {
        return VaultLogic.stakeOut(stakes[user][id], _strategies[id], balanceOf(user, id), shares);
    }

    /// @dev Shares that change hands take their stake with them, so handing shares to a fresh address does not
    /// shed the vesting clock. Mints and burns are handled where they happen (deposit, withdraw, migrate).
    function _update(address from, address to, uint256 id, uint256 amount) internal override {
        if (from != address(0) && to != address(0) && from != to && amount != 0) {
            Stake storage k = stakes[from][id];
            uint256 bal = balanceOf(from, id);
            if (amount <= bal) {
                uint256 c0 = uint256(k.carried0) * amount / bal;
                uint256 c1 = uint256(k.carried1) * amount / bal;
                k.carried0 -= uint128(c0);
                k.carried1 -= uint128(c1);
                _stakeIn(to, id, amount, k.since, c0, c1, k.entryAcc0, k.entryAcc1);
            }
        }
        super._update(from, to, id, amount);
    }

    // ================================================================ internals (see VaultOps)

    function _modify(uint256 id, Strategy storage s, int256 liquidityDelta) internal returns (BalanceDelta) {
        return VaultOps.modify(poolManager, id, s, liquidityDelta);
    }

    function _poke(uint256 id) internal {
        VaultOps.poke(poolManager, id, _strategies[id], totalSupply(id));
    }

    function _settleClaims(Currency c, int256 net) internal {
        VaultOps.settleClaims(poolManager, c, net);
    }

    function _market(PoolId poolId, bool enforce) internal view returns (Market memory) {
        return VaultOps.market(poolManager, hook, guard, poolId, enforce);
    }

    function _totals(Strategy storage s, uint160 sqrtP, int24 tick, bool roundUp)
        internal
        view
        returns (uint256 t0, uint256 t1)
    {
        (t0, t1) = VaultOps.amountsFor(s.tickLower, s.tickUpper, s.liquidity, sqrtP, tick, roundUp);
        t0 += s.idle0;
        t1 += s.idle1;
    }

    function _value1(uint256 a0, uint256 a1, uint160 sqrtP) internal pure returns (uint256) {
        return VaultOps.value1(a0, a1, sqrtP);
    }

    function _exists(uint256 id) internal view {
        if (id == 0 || id > strategyCount) revert UnknownStrategy();
    }

    function _u128(uint256 x) internal pure returns (uint128) {
        return VaultOps.u128(x);
    }

    function _sub1(uint256 x) internal pure returns (uint256) {
        return VaultOps.sub1(x);
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return VaultOps.min(a, b);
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
