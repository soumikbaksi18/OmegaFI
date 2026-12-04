import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { createPublicClient, createWalletClient, defineChain, formatEther, http, nonceManager, type Chain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry, unichainSepolia } from "viem/chains";
import { createOmegaClient } from "@omegafi/sdk";

import { createApp } from "./app";
import { loadConfig, type Config } from "./config";
import { startKeeper } from "./keeper";
import { RateLimiter } from "./rateLimit";
import { relaySignal } from "./relayer";
import { WebhookDispatcher } from "./webhooks/dispatcher";
import { pipeEventsToWebhooks } from "./webhooks/events";
import { WebhookStore } from "./webhooks/store";

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

function chainFor(config: Config): Chain {
  if (config.chainId === foundry.id) return foundry;
  if (config.chainId === unichainSepolia.id) return unichainSepolia;
  return defineChain({
    id: config.chainId,
    name: `chain-${config.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
}

/** Build the whole server from a config. Used by `main` and by scripts/e2e-local.ts. */
export async function start(config: Config) {
  const chain = chainFor(config);
  const transport = http(config.rpcUrl);
  const publicClient = createPublicClient({ chain, transport, pollingInterval: config.pollingIntervalMs });

  // refuse to run (and to spend gas) against the wrong chain
  const actual = await publicClient.getChainId();
  if (actual !== config.chainId) throw new Error(`RPC reports chain ${actual}, but CHAIN_ID is ${config.chainId}`);

  // the nonce manager keeps the relayer and the keeper, which share this account, from reusing a nonce
  const account = config.relayerPrivateKey ? privateKeyToAccount(config.relayerPrivateKey, { nonceManager }) : undefined;
  const walletClient = account ? createWalletClient({ account, chain, transport }) : undefined;
  const omega = createOmegaClient({ publicClient, walletClient, deployment: config.addresses });

  const store = new WebhookStore(config.webhooksFile, config.maxWebhooks);
  const dispatcher = new WebhookDispatcher({ store, allowLocal: config.allowLocalWebhooks, log });
  const unwatch = pipeEventsToWebhooks(omega, dispatcher, {
    chainId: config.chainId,
    pollingInterval: config.pollingIntervalMs,
    onError: (error) => log(`event watcher: ${error instanceof Error ? error.name : "error"}`),
  });

  const relayDeps = {
    omega,
    limiter: new RateLimiter(config.relayRateLimit, config.relayRateWindowSec * 1000),
    inFlight: new Set<string>(),
    log,
  };

  const app = createApp({
    omega,
    store,
    relay: (body) => relaySignal(relayDeps, body),
    health: async () => ({
      chainId: config.chainId,
      blockNumber: await publicClient.getBlockNumber(),
      relayer: account?.address ?? null,
      relayerBalanceEth: account ? formatEther(await publicClient.getBalance({ address: account.address })) : null,
      keeper: config.keeper,
      pendingDeliveries: dispatcher.pending,
    }),
    allowLocalWebhooks: config.allowLocalWebhooks,
    apiKey: config.apiKey,
    corsOrigin: config.corsOrigin,
    cacheTtlMs: config.cacheTtlMs,
    ipLimiter: new RateLimiter(config.ipRateLimit, 60_000),
    clientKey: (c) => {
      // behind a proxy, the last X-Forwarded-For entry is the one the proxy itself added
      const forwarded = config.trustProxy ? c.req.header("x-forwarded-for")?.split(",").pop()?.trim() : undefined;
      return forwarded || getConnInfo(c).remote.address || "unknown";
    },
    log,
  });

  const stopKeeper = config.keeper
    ? startKeeper({ omega, includeSignalStrategies: config.keeperIncludeSignalStrategies, log }, config.keeperIntervalSec)
    : undefined;

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const bound = server.address();
  const port = typeof bound === "object" && bound ? bound.port : config.port;

  log(`OmegaFI API on http://${config.host}:${port} (chain ${config.chainId})`);
  log(account ? `relayer ${account.address}${config.keeper ? ", keeper on" : ""}` : "no RELAYER_PRIVATE_KEY: relayer and keeper are off");
  if (!config.apiKey) log("warning: API_KEY is not set, so anyone who can reach this server can list and delete webhooks");
  if (config.allowLocalWebhooks) log("warning: ALLOW_LOCAL_WEBHOOKS is on, webhook targets are not checked. Development only.");

  return {
    port,
    omega,
    store,
    close: async () => {
      stopKeeper?.();
      unwatch();
      dispatcher.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// run only when this file is the entry point, not when a script imports `start`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  Promise.resolve()
    .then(() => start(loadConfig()))
    .then(
      (running) => {
        const stop = () => void running.close().then(() => process.exit(0));
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      },
      (error) => {
        // message only: a stack or a viem error body could carry the RPC URL
        console.error(`failed to start: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
        process.exit(1);
      },
    );
}
