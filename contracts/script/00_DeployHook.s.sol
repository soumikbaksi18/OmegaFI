// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";

import {BaseScript} from "./base/BaseScript.sol";

import {CuratorHook} from "../src/CuratorHook.sol";
import {CuratorAutopilot} from "../src/CuratorAutopilot.sol";

/// @notice Mines a hook address with CuratorHook's flags and deploys it with CREATE2.
contract DeployHookScript is BaseScript {
    function run() public returns (CuratorHook hook) {
        uint160 flags = uint160(Hooks.AFTER_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.AFTER_SWAP_FLAG);
        uint32 checkpointInterval = uint32(vm.envOr("CHECKPOINT_INTERVAL", uint256(1 hours)));

        bytes memory constructorArgs = abi.encode(poolManager, deployerAddress);
        (address hookAddress, bytes32 salt) =
            HookMiner.find(CREATE2_FACTORY, flags, type(CuratorHook).creationCode, constructorArgs);

        vm.startBroadcast();
        hook = new CuratorHook{salt: salt}(poolManager, deployerAddress);
        CuratorAutopilot autopilot = new CuratorAutopilot(hook, checkpointInterval);
        hook.setAutopilot(address(autopilot));
        vm.stopBroadcast();

        require(address(hook) == hookAddress, "DeployHookScript: Hook Address Mismatch");
    }
}
