// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {IReactive} from "reactive-lib/interfaces/IReactive.sol";

import {OmegaFixture} from "./utils/OmegaFixture.sol";
import {OmegaVault} from "../src/OmegaVault.sol";
import {OmegaTypes} from "../src/OmegaTypes.sol";
import {OmegaKeeper} from "../src/reactive/OmegaKeeper.sol";
import {OmegaReactive} from "../src/reactive/OmegaReactive.sol";

/// Drives the Reactive Network automation the way Reactive itself would: real OmegaFI event logs are handed to
/// `react()`, and the callbacks it emits are delivered to the keeper by a stand-in for Reactive's callback proxy.
/// This checks the logic on both ends. It does not exercise Reactive's own network (subscriptions, delivery, fees).
contract ReactiveTest is OmegaFixture {
    uint256 constant ORIGIN = 1301;
    uint256 constant TEND_CRON = uint256(keccak256("test.cron.fast"));
    uint256 constant CHECKPOINT_CRON = uint256(keccak256("test.cron.slow"));
    address constant SYSTEM = 0x0000000000000000000000000000000000fffFfF;
    bytes32 constant CALLBACK = keccak256("Callback(uint256,address,uint64,bytes)");

    address proxy = makeAddr("reactiveCallbackProxy");
    OmegaKeeper keeper;
    OmegaReactive reactive;

    function setUp() public {
        _deployOmega();
        keeper = new OmegaKeeper(proxy, autopilot);
        // no system contract at the fixed address here, so this instance behaves as the ReactVM copy
        reactive = new OmegaReactive(ORIGIN, address(hook), address(vault), address(keeper), TEND_CRON, CHECKPOINT_CRON, 3);
        _deposit(alice, tight, 100 ether);
        _deposit(bob, wide, 1000 ether);
        _warp(1 hours);
    }

    // ------------------------------------------------------------------ helpers

    function _record(Vm.Log memory l) internal pure returns (IReactive.LogRecord memory r) {
        r.chain_id = ORIGIN;
        r._contract = l.emitter;
        r.topic_0 = uint256(l.topics[0]);
        if (l.topics.length > 1) r.topic_1 = uint256(l.topics[1]);
        if (l.topics.length > 2) r.topic_2 = uint256(l.topics[2]);
        if (l.topics.length > 3) r.topic_3 = uint256(l.topics[3]);
        r.data = l.data;
    }

    function _cron(uint256 topic) internal pure returns (IReactive.LogRecord memory r) {
        r._contract = SYSTEM;
        r.topic_0 = topic;
    }

    /// Hand every OmegaFI log in `logs` that Reactive is subscribed to over to react().
    function _relay(Vm.Log[] memory logs) internal {
        for (uint256 i; i < logs.length; ++i) {
            bool subscribed = (logs[i].emitter == address(hook) && uint256(logs[i].topics[0]) == reactive.OUT_OF_RANGE_TOPIC())
                || (logs[i].emitter == address(vault) && uint256(logs[i].topics[0]) == reactive.REBALANCE_TOPIC());
            if (subscribed) reactive.react(_record(logs[i]));
        }
    }

    /// Fire a cron tick, then deliver whatever callbacks came out of it, as Reactive's proxy would: to the
    /// address named in the event, with the first argument replaced by the RVM id (the deployer).
    function _tickAndDeliver(uint256 topic) internal returns (uint256 delivered, Vm.Log[] memory keeperLogs) {
        vm.recordLogs();
        reactive.react(_cron(topic));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.recordLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(reactive) || logs[i].topics[0] != CALLBACK) continue;
            assertEq(uint256(logs[i].topics[1]), ORIGIN);
            assertEq(address(uint160(uint256(logs[i].topics[2]))), address(keeper));
            bytes memory payload = abi.decode(logs[i].data, (bytes));
            address rvmId = address(this);
            assembly {
                mstore(add(payload, 36), rvmId)
            }
            vm.prank(proxy);
            (bool ok,) = address(keeper).call(payload);
            assertTrue(ok, "callback reverted");
            ++delivered;
        }
        keeperLogs = vm.getRecordedLogs();
    }

    // ------------------------------------------------------------------ tests

    function test_outOfRangeIsRebalancedWithoutAKeeperBot() public {
        // price leaves tight's range; the hook says so
        vm.recordLogs();
        _swap(keyA, true, 250 ether);
        _relay(vm.getRecordedLogs());
        assertEq(reactive.watched().length, 1);
        assertEq(reactive.watched()[0], tight);
        int24 oldLower = vault.getStrategy(tight).tickLower;

        // first tick: too early, the TWAP has not left the range yet, so the vault refuses and nothing changes
        (uint256 delivered,) = _tickAndDeliver(TEND_CRON);
        assertEq(delivered, 1);
        assertEq(vault.getStrategy(tight).tickLower, oldLower);

        // half an hour later the TWAP has caught up: the next tick's callback rebalances the strategy
        _warp(31 minutes);
        Vm.Log[] memory keeperLogs;
        (delivered, keeperLogs) = _tickAndDeliver(TEND_CRON);
        assertEq(delivered, 1);
        OmegaTypes.Strategy memory s = vault.getStrategy(tight);
        assertLt(s.tickLower, oldLower);
        assertTrue(_tick(keyA) >= s.tickLower && _tick(keyA) < s.tickUpper, "back in range");

        // the vault's Rebalance event takes it off the watch list, and the ticks go quiet
        _relay(keeperLogs);
        assertEq(reactive.watched().length, 0);
        (delivered,) = _tickAndDeliver(TEND_CRON);
        assertEq(delivered, 0, "nothing to do, no callback paid for");
    }

    function test_givesUpAfterMaxAttempts() public {
        vm.recordLogs();
        _swap(keyA, true, 250 ether);
        _relay(vm.getRecordedLogs());
        // the TWAP never leaves the range within these ticks, so every try is refused
        for (uint256 i; i < 3; ++i) {
            (uint256 d,) = _tickAndDeliver(TEND_CRON);
            assertEq(d, 1);
        }
        assertEq(reactive.watched().length, 1);
        _tickAndDeliver(TEND_CRON); // 4th try, then dropped
        assertEq(reactive.watched().length, 0);
        (uint256 delivered,) = _tickAndDeliver(TEND_CRON);
        assertEq(delivered, 0);
    }

    function test_checkpointCronWritesCheckpoints() public {
        (uint256 delivered,) = _tickAndDeliver(CHECKPOINT_CRON);
        assertEq(delivered, 1);
        assertEq(autopilot.checkpointCount(tight), 1);
        // a tick that comes too soon is harmless
        (delivered,) = _tickAndDeliver(CHECKPOINT_CRON);
        assertEq(delivered, 1);
        assertEq(autopilot.checkpointCount(tight), 1);
        _warp(1 hours);
        _tickAndDeliver(CHECKPOINT_CRON);
        assertEq(autopilot.checkpointCount(tight), 2);
    }

    function test_keeperOnlyAnswersReactive() public {
        uint256[] memory ids = new uint256[](1);
        ids[0] = tight;
        vm.expectRevert("Authorized sender only");
        keeper.tend(address(this), ids);
        vm.prank(proxy);
        vm.expectRevert("Authorized RVM ID only");
        keeper.tend(bob, ids); // right proxy, but a callback from someone else's reactive contract
        vm.prank(proxy);
        vm.expectRevert("Authorized RVM ID only");
        keeper.checkpoint(bob);
    }

    function test_ignoresEventsFromOtherContracts() public {
        IReactive.LogRecord memory fake;
        fake._contract = bob; // not the hook
        fake.topic_0 = reactive.OUT_OF_RANGE_TOPIC();
        fake.topic_1 = tight;
        reactive.react(fake);
        assertEq(reactive.watched().length, 0);
    }
}
