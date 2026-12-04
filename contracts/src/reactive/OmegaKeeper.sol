// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {AbstractCallback} from "reactive-lib/abstract-base/AbstractCallback.sol";

import {OmegaVault} from "../OmegaVault.sol";
import {CuratorAutopilot} from "../CuratorAutopilot.sol";

/// @title OmegaKeeper
/// @notice The on-chain end of OmegaFI's Reactive Network automation. It lives on the same chain as the vault and
/// is called by Reactive's callback proxy when the OmegaReactive contract decides something is due.
/// It has no privileges in OmegaFI: `rebalance` and `checkpoint` are permissionless there, and their own rules
/// (TWAP out of range, price guard, cooldown, checkpoint interval) decide whether anything happens. A call that is
/// not due simply does nothing. The access checks here only protect the ETH this contract holds to pay for callbacks.
contract OmegaKeeper is AbstractCallback {
    OmegaVault public immutable vault;
    CuratorAutopilot public immutable autopilot;

    event Tended(uint256 indexed id, bool rebalanced);
    event Checkpointed(bool written);

    /// @param callbackProxy Reactive's callback proxy on this chain (from Reactive's documentation)
    constructor(address callbackProxy, CuratorAutopilot _autopilot) payable AbstractCallback(callbackProxy) {
        autopilot = _autopilot;
        vault = _autopilot.vault();
    }

    /// @notice Try to rebalance each strategy that Reactive saw go out of range.
    /// @param rvmId filled in by Reactive with the deployer of the reactive contract
    function tend(address rvmId, uint256[] calldata ids) external authorizedSenderOnly rvmIdOnly(rvmId) {
        for (uint256 i; i < ids.length; ++i) {
            bool ok;
            try vault.rebalance(ids[i]) {
                ok = true;
            } catch {}
            emit Tended(ids[i], ok);
        }
    }

    /// @notice Write a scorecard checkpoint if one is due and prices are calm.
    function checkpoint(address rvmId) external authorizedSenderOnly rvmIdOnly(rvmId) {
        bool ok;
        try autopilot.checkpoint() {
            ok = true;
        } catch {}
        emit Checkpointed(ok);
    }
}
