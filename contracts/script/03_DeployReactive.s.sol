// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Script.sol";

import {OmegaScript} from "./base/OmegaScript.sol";
import {CuratorAutopilot} from "../src/CuratorAutopilot.sol";
import {OmegaKeeper} from "../src/reactive/OmegaKeeper.sol";
import {OmegaReactive} from "../src/reactive/OmegaReactive.sol";

/// @notice Keeper-less automation through Reactive Network. Two contracts on two chains, so two runs, both from
/// the SAME deployer key (Reactive ties a callback to the address that deployed the reactive contract):
///
///   1. On the chain OmegaFI lives on (reads deployments/<chainId>.json written by 01_DeployOmega):
///        CALLBACK_PROXY=<Reactive's callback proxy on this chain> KEEPER_FUNDING_WEI=<eth to pay for callbacks> \
///        forge script script/03_DeployReactive.s.sol --sig "keeper()" --rpc-url <origin rpc> --broadcast
///
///   2. On Reactive Network:
///        ORIGIN_CHAIN_ID=<origin chain id> HOOK=<CuratorHook> VAULT=<OmegaVault> KEEPER=<from step 1> \
///        TEND_CRON=<topic> CHECKPOINT_CRON=<topic> REACTIVE_FUNDING_WEI=<REACT to pay for reactions> \
///        forge script script/03_DeployReactive.s.sol --sig "reactive()" --rpc-url <reactive rpc> --broadcast
///
/// The callback proxy address and the cron topics (the periodic events of Reactive's system contract; pick a
/// fast one for TEND_CRON and a slower one for CHECKPOINT_CRON) come from Reactive's documentation. They are
/// not hard-coded here because they differ per network and have changed between Reactive releases.
contract DeployReactive is OmegaScript {
    function keeper() external returns (OmegaKeeper k) {
        string memory json = vm.readFile(_deploymentPath());
        CuratorAutopilot autopilot = CuratorAutopilot(vm.parseJsonAddress(json, ".autopilot"));
        address proxy = vm.envAddress("CALLBACK_PROXY");
        uint256 funding = vm.envOr("KEEPER_FUNDING_WEI", uint256(0));

        vm.startBroadcast();
        k = new OmegaKeeper{value: funding}(proxy, autopilot);
        vm.stopBroadcast();

        console2.log("OmegaKeeper", address(k));
        console2.log("  vault    ", address(k.vault()));
        console2.log("  next: deploy OmegaReactive on Reactive Network with KEEPER set to the address above");
    }

    function reactive() external returns (OmegaReactive r) {
        uint256 origin = vm.envUint("ORIGIN_CHAIN_ID");
        address hook = vm.envAddress("HOOK");
        address vault = vm.envAddress("VAULT");
        address keeperAddr = vm.envAddress("KEEPER");
        uint256 tendCron = vm.envUint("TEND_CRON");
        uint256 checkpointCron = vm.envUint("CHECKPOINT_CRON");
        uint256 maxAttempts = vm.envOr("MAX_ATTEMPTS", uint256(30));
        uint256 funding = vm.envOr("REACTIVE_FUNDING_WEI", uint256(0));

        vm.startBroadcast();
        r = new OmegaReactive{value: funding}(origin, hook, vault, keeperAddr, tendCron, checkpointCron, maxAttempts);
        vm.stopBroadcast();

        console2.log("OmegaReactive", address(r));
    }
}
