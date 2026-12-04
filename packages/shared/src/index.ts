import { deployments } from "./deployments";
import type { Address, Deployment } from "./types";

export * from "./abis";
export * from "./types";
export { deployments };

export const UNICHAIN_SEPOLIA = {
  id: 1301,
  name: "Unichain Sepolia",
  rpcUrl: "https://sepolia.unichain.org",
  explorer: "https://unichain-sepolia.blockscout.com",
} as const;

export const LOCAL_ANVIL = { id: 31337, name: "Anvil", rpcUrl: "http://127.0.0.1:8545", explorer: "" } as const;

/** Default chain for the app and backend. */
export const DEFAULT_CHAIN_ID = UNICHAIN_SEPOLIA.id;

export const TOKENS = {
  mWETH: { symbol: "mWETH", decimals: 18 },
  mUSDC: { symbol: "mUSDC", decimals: 6 },
} as const;

/** The app's strategy slugs, mapped to the keys of Deployment.strategies. */
export const STRATEGY_SLUGS = {
  wide: "wide",
  tight: "tight",
  adaptive: "adaptive",
  "ai-pilot": "aiPilot",
  "volume-seeker": "seeker",
} as const satisfies Record<string, keyof Deployment["strategies"]>;

export function getDeployment(chainId: number = DEFAULT_CHAIN_ID): Deployment | undefined {
  return deployments[chainId];
}

export function explorerAddressUrl(address: Address, chainId: number = DEFAULT_CHAIN_ID): string | undefined {
  return chainId === UNICHAIN_SEPOLIA.id ? `${UNICHAIN_SEPOLIA.explorer}/address/${address}` : undefined;
}

export function explorerTxUrl(hash: string, chainId: number = DEFAULT_CHAIN_ID): string | undefined {
  return chainId === UNICHAIN_SEPOLIA.id ? `${UNICHAIN_SEPOLIA.explorer}/tx/${hash}` : undefined;
}
