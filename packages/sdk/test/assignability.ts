// Not a runtime test: `pnpm typecheck` compiles this file. It pins down that real viem clients, for chains with
// and without custom formatters (OP-stack, Celo), can be passed to createOmegaClient without a cast.
import { createPublicClient, createWalletClient, http, type Address, type PublicClient, type WalletClient } from "viem";
import { celo, foundry, mainnet, unichainSepolia } from "viem/chains";

import { createOmegaClient, type OmegaClient } from "../src";

const zero: Address = "0x0000000000000000000000000000000000000000";
const deployment = { hook: zero, vault: zero, autopilot: zero, lens: zero };
declare const anyPublic: PublicClient;
declare const anyWallet: WalletClient;

export function assignable(): OmegaClient[] {
  return [
    createOmegaClient({
      publicClient: createPublicClient({ chain: foundry, transport: http() }),
      walletClient: createWalletClient({ chain: foundry, transport: http(), account: zero }),
      deployment,
    }),
    createOmegaClient({
      publicClient: createPublicClient({ chain: unichainSepolia, transport: http() }),
      walletClient: createWalletClient({ chain: unichainSepolia, transport: http(), account: zero }),
      deployment,
    }),
    createOmegaClient({
      publicClient: createPublicClient({ chain: celo, transport: http() }),
      walletClient: createWalletClient({ chain: celo, transport: http() }),
      deployment,
    }),
    createOmegaClient({ publicClient: createPublicClient({ chain: mainnet, transport: http() }), deployment }),
    createOmegaClient({
      publicClient: createPublicClient({ transport: http() }),
      walletClient: createWalletClient({ transport: http() }),
      deployment,
    }),
    createOmegaClient({ publicClient: anyPublic, walletClient: anyWallet, deployment }),
  ];
}
