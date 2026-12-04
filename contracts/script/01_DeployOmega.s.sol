// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {FixedPointMathLib} from "solmate/src/utils/FixedPointMathLib.sol";

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";
import {AddressConstants} from "hookmate/constants/AddressConstants.sol";
import {V4PoolManagerDeployer} from "hookmate/artifacts/V4PoolManager.sol";

import {OmegaScript} from "./base/OmegaScript.sol";
import {CuratorHook} from "../src/CuratorHook.sol";
import {CuratorAutopilot} from "../src/CuratorAutopilot.sol";
import {StaticWidthPolicy} from "../src/policies/StaticWidthPolicy.sol";
import {FullRangePolicy} from "../src/policies/FullRangePolicy.sol";
import {VolatilityPolicy} from "../src/policies/VolatilityPolicy.sol";
import {DemoSwapper} from "../src/demo/DemoSwapper.sol";

/// @notice Deploys the whole OmegaFI demo in one run and seeds it so the app has real numbers:
///   1. mWETH (18 dec) and mUSDC (6 dec) test tokens; `mint` is public, so they double as a faucet
///   2. CuratorHook at a mined address (CREATE2), CuratorAutopilot, the three range policies, DemoSwapper
///   3. Pool A (0.30%, spacing 60) and pool B (0.05%, spacing 10), both mWETH/mUSDC at ETH_PRICE
///   4. Strategies matching the app: Wide + Tight on A, Adaptive + AI Pilot on B
///   5. Seed deposits, the first scorecard checkpoint, then swap volume so fees start accruing
/// With --broadcast it writes deployments/<chainId>.json, which `pnpm sync:contracts` copies into packages/shared.
///
/// Env (all optional): AI_SIGNER (default: deployer), CHECKPOINT_INTERVAL (default 3600),
/// UPGRADE_DELAY (seconds a policy change or a new signer waits; default 172800 = 2 days, use e.g. 300 for a demo),
/// ETH_PRICE_USDC (default 3412580000 = $3,412.58 with 6 decimals), CHURN_ROUNDS (default 4)
contract DeployOmega is OmegaScript {
    struct Deployed {
        IPoolManager poolManager;
        MockERC20 weth;
        MockERC20 usdc;
        CuratorHook hook;
        CuratorAutopilot autopilot;
        StaticWidthPolicy staticPolicy;
        FullRangePolicy fullRange;
        VolatilityPolicy volPolicy;
        DemoSwapper swapper;
        PoolKey keyA;
        PoolKey keyB;
        uint256 wide;
        uint256 tight;
        uint256 adaptive;
        uint256 aiPilot;
        address deployer;
        address aiSigner;
        uint256 startBlock;
    }

    function run() external returns (Deployed memory d) {
        d.startBlock = block.number;
        uint32 checkpointInterval = uint32(vm.envOr("CHECKPOINT_INTERVAL", uint256(1 hours)));
        uint32 upgradeDelay = uint32(vm.envOr("UPGRADE_DELAY", uint256(2 days)));
        uint256 ethPrice = vm.envOr("ETH_PRICE_USDC", uint256(3412_580000));
        uint256 rounds = vm.envOr("CHURN_ROUNDS", uint256(4));

        vm.startBroadcast();
        d.deployer = _broadcaster();
        d.aiSigner = vm.envOr("AI_SIGNER", d.deployer);

        // ---- core: local anvil gets its own PoolManager, testnets use the canonical one
        d.poolManager = block.chainid == 31337
            ? IPoolManager(V4PoolManagerDeployer.deploy(d.deployer))
            : IPoolManager(AddressConstants.getPoolManagerAddress(block.chainid));

        d.weth = new MockERC20("Mock Wrapped Ether", "mWETH", 18);
        d.usdc = new MockERC20("Mock USD Coin", "mUSDC", 6);

        d.hook = _deployHook(d.poolManager, d.deployer);
        d.autopilot = new CuratorAutopilot(d.hook, checkpointInterval, upgradeDelay);
        d.hook.setAutopilot(address(d.autopilot));
        d.staticPolicy = new StaticWidthPolicy();
        d.fullRange = new FullRangePolicy();
        d.volPolicy = new VolatilityPolicy();
        // curators may only upgrade a strategy to a policy the owner has approved
        d.autopilot.setPolicyAllowed(d.staticPolicy, true);
        d.autopilot.setPolicyAllowed(d.fullRange, true);
        d.autopilot.setPolicyAllowed(d.volPolicy, true);
        d.swapper = new DemoSwapper(d.poolManager);

        // ---- pools
        (Currency c0, Currency c1) = address(d.weth) < address(d.usdc)
            ? (Currency.wrap(address(d.weth)), Currency.wrap(address(d.usdc)))
            : (Currency.wrap(address(d.usdc)), Currency.wrap(address(d.weth)));
        d.keyA = PoolKey(c0, c1, 3000, 60, IHooks(address(d.hook)));
        d.keyB = PoolKey(c0, c1, 500, 10, IHooks(address(d.hook)));
        uint160 sqrtP = _sqrtPriceX96(Currency.unwrap(c0) == address(d.weth), ethPrice);
        d.poolManager.initialize(d.keyA, sqrtP);
        d.poolManager.initialize(d.keyB, sqrtP);

        // ---- strategies (the app's four cards)
        d.wide = d.hook.createStrategy(d.keyA, d.staticPolicy, abi.encode(int24(3000)), d.deployer);
        d.tight = d.hook.createStrategy(d.keyA, d.staticPolicy, abi.encode(int24(600)), d.deployer);
        d.adaptive =
            d.hook.createStrategy(d.keyB, d.volPolicy, abi.encode(uint32(3), int24(600), int24(4000)), d.deployer);
        d.aiPilot = d.hook.createStrategy(d.keyB, d.staticPolicy, abi.encode(int24(400)), d.deployer);
        // must happen before the first deposit: once a strategy holds funds, a new signer waits out UPGRADE_DELAY
        d.autopilot.setSigner(d.aiPilot, d.aiSigner);

        // ---- seed liquidity (USD sizes roughly match the app's demo TVLs)
        d.weth.mint(d.deployer, 1_000 ether);
        d.usdc.mint(d.deployer, 4_000_000e6);
        _approve(address(d.weth), address(d.hook));
        _approve(address(d.usdc), address(d.hook));
        _approve(address(d.weth), address(d.swapper));
        _approve(address(d.usdc), address(d.swapper));
        _seed(d, d.wide, 206_000, ethPrice);
        _seed(d, d.tight, 134_000, ethPrice);
        _seed(d, d.adaptive, 175_000, ethPrice);
        _seed(d, d.aiPilot, 95_000, ethPrice);

        // ---- first scorecard snapshot, then volume so fees accrue against it
        d.autopilot.checkpointAll();
        _churn(d.swapper, d.keyA, address(d.weth), rounds, 8 ether);
        _churn(d.swapper, d.keyB, address(d.weth), rounds, 6 ether);
        vm.stopBroadcast();

        _log(d);
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) _write(d);
    }

    // ---------------------------------------------------------------- helpers

    function _deployHook(IPoolManager pm, address owner) internal returns (CuratorHook hook) {
        uint160 flags = uint160(Hooks.AFTER_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.AFTER_SWAP_FLAG);
        bytes memory args = abi.encode(pm, owner);
        (address expected, bytes32 salt) = HookMiner.find(CREATE2_FACTORY, flags, type(CuratorHook).creationCode, args);
        hook = new CuratorHook{salt: salt}(pm, owner);
        require(address(hook) == expected, "DeployOmega: hook address mismatch");
    }

    /// @dev Deposit ~`usdPerSide` dollars of each token; the strategy takes what fits its range.
    function _seed(Deployed memory d, uint256 id, uint256 usdPerSide, uint256 ethPrice) internal {
        uint256 usdc = usdPerSide * 1e6;
        uint256 weth = FullMath.mulDiv(usdc, 1e18, ethPrice);
        (uint256 a0, uint256 a1) = address(d.weth) < address(d.usdc) ? (weth, usdc) : (usdc, weth);
        d.hook.deposit(id, a0, a1, 0);
    }

    /// @dev sqrt(amount1 / amount0) in Q64.96, for 1 mWETH = `ethPrice` mUSDC (6 decimals).
    function _sqrtPriceX96(bool wethIs0, uint256 ethPrice) internal pure returns (uint160) {
        (uint256 a0, uint256 a1) = wethIs0 ? (uint256(1e18), ethPrice) : (ethPrice, uint256(1e18));
        return uint160(FixedPointMathLib.sqrt(FullMath.mulDiv(a1, 1 << 192, a0)));
    }

    function _log(Deployed memory d) internal pure {
        console2.log("PoolManager      ", address(d.poolManager));
        console2.log("CuratorHook      ", address(d.hook));
        console2.log("CuratorAutopilot ", address(d.autopilot));
        console2.log("DemoSwapper      ", address(d.swapper));
        console2.log("mWETH            ", address(d.weth));
        console2.log("mUSDC            ", address(d.usdc));
        console2.log("strategies: wide / tight / adaptive / aiPilot", d.wide, d.tight, d.adaptive);
        console2.log("                                      aiPilot", d.aiPilot);
    }

    function _write(Deployed memory d) internal {
        string memory o = "omega";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeUint(o, "startBlock", d.startBlock);
        vm.serializeAddress(o, "deployer", d.deployer);
        vm.serializeAddress(o, "aiSigner", d.aiSigner);
        vm.serializeAddress(o, "poolManager", address(d.poolManager));
        vm.serializeAddress(o, "hook", address(d.hook));
        vm.serializeAddress(o, "autopilot", address(d.autopilot));
        vm.serializeAddress(o, "swapper", address(d.swapper));
        vm.serializeAddress(o, "staticWidthPolicy", address(d.staticPolicy));
        vm.serializeAddress(o, "fullRangePolicy", address(d.fullRange));
        vm.serializeAddress(o, "volatilityPolicy", address(d.volPolicy));
        vm.serializeAddress(o, "mWETH", address(d.weth));
        vm.serializeAddress(o, "mUSDC", address(d.usdc));
        vm.serializeAddress(o, "currency0", Currency.unwrap(d.keyA.currency0));
        vm.serializeAddress(o, "currency1", Currency.unwrap(d.keyA.currency1));
        vm.serializeString(o, "poolA", _pool(d.keyA, "poolA"));
        vm.serializeString(o, "poolB", _pool(d.keyB, "poolB"));

        string memory s = "strategies";
        vm.serializeUint(s, "wide", d.wide);
        vm.serializeUint(s, "tight", d.tight);
        vm.serializeUint(s, "adaptive", d.adaptive);
        string memory strategies = vm.serializeUint(s, "aiPilot", d.aiPilot);
        string memory json = vm.serializeString(o, "strategies", strategies);

        vm.createDir(DEPLOYMENTS_DIR, true); // a fresh checkout has no deployments/ folder yet
        vm.writeJson(json, _deploymentPath());
        console2.log("wrote", _deploymentPath());
    }

    function _pool(PoolKey memory key, string memory label) internal returns (string memory) {
        vm.serializeUint(label, "fee", key.fee);
        vm.serializeInt(label, "tickSpacing", key.tickSpacing);
        return vm.serializeBytes32(label, "poolId", PoolId.unwrap(key.toId()));
    }
}
