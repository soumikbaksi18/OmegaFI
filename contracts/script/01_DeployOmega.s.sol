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
import {OmegaVault} from "../src/OmegaVault.sol";
import {OmegaLens} from "../src/OmegaLens.sol";
import {ManagerRegistry} from "../src/ManagerRegistry.sol";
import {CuratorAutopilot} from "../src/CuratorAutopilot.sol";
import {StaticWidthPolicy} from "../src/policies/StaticWidthPolicy.sol";
import {FullRangePolicy} from "../src/policies/FullRangePolicy.sol";
import {VolatilityPolicy} from "../src/policies/VolatilityPolicy.sol";
import {VolumeSeekerPolicy} from "../src/policies/VolumeSeekerPolicy.sol";
import {V3Importer, IV3PositionManager} from "../src/periphery/V3Importer.sol";
import {DemoSwapper} from "../src/demo/DemoSwapper.sol";

/// @notice Deploys the whole OmegaFI demo in one run and seeds it so the app has real numbers:
///   1. mWETH (18 dec) and mUSDC (6 dec) test tokens; `mint` is public, so they double as a faucet
///   2. CuratorHook at a mined address (CREATE2), OmegaVault, CuratorAutopilot, OmegaLens, the three range
///      policies, DemoSwapper
///   3. Pool A (0.30%, spacing 60) and pool B (0.05%, spacing 10), both mWETH/mUSDC at ETH_PRICE
///   4. Strategies matching the app: Wide + Tight on A, Adaptive + AI Pilot on B
///   5. Seed deposits, the first scorecard checkpoint, then swap volume so fees start accruing
/// With --broadcast it writes deployments/<chainId>.json, which `pnpm sync:contracts` copies into packages/shared.
///
/// Env (all optional): AI_SIGNER (default: deployer), CHECKPOINT_INTERVAL (default 3600),
/// ETH_PRICE_USDC (default 3412580000 = $3,412.58 with 6 decimals), CHURN_ROUNDS (default 4)
contract DeployOmega is OmegaScript {
    struct Deployed {
        IPoolManager poolManager;
        MockERC20 weth;
        MockERC20 usdc;
        CuratorHook hook;
        OmegaVault vault;
        CuratorAutopilot autopilot;
        OmegaLens lens;
        ManagerRegistry registry;
        StaticWidthPolicy staticPolicy;
        FullRangePolicy fullRange;
        VolatilityPolicy volPolicy;
        VolumeSeekerPolicy seekerPolicy;
        V3Importer v3Importer; // only when V3_POSITION_MANAGER is set
        DemoSwapper swapper;
        PoolKey keyA;
        PoolKey keyB;
        uint256 wide;
        uint256 tight;
        uint256 adaptive;
        uint256 aiPilot;
        uint256 seeker;
        address deployer;
        address aiSigner;
        uint256 startBlock;
    }

    function run() external returns (Deployed memory d) {
        d.startBlock = block.number;
        uint32 checkpointInterval = uint32(vm.envOr("CHECKPOINT_INTERVAL", uint256(1 hours)));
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
        d.vault = new OmegaVault(d.poolManager, d.hook, d.deployer);
        d.hook.setVault(address(d.vault));
        d.autopilot = new CuratorAutopilot(d.vault, checkpointInterval);
        d.vault.setAutopilot(address(d.autopilot));
        d.lens = new OmegaLens(d.autopilot);
        // the registry owns the vault from here on: strategies are listed through it
        d.registry = new ManagerRegistry(d.autopilot, d.deployer, uint128(vm.envOr("MANAGER_BOND_WEI", uint256(0.05 ether))));
        d.vault.transferOwnership(address(d.registry));
        d.staticPolicy = new StaticWidthPolicy();
        d.fullRange = new FullRangePolicy();
        d.volPolicy = new VolatilityPolicy();
        d.seekerPolicy = new VolumeSeekerPolicy(d.hook);
        // The v3 importer needs Uniswap v3's NonfungiblePositionManager on this chain. Its address is not built
        // in: set V3_POSITION_MANAGER (from Uniswap's deployment docs) to deploy the importer.
        address v3 = vm.envOr("V3_POSITION_MANAGER", address(0));
        if (v3 != address(0)) d.v3Importer = new V3Importer(IV3PositionManager(v3), d.vault);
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
        d.registry.setPoolAllowed(d.keyA, true);
        d.registry.setPoolAllowed(d.keyB, true);
        d.registry.setPermissionless(true);
        // house strategies: no bond. Wide and Tight charge nothing; Adaptive and AI Pilot take 10% of new alpha.
        d.wide = d.registry.list(d.keyA, d.staticPolicy, abi.encode(int24(3000)), d.deployer, 0);
        d.tight = d.registry.list(d.keyA, d.staticPolicy, abi.encode(int24(600)), d.deployer, 0);
        d.adaptive =
            d.registry.list(d.keyB, d.volPolicy, abi.encode(uint32(3), int24(600), int24(4000)), d.deployer, 1000);
        d.aiPilot = d.registry.list(d.keyB, d.staticPolicy, abi.encode(int24(400)), d.deployer, 1000);
        d.autopilot.setSigner(d.aiPilot, d.aiSigner);
        // AI Pilot may place up to 20% in another strategy of the pair, for at most 3 days, with a 3% stop
        d.vault.setSleeveTerms(d.aiPilot, 2000, 3 days, 300);
        // Volume Seeker: a 10-band (600-tick) range on pool A, placed where volume per unit of liquidity is highest
        d.seeker = d.registry.list(d.keyA, d.seekerPolicy, abi.encode(d.keyA.toId(), uint16(10)), d.deployer, 1000);
        // the rule contracts outside managers may list with
        d.registry.setPolicyAllowed(address(d.staticPolicy), true);
        d.registry.setPolicyAllowed(address(d.volPolicy), true);
        d.registry.setPolicyAllowed(address(d.seekerPolicy), true);

        // ---- seed liquidity (USD sizes roughly match the app's demo TVLs)
        d.weth.mint(d.deployer, 1_000 ether);
        d.usdc.mint(d.deployer, 4_000_000e6);
        _approve(address(d.weth), address(d.vault));
        _approve(address(d.usdc), address(d.vault));
        _approve(address(d.weth), address(d.swapper));
        _approve(address(d.usdc), address(d.swapper));
        _seed(d, d.wide, 206_000, ethPrice);
        _seed(d, d.tight, 134_000, ethPrice);
        _seed(d, d.adaptive, 175_000, ethPrice);
        _seed(d, d.aiPilot, 95_000, ethPrice);
        _seed(d, d.seeker, 60_000, ethPrice);

        // ---- first scorecard snapshot, then volume so fees accrue against it
        d.autopilot.checkpoint();
        _churn(d.swapper, d.keyA, address(d.weth), rounds, 8 ether);
        _churn(d.swapper, d.keyB, address(d.weth), rounds, 6 ether);
        vm.stopBroadcast();

        _log(d);
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) _write(d);
    }

    // ---------------------------------------------------------------- helpers

    function _deployHook(IPoolManager pm, address owner) internal returns (CuratorHook hook) {
        uint160 flags = uint160(
            Hooks.AFTER_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.AFTER_SWAP_FLAG
                | Hooks.BEFORE_DONATE_FLAG
        );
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
        d.vault.deposit(id, a0, a1, 0);
    }

    /// @dev sqrt(amount1 / amount0) in Q64.96, for 1 mWETH = `ethPrice` mUSDC (6 decimals).
    function _sqrtPriceX96(bool wethIs0, uint256 ethPrice) internal pure returns (uint160) {
        (uint256 a0, uint256 a1) = wethIs0 ? (uint256(1e18), ethPrice) : (ethPrice, uint256(1e18));
        return uint160(FixedPointMathLib.sqrt(FullMath.mulDiv(a1, 1 << 192, a0)));
    }

    function _log(Deployed memory d) internal pure {
        console2.log("PoolManager      ", address(d.poolManager));
        console2.log("CuratorHook      ", address(d.hook));
        console2.log("OmegaVault       ", address(d.vault));
        console2.log("CuratorAutopilot ", address(d.autopilot));
        console2.log("OmegaLens        ", address(d.lens));
        console2.log("ManagerRegistry  ", address(d.registry));
        console2.log("DemoSwapper      ", address(d.swapper));
        console2.log("mWETH            ", address(d.weth));
        console2.log("mUSDC            ", address(d.usdc));
        console2.log("VolumeSeekerPolicy", address(d.seekerPolicy));
        console2.log("V3Importer       ", address(d.v3Importer));
        console2.log("Volume Seeker strategy id", d.seeker);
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
        vm.serializeAddress(o, "vault", address(d.vault));
        vm.serializeAddress(o, "autopilot", address(d.autopilot));
        vm.serializeAddress(o, "lens", address(d.lens));
        vm.serializeAddress(o, "registry", address(d.registry));
        vm.serializeAddress(o, "swapper", address(d.swapper));
        vm.serializeAddress(o, "staticWidthPolicy", address(d.staticPolicy));
        vm.serializeAddress(o, "fullRangePolicy", address(d.fullRange));
        vm.serializeAddress(o, "volatilityPolicy", address(d.volPolicy));
        vm.serializeAddress(o, "volumeSeekerPolicy", address(d.seekerPolicy));
        vm.serializeAddress(o, "v3Importer", address(d.v3Importer));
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
        vm.serializeUint(s, "seeker", d.seeker);
        string memory strategies = vm.serializeUint(s, "aiPilot", d.aiPilot);
        string memory json = vm.serializeString(o, "strategies", strategies);

        vm.createDir(DEPLOYMENTS_DIR, true); // first deploy: the folder may not exist yet
        vm.writeJson(json, _deploymentPath());
        console2.log("wrote", _deploymentPath());
    }

    function _pool(PoolKey memory key, string memory label) internal returns (string memory) {
        vm.serializeUint(label, "fee", key.fee);
        vm.serializeInt(label, "tickSpacing", key.tickSpacing);
        return vm.serializeBytes32(label, "poolId", PoolId.unwrap(key.toId()));
    }
}
