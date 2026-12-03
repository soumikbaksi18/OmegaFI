import { createClient, http } from "viem";
import { foundry, unichainSepolia } from "viem/chains";
import { createConfig } from "wagmi";
import { injected } from "wagmi/connectors";
import { getDeployment, UNICHAIN_SEPOLIA } from "@omegafi/shared";

/**
 * Target chain. Unichain Sepolia (1301) by default; set NEXT_PUBLIC_CHAIN_ID=31337 to run against a local anvil
 * after `pnpm deploy:local`. Optional NEXT_PUBLIC_RPC_URL overrides the public RPC.
 */
const requested = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? UNICHAIN_SEPOLIA.id);
export const chain = requested === foundry.id ? foundry : unichainSepolia;
export const CHAIN_ID = chain.id;
export const deployment = getDeployment(CHAIN_ID);
const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL || undefined;

export const explorer = chain.id === unichainSepolia.id ? UNICHAIN_SEPOLIA.explorer : undefined;
export const txUrl = (hash: string) => (explorer && hash.length === 66 ? `${explorer}/tx/${hash}` : undefined);

export const wagmiConfig = createConfig({
  chains: [chain],
  connectors: [injected()],
  ssr: true,
  // Unichain Sepolia has Multicall3: batch the app's ~60 reads per refresh into a few calls. Anvil does not.
  client: ({ chain: c }) =>
    createClient({
      chain: c,
      transport: http(c.id === CHAIN_ID ? rpcUrl : undefined),
      batch: c.contracts?.multicall3 ? { multicall: true } : undefined,
    }),
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
