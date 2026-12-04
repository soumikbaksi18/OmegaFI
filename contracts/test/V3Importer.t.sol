// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";

import {BaseTest} from "./utils/BaseTest.sol";
import {CuratorHook} from "../src/CuratorHook.sol";
import {OmegaVault} from "../src/OmegaVault.sol";
import {OmegaTypes} from "../src/OmegaTypes.sol";
import {StaticWidthPolicy} from "../src/policies/StaticWidthPolicy.sol";
import {V3Importer, IV3PositionManager} from "../src/periphery/V3Importer.sol";

/// A stand-in for Uniswap v3's NonfungiblePositionManager with the same interface and authorisation rules for
/// the calls the importer makes. It does not model v3 pricing: a position simply holds fixed token amounts.
contract MockV3PositionManager {
    struct Position {
        address owner;
        address approved;
        address token0;
        address token1;
        uint128 liquidity;
        uint256 principal0;
        uint256 principal1;
        uint128 owed0; // uncollected fees, then also removed principal
        uint128 owed1;
    }

    mapping(uint256 => Position) internal _p;
    uint256 public nextId = 1;

    function mint(address token0, address token1, uint256 a0, uint256 a1, uint128 fees0, uint128 fees1)
        external
        returns (uint256 id)
    {
        id = nextId++;
        MockERC20(token0).transferFrom(msg.sender, address(this), a0 + fees0);
        MockERC20(token1).transferFrom(msg.sender, address(this), a1 + fees1);
        _p[id] = Position(msg.sender, address(0), token0, token1, 1e18, a0, a1, fees0, fees1);
    }

    function approve(address to, uint256 id) external {
        require(msg.sender == _p[id].owner, "not owner");
        _p[id].approved = to;
    }

    function ownerOf(uint256 id) external view returns (address) {
        return _p[id].owner;
    }

    function positions(uint256 id)
        external
        view
        returns (uint96, address, address, address, uint24, int24, int24, uint128, uint256, uint256, uint128, uint128)
    {
        Position storage p = _p[id];
        return (0, p.approved, p.token0, p.token1, 3000, -600, 600, p.liquidity, 0, 0, p.owed0, p.owed1);
    }

    function decreaseLiquidity(IV3PositionManager.DecreaseLiquidityParams calldata q)
        external
        returns (uint256 a0, uint256 a1)
    {
        Position storage p = _p[q.tokenId];
        require(msg.sender == p.owner || msg.sender == p.approved, "Not approved");
        require(block.timestamp <= q.deadline, "Transaction too old");
        require(q.liquidity == p.liquidity, "partial not modelled");
        (a0, a1) = (p.principal0, p.principal1);
        require(a0 >= q.amount0Min && a1 >= q.amount1Min, "Price slippage check");
        p.liquidity = 0;
        (p.principal0, p.principal1) = (0, 0);
        p.owed0 += uint128(a0);
        p.owed1 += uint128(a1);
    }

    function collect(IV3PositionManager.CollectParams calldata q) external returns (uint256 a0, uint256 a1) {
        Position storage p = _p[q.tokenId];
        require(msg.sender == p.owner || msg.sender == p.approved, "Not approved");
        (a0, a1) = (p.owed0, p.owed1);
        (p.owed0, p.owed1) = (0, 0);
        MockERC20(p.token0).transfer(q.recipient, a0);
        MockERC20(p.token1).transfer(q.recipient, a1);
    }
}

contract V3ImporterTest is BaseTest {
    CuratorHook hook;
    OmegaVault vault;
    V3Importer importer;
    MockV3PositionManager v3;
    Currency currency0;
    Currency currency1;
    uint256 tight;
    address alice = makeAddr("alice");

    function setUp() public {
        deployArtifactsAndLabel();
        (currency0, currency1) = deployCurrencyPair();
        address flags = address(
            uint160(
                Hooks.AFTER_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.AFTER_SWAP_FLAG
                    | Hooks.BEFORE_DONATE_FLAG
            ) ^ (0x4444 << 144)
        );
        deployCodeTo("CuratorHook.sol:CuratorHook", abi.encode(poolManager, address(this)), flags);
        hook = CuratorHook(flags);
        vault = new OmegaVault(poolManager, hook, address(this));
        hook.setVault(address(vault));
        PoolKey memory key = PoolKey(currency0, currency1, 3000, 60, IHooks(hook));
        poolManager.initialize(key, Constants.SQRT_PRICE_1_1);
        tight = vault.createStrategy(key, new StaticWidthPolicy(), abi.encode(int24(600)), address(this));

        v3 = new MockV3PositionManager();
        importer = new V3Importer(IV3PositionManager(address(v3)), vault);

        // someone is already in the strategy, so alice's import has to match its token mix
        _mint(address(this), 1000 ether);
        _token(currency0).approve(address(vault), type(uint256).max);
        _token(currency1).approve(address(vault), type(uint256).max);
        vault.deposit(tight, 100 ether, 100 ether, 0);
    }

    function _token(Currency c) internal pure returns (MockERC20) {
        return MockERC20(Currency.unwrap(c));
    }

    function _mint(address who, uint256 amount) internal {
        _token(currency0).mint(who, amount);
        _token(currency1).mint(who, amount);
    }

    /// alice's v3 position: 10 + 4 of principal, plus 1 + 0.5 of uncollected fees
    function _aliceV3Position() internal returns (uint256 id) {
        _mint(alice, 100 ether);
        vm.startPrank(alice);
        _token(currency0).approve(address(v3), type(uint256).max);
        _token(currency1).approve(address(v3), type(uint256).max);
        id = v3.mint(Currency.unwrap(currency0), Currency.unwrap(currency1), 10 ether, 4 ether, 1 ether, 0.5 ether);
        vm.stopPrank();
    }

    function test_importMovesPositionAndRefundsTheRest() public {
        uint256 id = _aliceV3Position();
        uint256 b0 = _token(currency0).balanceOf(alice);
        uint256 b1 = _token(currency1).balanceOf(alice);

        vm.startPrank(alice);
        v3.approve(address(importer), id);
        (uint256 shares, uint256 refund0, uint256 refund1) =
            importer.importV3(id, tight, 10 ether, 4 ether, 1, block.timestamp);
        vm.stopPrank();

        assertGt(shares, 0);
        assertEq(vault.balanceOf(alice, tight), shares, "shares go to the position's owner");
        assertEq(vault.balanceOf(address(importer), tight), 0);
        assertEq(v3.ownerOf(id), alice, "the NFT never left her");
        // she had 11 token0 and 4.5 token1; the strategy is ~50/50, so token1 is the limit and token0 is refunded
        assertEq(refund1 < 0.01 ether, true);
        assertApproxEqAbs(refund0, 6.5 ether, 0.6 ether);
        assertEq(_token(currency0).balanceOf(alice), b0 + refund0);
        assertEq(_token(currency1).balanceOf(alice), b1 + refund1);
        // nothing is left behind in the importer, and it keeps no allowance
        assertEq(_token(currency0).balanceOf(address(importer)), 0);
        assertEq(_token(currency1).balanceOf(address(importer)), 0);
        assertEq(_token(currency0).allowance(address(importer), address(vault)), 0);
    }

    function test_onlyTheOwnerCanImport() public {
        uint256 id = _aliceV3Position();
        vm.prank(alice);
        v3.approve(address(importer), id);
        vm.expectRevert(V3Importer.NotPositionOwner.selector);
        importer.importV3(id, tight, 0, 0, 1, block.timestamp); // a stranger, even with alice's approval in place
    }

    function test_needsTheOwnersApproval() public {
        uint256 id = _aliceV3Position();
        vm.prank(alice);
        vm.expectRevert("Not approved");
        importer.importV3(id, tight, 0, 0, 1, block.timestamp);
    }

    function test_rejectsAnotherPair() public {
        MockERC20 other = new MockERC20("Other", "OTH", 18);
        other.mint(alice, 10 ether);
        _mint(alice, 10 ether);
        vm.startPrank(alice);
        other.approve(address(v3), type(uint256).max);
        _token(currency1).approve(address(v3), type(uint256).max);
        uint256 id = v3.mint(address(other), Currency.unwrap(currency1), 1 ether, 1 ether, 0, 0);
        v3.approve(address(importer), id);
        vm.expectRevert(V3Importer.PairMismatch.selector);
        importer.importV3(id, tight, 0, 0, 1, block.timestamp);
        vm.stopPrank();
    }

    function test_slippageLimitsAreEnforced() public {
        uint256 id = _aliceV3Position();
        vm.startPrank(alice);
        v3.approve(address(importer), id);
        vm.expectRevert("Price slippage check");
        importer.importV3(id, tight, 11 ether, 4 ether, 1, block.timestamp);
        vm.expectRevert(OmegaTypes.Slippage.selector);
        importer.importV3(id, tight, 10 ether, 4 ether, type(uint256).max, block.timestamp);
        vm.stopPrank();
    }
}
