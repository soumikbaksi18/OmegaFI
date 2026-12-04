// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

import {OmegaVault} from "./OmegaVault.sol";
import {CuratorAutopilot} from "./CuratorAutopilot.sol";
import {IRangePolicy} from "./interfaces/IRangePolicy.sol";

/// @title ManagerRegistry
/// @notice The door managers come in through. It owns the OmegaVault, so listing a strategy goes through here.
///  - Anyone (or, while `permissionless` is off, any approved manager) can list a strategy on an approved pool by
///    posting a bond in ETH. The manager becomes the strategy's curator and seeds it with the first deposit.
///  - The performance fee is fixed at listing and can never change: LPs know the deal before they join.
///  - Managers list with rule contracts governance has approved.
///  - A manager gets the bond back by retiring: a public request, then EXIT_DELAY, at which point the strategy is
///    delisted and its slot is free again. Until it is withdrawn, the
///    registry's owner (governance) can slash it for misconduct. Slashing is a governance decision, not an
///    automatic rule; what is automatic is everything the vault enforces on every action.
///  - The owner also keeps the vault's admin powers (guard parameters) and can list house strategies without a bond.
contract ManagerRegistry is Ownable {
    uint32 public constant EXIT_DELAY = 7 days;

    struct Listing {
        address manager;
        uint128 bond;
        uint64 exitAt; // non-zero once the manager has asked to retire
    }

    OmegaVault public immutable vault;
    CuratorAutopilot public immutable autopilot;

    uint128 public bondAmount;
    bool public permissionless;
    mapping(PoolId => bool) public poolAllowed;
    mapping(address => bool) public managerAllowed;
    /// @notice Rule contracts managers may list with. A rule decides where a strategy's range goes at every
    /// rebalance, so only reviewed ones are accepted from the public.
    mapping(address => bool) public policyAllowed;
    mapping(uint256 id => Listing) public listings;

    event PoolAllowed(PoolId indexed poolId, bool allowed);
    event ManagerAllowed(address indexed manager, bool allowed);
    event PolicyAllowed(address indexed policy, bool allowed);
    event BondAmountSet(uint128 amount);
    event PermissionlessSet(bool open);
    event Registered(uint256 indexed id, address indexed manager, uint128 bond, uint16 perfFeeBps);
    event ExitRequested(uint256 indexed id, uint64 exitAt);
    event BondReturned(uint256 indexed id, address indexed manager, uint128 amount);
    event Slashed(uint256 indexed id, uint128 amount, address to);

    error PoolNotAllowed();
    error PolicyNotAllowed();
    error ManagerNotAllowed();
    error WrongBond();
    error NotManager();
    error ExitNotReady();
    error NothingBonded();
    error TransferFailed();

    constructor(CuratorAutopilot _autopilot, address _owner, uint128 _bondAmount) Ownable(_owner) {
        autopilot = _autopilot;
        vault = _autopilot.vault();
        bondAmount = _bondAmount;
    }

    // ================================================================ managers

    /// @notice List a strategy. Send exactly `bondAmount` ETH. The caller becomes its curator and must make the
    /// first deposit (the vault lets nobody else seed a strategy).
    /// @param perfFeeBps the curator's share of new alpha, at most the autopilot's MAX_PERF_FEE_BPS; fixed for good
    function register(PoolKey calldata key, IRangePolicy policy, bytes calldata params, uint16 perfFeeBps)
        external
        payable
        returns (uint256 id)
    {
        if (!permissionless && !managerAllowed[msg.sender]) revert ManagerNotAllowed();
        if (!poolAllowed[key.toId()]) revert PoolNotAllowed();
        if (!policyAllowed[address(policy)]) revert PolicyNotAllowed();
        if (msg.value != bondAmount) revert WrongBond();
        id = _list(key, policy, params, msg.sender, perfFeeBps);
        listings[id] = Listing(msg.sender, uint128(msg.value), 0);
        emit Registered(id, msg.sender, uint128(msg.value), perfFeeBps);
    }

    /// @notice Start the clock on getting the bond back.
    function requestExit(uint256 id) external {
        Listing storage l = listings[id];
        if (msg.sender != l.manager) revert NotManager();
        if (l.bond == 0) revert NothingBonded();
        l.exitAt = uint64(block.timestamp + EXIT_DELAY);
        emit ExitRequested(id, l.exitAt);
    }

    function withdrawBond(uint256 id) external {
        Listing storage l = listings[id];
        if (msg.sender != l.manager) revert NotManager();
        if (l.exitAt == 0 || block.timestamp < l.exitAt) revert ExitNotReady();
        uint128 amount = l.bond;
        if (amount == 0) revert NothingBonded();
        l.bond = 0;
        // retiring ends the listing: the strategy leaves the leaderboard, its slot is free again, and it has no
        // curator from here on. Anyone still in it can withdraw or migrate out.
        vault.delist(id);
        _send(l.manager, amount);
        emit BondReturned(id, l.manager, amount);
    }

    // ================================================================ governance

    /// @notice List a house strategy: no bond, any pool, any curator.
    function list(PoolKey calldata key, IRangePolicy policy, bytes calldata params, address curator, uint16 perfFeeBps)
        external
        onlyOwner
        returns (uint256 id)
    {
        id = _list(key, policy, params, curator, perfFeeBps);
        emit Registered(id, curator, 0, perfFeeBps);
    }

    /// @notice Take part or all of a manager's bond. Possible until the bond has been withdrawn.
    function slash(uint256 id, uint128 amount, address to) external onlyOwner {
        Listing storage l = listings[id];
        if (amount > l.bond) amount = l.bond;
        if (amount == 0) revert NothingBonded();
        l.bond -= amount;
        _send(to, amount);
        emit Slashed(id, amount, to);
    }

    function setPoolAllowed(PoolKey calldata key, bool allowed) external onlyOwner {
        poolAllowed[key.toId()] = allowed;
        emit PoolAllowed(key.toId(), allowed);
    }

    function setPolicyAllowed(address policy, bool allowed) external onlyOwner {
        policyAllowed[policy] = allowed;
        emit PolicyAllowed(policy, allowed);
    }

    /// @notice Take a strategy off the list (see OmegaVault.delist). For house strategies and abandoned listings.
    function delist(uint256 id) external onlyOwner {
        vault.delist(id);
    }

    function setManagerAllowed(address manager, bool allowed) external onlyOwner {
        managerAllowed[manager] = allowed;
        emit ManagerAllowed(manager, allowed);
    }

    function setPermissionless(bool open) external onlyOwner {
        permissionless = open;
        emit PermissionlessSet(open);
    }

    /// @notice Applies to new listings only.
    function setBondAmount(uint128 amount) external onlyOwner {
        bondAmount = amount;
        emit BondAmountSet(amount);
    }

    function setGuard(uint32 twapWindow, int24 maxDeviation, uint32 cooldown) external onlyOwner {
        vault.setGuard(twapWindow, maxDeviation, cooldown);
    }

    /// @notice Hand the vault to a new owner (a new registry, or a timelock).
    function transferVault(address newOwner) external onlyOwner {
        vault.transferOwnership(newOwner);
    }

    // ---------------------------------------------------------------- internals

    function _list(PoolKey calldata key, IRangePolicy policy, bytes calldata params, address curator, uint16 perfFeeBps)
        internal
        returns (uint256 id)
    {
        id = vault.createStrategy(key, policy, params, curator);
        if (perfFeeBps != 0) autopilot.setPerfFee(id, perfFeeBps);
    }

    function _send(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
