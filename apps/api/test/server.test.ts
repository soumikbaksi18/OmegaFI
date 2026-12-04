// Boots the real server (src/index.ts `start`) on a random port against a stub JSON-RPC endpoint. No chain
// and no contracts are involved: this covers wiring, not contract behaviour.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { loadConfig } from "../src/config";
import { start } from "../src/index";
import { deployment } from "./helpers";

let rpc: Server;
let rpcUrl: string;
const methods: string[] = [];

beforeAll(async () => {
  rpc = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const { id, method } = JSON.parse(raw) as { id: number; method: string };
      methods.push(method);
      const results: Record<string, string> = { eth_chainId: "0x7a69", eth_blockNumber: "0x10", eth_getBalance: "0xde0b6b3a7640000" };
      const result = results[method];
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(result ? { jsonrpc: "2.0", id, result } : { jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } }));
    });
  });
  await new Promise<void>((r) => rpc.listen(0, "127.0.0.1", r));
  rpcUrl = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;
});
afterAll(() => rpc.close());

const env = (extra: Record<string, string> = {}) => ({
  CHAIN_ID: "31337",
  PORT: "0",
  VAULT_ADDRESS: deployment.vault,
  HOOK_ADDRESS: deployment.hook,
  AUTOPILOT_ADDRESS: deployment.autopilot,
  LENS_ADDRESS: deployment.lens,
  POLLING_INTERVAL_MS: "3600000",
  ...extra,
});

describe("server", () => {
  it("boots, serves /health with the relayer's address (never its key), and shuts down", async () => {
    const key = generatePrivateKey();
    const running = await start(loadConfig(env({ RPC_URL: rpcUrl, RELAYER_PRIVATE_KEY: key })));
    try {
      const base = `http://127.0.0.1:${running.port}`;
      const res = await fetch(`${base}/health`);
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(JSON.parse(text)).toEqual({
        ok: true,
        webhooks: 0,
        chainId: 31337,
        blockNumber: "16",
        relayer: privateKeyToAccount(key).address,
        relayerBalanceEth: "1",
        keeper: false,
        pendingDeliveries: 0,
      });
      expect(text).not.toContain(key.slice(2));

      // a chain read that fails upstream is a 502, not a crash
      expect((await fetch(`${base}/strategies`)).status).toBe(502);
      // SSRF guard is live on the real server
      const hook = await fetch(`${base}/webhooks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `${rpcUrl}/`, events: ["Rebalance"] }),
      });
      expect(hook.status).toBe(400);
      expect(((await hook.json()) as { error: string }).error).toBe("ForbiddenUrl");
      // malformed signal: refused before any chain call
      const before = methods.length;
      const sig = await fetch(`${base}/signals`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(sig.status).toBe(400);
      expect(methods.length).toBe(before);
    } finally {
      await running.close();
    }
  });

  it("refuses to start against the wrong chain", async () => {
    await expect(start(loadConfig(env({ RPC_URL: rpcUrl, CHAIN_ID: "1301" })))).rejects.toThrow(/chain 31337/);
  });
});
