// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {AbstractReactive} from "reactive-lib/abstract-base/AbstractReactive.sol";

/// @title OmegaReactive
/// @notice Runs on Reactive Network and replaces an off-chain keeper bot. It watches OmegaFI's own events and asks
/// the OmegaKeeper, through Reactive's callback mechanism, to act:
///  - `OutOfRange` from the hook puts a strategy on a watch list.
///  - On every `tendCron` tick, while the list is not empty, it asks the keeper to try rebalancing those
///    strategies. The vault only allows that once the TWAP has left the range, so the first few tries do nothing;
///    that is expected, and a strategy is dropped from the list after `maxAttempts` tries.
///  - `Rebalance` from the vault takes the strategy off the list.
///  - On every `checkpointCron` tick it asks the keeper to write a scorecard checkpoint.
/// The cron topics are the periodic events of Reactive's system contract (see Reactive's documentation for the
/// current topic values and their periods).
contract OmegaReactive is AbstractReactive {
    uint64 public constant CALLBACK_GAS_LIMIT = 2_000_000;
    uint256 public constant MAX_WATCHED = 16;

    /// keccak256("OutOfRange(uint256,int24)"), emitted by CuratorHook
    uint256 public constant OUT_OF_RANGE_TOPIC = uint256(keccak256("OutOfRange(uint256,int24)"));
    /// keccak256("Rebalance(uint256,int24,int24,uint128,bool)"), emitted by OmegaVault
    uint256 public constant REBALANCE_TOPIC = uint256(keccak256("Rebalance(uint256,int24,int24,uint128,bool)"));

    uint256 public immutable originChainId;
    address public immutable hook;
    address public immutable vault;
    address public immutable keeper;
    uint256 public immutable tendCron;
    uint256 public immutable checkpointCron;
    uint256 public immutable maxAttempts;

    // ReactVM state
    uint256[] internal _watched;
    mapping(uint256 id => uint256) public attempts; // 0 = not watched; otherwise tries so far + 1

    constructor(
        uint256 _originChainId,
        address _hook,
        address _vault,
        address _keeper,
        uint256 _tendCron,
        uint256 _checkpointCron,
        uint256 _maxAttempts
    ) payable {
        originChainId = _originChainId;
        hook = _hook;
        vault = _vault;
        keeper = _keeper;
        tendCron = _tendCron;
        checkpointCron = _checkpointCron;
        maxAttempts = _maxAttempts;

        if (!vm) {
            service.subscribe(_originChainId, _hook, OUT_OF_RANGE_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
            service.subscribe(_originChainId, _vault, REBALANCE_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
            service.subscribe(
                block.chainid, address(service), _tendCron, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
            );
            if (_checkpointCron != _tendCron) {
                service.subscribe(
                    block.chainid, address(service), _checkpointCron, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
                );
            }
        }
    }

    function watched() external view returns (uint256[] memory) {
        return _watched;
    }

    function react(LogRecord calldata log) external vmOnly {
        if (log._contract == hook && log.topic_0 == OUT_OF_RANGE_TOPIC) {
            _watch(log.topic_1);
        } else if (log._contract == vault && log.topic_0 == REBALANCE_TOPIC) {
            _unwatch(log.topic_1);
        } else if (log._contract == address(SERVICE_ADDR)) {
            // the first callback argument is a placeholder: Reactive overwrites it with this contract's RVM id
            if (log.topic_0 == checkpointCron) {
                emit Callback(
                    originChainId, keeper, CALLBACK_GAS_LIMIT, abi.encodeWithSignature("checkpoint(address)", address(0))
                );
            }
            if (log.topic_0 == tendCron && _watched.length > 0) {
                emit Callback(
                    originChainId,
                    keeper,
                    CALLBACK_GAS_LIMIT,
                    abi.encodeWithSignature("tend(address,uint256[])", address(0), _watched)
                );
                _countAttempts();
            }
        }
    }

    function _watch(uint256 id) internal {
        if (attempts[id] != 0) {
            attempts[id] = 1; // out of range again: start counting afresh
            return;
        }
        if (_watched.length >= MAX_WATCHED) return;
        attempts[id] = 1;
        _watched.push(id);
    }

    function _unwatch(uint256 id) internal {
        if (attempts[id] == 0) return;
        attempts[id] = 0;
        uint256 n = _watched.length;
        for (uint256 i; i < n; ++i) {
            if (_watched[i] == id) {
                _watched[i] = _watched[n - 1];
                _watched.pop();
                return;
            }
        }
    }

    /// @dev Give up on strategies that have been tried `maxAttempts` times (the price came back by itself, or the
    /// rebalance keeps being refused); a new OutOfRange event puts them back.
    function _countAttempts() internal {
        uint256 i;
        while (i < _watched.length) {
            uint256 id = _watched[i];
            if (attempts[id] > maxAttempts) {
                _unwatch(id);
            } else {
                attempts[id]++;
                ++i;
            }
        }
    }
}
