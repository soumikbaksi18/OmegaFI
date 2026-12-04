// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

import {IRangePolicy} from "./interfaces/IRangePolicy.sol";

/// @notice Types, events and errors of OmegaVault, shared with the libraries that hold part of its logic.
/// OmegaVault inherits this, so everything here is also reachable as `OmegaVault.X`.
abstract contract OmegaTypes {
    int24 public constant MAX_RANGE_WIDTH = 40_000; // cap on manager-signed ranges
    uint32 public constant OUT_OF_RANGE_COOLDOWN = 10 minutes; // between rebalances of a strategy that is not earning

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

    /// @notice What a holder has earned in a strategy and since when, for fee vesting.
    struct Stake {
        uint32 since; // share-weighted time of entry into OmegaFI (carried across migrations and transfers)
        uint128 carried0; // fees earned in strategies this position migrated out of, still tied to the clock
        uint128 carried1;
        uint256 entryAcc0; // share-weighted fees-per-share index at entry
        uint256 entryAcc1;
    }

    /// @notice A "Scout sleeve": the part of a strategy's funds placed in another strategy of the same pair.
    /// The terms are set by the curator before the strategy has any LPs, so everyone who joins has seen them.
    struct Sleeve {
        uint256 target; // the strategy the sleeve is in
        uint256 shares; // shares of `target` held for this strategy (0 = no sleeve out)
        uint256 basis1; // what the sleeve was worth in token1 when it went out
        uint32 deployedAt;
        uint32 maxDuration; // anyone may recall it after this long
        uint16 limitBps; // most of the strategy that may go out (0 = this strategy never uses a sleeve)
        uint16 stopBps; // anyone may recall it once it has lost this much of its value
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
        Poke,
        Sleeve
    }


    event StrategyCreated(uint256 indexed id, PoolId indexed poolId, address policy, address curator, bytes params);
    event Deposit(uint256 indexed id, address indexed user, uint256 shares, uint256 amount0, uint256 amount1);
    event Withdraw(uint256 indexed id, address indexed user, uint256 shares, uint256 amount0, uint256 amount1);
    event Migrate(
        address indexed user, uint256 indexed fromId, uint256 indexed toId, uint256 sharesIn, uint256 sharesOut
    );
    event Rebalance(uint256 indexed id, int24 tickLower, int24 tickUpper, uint128 liquidity, bool signal);
    event Forfeited(uint256 indexed id, address indexed user, uint256 amount0, uint256 amount1);
    event SleeveTermsSet(uint256 indexed id, uint16 limitBps, uint32 maxDuration, uint16 stopBps);
    event SleeveDeployed(uint256 indexed id, uint256 indexed target, uint256 targetShares, uint256 value1);
    event SleeveRecalled(uint256 indexed id, uint256 indexed target, uint256 targetShares);
    event Delisted(uint256 indexed id);
    event FeeShares(uint256 indexed id, address indexed to, uint256 shares);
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
    error NotCurator();
    error SleeveNotAllowed();
    error NoSleeve();
    error NotAutopilot();
    error AutopilotAlreadySet();
    /// @dev How `simulate` returns its result: the whole call is rolled back, only the answer survives.
    error Simulated(bytes result);
}
