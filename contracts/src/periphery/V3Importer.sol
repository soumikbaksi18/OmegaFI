// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {OmegaVault} from "../OmegaVault.sol";
import {OmegaTypes} from "../OmegaTypes.sol";

/// @notice The parts of Uniswap v3's NonfungiblePositionManager the importer uses.
interface IV3PositionManager {
    struct DecreaseLiquidityParams {
        uint256 tokenId;
        uint128 liquidity;
        uint256 amount0Min;
        uint256 amount1Min;
        uint256 deadline;
    }

    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    function ownerOf(uint256 tokenId) external view returns (address);

    function positions(uint256 tokenId)
        external
        view
        returns (
            uint96 nonce,
            address operator,
            address token0,
            address token1,
            uint24 fee,
            int24 tickLower,
            int24 tickUpper,
            uint128 liquidity,
            uint256 feeGrowthInside0LastX128,
            uint256 feeGrowthInside1LastX128,
            uint128 tokensOwed0,
            uint128 tokensOwed1
        );

    function decreaseLiquidity(DecreaseLiquidityParams calldata params)
        external
        payable
        returns (uint256 amount0, uint256 amount1);

    function collect(CollectParams calldata params) external payable returns (uint256 amount0, uint256 amount1);
}

/// @title V3Importer
/// @notice Brings a Uniswap v3 position into an OmegaFI strategy in one transaction.
/// The owner approves this contract for the position NFT (approve or setApprovalForAll) and calls `importV3`.
/// The importer empties the position (liquidity and uncollected fees), deposits what the strategy can take in its
/// current token mix, sends the strategy shares to the owner and refunds the rest. The NFT never leaves the owner.
/// This is not zero-transfer: v3 lives outside the v4 PoolManager, so the tokens really do move once.
/// The importer holds nothing between calls and has no privileges in OmegaFI.
contract V3Importer {
    using SafeERC20 for IERC20;

    IV3PositionManager public immutable positionManager;
    OmegaVault public immutable vault;

    event Imported(
        address indexed owner,
        uint256 indexed tokenId,
        uint256 indexed strategyId,
        uint256 shares,
        uint256 deposited0,
        uint256 deposited1,
        uint256 refunded0,
        uint256 refunded1
    );

    error NotPositionOwner();
    error PairMismatch();
    error EmptyPosition();

    constructor(IV3PositionManager _positionManager, OmegaVault _vault) {
        positionManager = _positionManager;
        vault = _vault;
    }

    /// @param tokenId the v3 position; the caller must own it and have approved this contract for it
    /// @param strategyId the OmegaFI strategy to deposit into; must be for the same token pair
    /// @param amount0Min minimum token0 the v3 position must return (liquidity only, as in v3's own check)
    /// @param amount1Min minimum token1 the v3 position must return
    /// @param minShares minimum strategy shares to receive
    function importV3(
        uint256 tokenId,
        uint256 strategyId,
        uint256 amount0Min,
        uint256 amount1Min,
        uint256 minShares,
        uint256 deadline
    ) external returns (uint256 shares, uint256 refund0, uint256 refund1) {
        if (positionManager.ownerOf(tokenId) != msg.sender) revert NotPositionOwner();
        (,, address token0, address token1,,,, uint128 liquidity,,,,) = positionManager.positions(tokenId);
        OmegaTypes.Strategy memory s = vault.getStrategy(strategyId);
        if (token0 != Currency.unwrap(s.key.currency0) || token1 != Currency.unwrap(s.key.currency1)) {
            revert PairMismatch();
        }

        if (liquidity > 0) {
            positionManager.decreaseLiquidity(
                IV3PositionManager.DecreaseLiquidityParams(tokenId, liquidity, amount0Min, amount1Min, deadline)
            );
        }
        // everything the position owes: the liquidity just removed plus uncollected fees
        (uint256 got0, uint256 got1) = positionManager.collect(
            IV3PositionManager.CollectParams(tokenId, address(this), type(uint128).max, type(uint128).max)
        );
        if (got0 == 0 && got1 == 0) revert EmptyPosition();

        IERC20(token0).forceApprove(address(vault), got0);
        IERC20(token1).forceApprove(address(vault), got1);
        uint256 used0;
        uint256 used1;
        (shares, used0, used1) = vault.deposit(strategyId, got0, got1, minShares);
        IERC20(token0).forceApprove(address(vault), 0);
        IERC20(token1).forceApprove(address(vault), 0);

        vault.transfer(msg.sender, strategyId, shares);
        refund0 = got0 - used0;
        refund1 = got1 - used1;
        if (refund0 > 0) IERC20(token0).safeTransfer(msg.sender, refund0);
        if (refund1 > 0) IERC20(token1).safeTransfer(msg.sender, refund1);

        emit Imported(msg.sender, tokenId, strategyId, shares, used0, used1, refund0, refund1);
    }
}
