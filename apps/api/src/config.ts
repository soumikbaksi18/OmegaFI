import { isAddress, type Address, type Hex } from "viem";
import { DEFAULT_CHAIN_ID, getDeployment, LOCAL_ANVIL, UNICHAIN_SEPOLIA } from "@omegafi/shared";
import type { OmegaAddresses } from "@omegafi/sdk";

export type Config = {
  rpcUrl: string;
  chainId: number;
  host: string;
  port: number;
  addresses: OmegaAddresses;
  /** Undefined: the relayer and the keeper are off, and the API is read-only plus webhooks. */
  relayerPrivateKey?: Hex;
  /** Accepted signals per strategy per window. */
  relayRateLimit: number;
  relayRateWindowSec: number;
  /** Requests per IP per minute on the POST endpoints. */
  ipRateLimit: number;
  trustProxy: boolean;
  keeper: boolean;
  keeperIntervalSec: number;
  keeperIncludeSignalStrategies: boolean;
  allowLocalWebhooks: boolean;
  webhooksFile?: string;
  maxWebhooks: number;
  /** When set, the /webhooks endpoints need `Authorization: Bearer <key>`. */
  apiKey?: string;
  corsOrigin: string;
  cacheTtlMs: number;
  pollingIntervalMs?: number;
};

type Env = Record<string, string | undefined>;

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer in [${min}, ${max}]`);
  return n;
}

const flag = (env: Env, name: string): boolean => env[name] === "1" || env[name] === "true";

function address(env: Env, name: string, fallback: Address | undefined): Address {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    if (!fallback) {
      throw new Error(`${name} is not set and @omegafi/shared has no deployment for this chain: set all four *_ADDRESS variables`);
    }
    return fallback;
  }
  if (!isAddress(raw)) throw new Error(`${name} is not a valid address`);
  return raw;
}

/** Read the configuration from the environment. Error messages never contain the value of a secret. */
export function loadConfig(env: Env = process.env): Config {
  const chainId = int(env, "CHAIN_ID", DEFAULT_CHAIN_ID, 1, Number.MAX_SAFE_INTEGER);
  const defaultRpc =
    chainId === UNICHAIN_SEPOLIA.id ? UNICHAIN_SEPOLIA.rpcUrl : chainId === LOCAL_ANVIL.id ? LOCAL_ANVIL.rpcUrl : undefined;
  const rpcUrl = env.RPC_URL || defaultRpc;
  if (!rpcUrl) throw new Error("RPC_URL is required for this CHAIN_ID");

  const dep = getDeployment(chainId);
  const addresses: OmegaAddresses = {
    vault: address(env, "VAULT_ADDRESS", dep?.vault),
    hook: address(env, "HOOK_ADDRESS", dep?.hook),
    autopilot: address(env, "AUTOPILOT_ADDRESS", dep?.autopilot),
    lens: address(env, "LENS_ADDRESS", dep?.lens),
  };

  const key = env.RELAYER_PRIVATE_KEY;
  if (key !== undefined && key !== "" && !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error("RELAYER_PRIVATE_KEY must be 0x followed by 64 hex characters");
  }
  const relayerPrivateKey = key ? (key as Hex) : undefined;
  const keeper = flag(env, "KEEPER");
  if (keeper && !relayerPrivateKey) throw new Error("KEEPER=1 needs RELAYER_PRIVATE_KEY: the keeper sends transactions");

  const pollingIntervalMs = int(env, "POLLING_INTERVAL_MS", 0, 0, 3_600_000);
  return {
    rpcUrl,
    chainId,
    host: env.HOST || "127.0.0.1",
    port: int(env, "PORT", 8787, 0, 65_535),
    addresses,
    relayerPrivateKey,
    relayRateLimit: int(env, "RELAY_RATE_LIMIT", 6, 1, 10_000),
    relayRateWindowSec: int(env, "RELAY_RATE_WINDOW_SEC", 600, 1, 86_400),
    ipRateLimit: int(env, "IP_RATE_LIMIT", 60, 1, 100_000),
    trustProxy: flag(env, "TRUST_PROXY"),
    keeper,
    keeperIntervalSec: int(env, "KEEPER_INTERVAL_SEC", 60, 5, 86_400),
    keeperIncludeSignalStrategies: flag(env, "KEEPER_INCLUDE_SIGNAL_STRATEGIES"),
    allowLocalWebhooks: flag(env, "ALLOW_LOCAL_WEBHOOKS"),
    webhooksFile: env.WEBHOOKS_FILE || undefined,
    maxWebhooks: int(env, "MAX_WEBHOOKS", 200, 1, 100_000),
    apiKey: env.API_KEY || undefined,
    corsOrigin: env.CORS_ORIGIN || "*",
    cacheTtlMs: int(env, "CACHE_TTL_MS", 2_000, 0, 600_000),
    pollingIntervalMs: pollingIntervalMs || undefined,
  };
}
