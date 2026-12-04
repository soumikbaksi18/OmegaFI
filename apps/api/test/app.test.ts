import { describe, expect, it, vi } from "vitest";
import { BaseError, ContractFunctionRevertedError, getAddress, type Address } from "viem";
import { omegaLensAbi } from "@omegafi/shared";

import { createApp, type AppDeps } from "../src/app";
import { RateLimiter } from "../src/rateLimit";
import { relaySignal } from "../src/relayer";
import { WebhookStore } from "../src/webhooks/store";
import { fakeChain, TX_HASH, vaultError } from "./helpers";

const USER: Address = "0x00000000000000000000000000000000000000Aa";
const POOL = `0x${"cd".repeat(32)}`;

const strategyView = { id: 4n, poolId: POOL, tickLower: -600, tickUpper: 660, totalShares: 10n ** 30n, score: { alphaBps: -12n, tvl1: 2n ** 80n } };

function harness(overrides: Partial<AppDeps> = {}, chainOverrides: Parameters<typeof fakeChain>[0] = {}) {
  const chain = fakeChain({
    reads: {
      leaderboard: () => [strategyView],
      strategy: ([id]) => {
        if (id !== 4n) {
          const revert = new ContractFunctionRevertedError({ abi: omegaLensAbi, data: vaultError("UnknownStrategy"), functionName: "strategy" });
          throw new BaseError("reverted", { cause: revert });
        }
        return strategyView;
      },
      positions: () => [{ id: 4n, shares: 5n, amount0: 1n, amount1: 2n, value1: 3n }],
      market: () => ({ sqrtPriceX96: 2n ** 96n, tick: -5, twapTick: -7, volTicks: 12, fee: 500, withinGuard: true }),
    },
    ...chainOverrides,
  });
  const store = new WebhookStore();
  const relayDeps = { omega: chain.omega, limiter: new RateLimiter(10, 60_000), inFlight: new Set<string>(), receiptTimeoutMs: 20 };
  const app = createApp({
    omega: chain.omega,
    store,
    relay: (body) => relaySignal(relayDeps, body),
    health: async () => ({ chainId: 31337, blockNumber: 123n }),
    allowLocalWebhooks: false,
    resolveHost: async () => ["93.184.216.34"],
    ...overrides,
  });
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: JSON.parse(text) as Record<string, any> };
  };
  return { app, chain, store, call };
}

describe("read endpoints", () => {
  it("GET /health", async () => {
    const { call } = harness();
    const res = await call("GET", "/health");
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, webhooks: 0, chainId: 31337, blockNumber: "123" });
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("GET /strategies serialises bigints as strings", async () => {
    const { call } = harness();
    const res = await call("GET", "/strategies");
    expect(res.status).toBe(200);
    expect(res.json.strategies).toEqual([
      { id: "4", poolId: POOL, tickLower: -600, tickUpper: 660, totalShares: "1000000000000000000000000000000", score: { alphaBps: "-12", tvl1: "1208925819614629174706176" } },
    ]);
  });

  it("GET /strategies/:id, 404 for an unknown strategy, 400 for a bad id", async () => {
    const { call } = harness();
    expect((await call("GET", "/strategies/4")).json.strategy.id).toBe("4");
    const missing = await call("GET", "/strategies/99");
    expect([missing.status, missing.json.error]).toEqual([404, "UnknownStrategy"]);
    for (const bad of ["abc", "-1", "1.5", "0x4"]) expect((await call("GET", `/strategies/${bad}`)).status).toBe(400);
  });

  it("GET /positions/:address", async () => {
    const { call } = harness();
    const res = await call("GET", `/positions/${USER.toLowerCase()}`);
    expect(res.json).toEqual({ address: getAddress(USER), positions: [{ id: "4", shares: "5", amount0: "1", amount1: "2", value1: "3" }] });
    expect((await call("GET", "/positions/0x1234")).status).toBe(400);
  });

  it("GET /markets/:poolId", async () => {
    const { call } = harness();
    const res = await call("GET", `/markets/${POOL}`);
    expect(res.json.market).toEqual({ sqrtPriceX96: (2n ** 96n).toString(), tick: -5, twapTick: -7, volTicks: 12, fee: 500, withinGuard: true });
    expect((await call("GET", "/markets/0x12")).status).toBe(400);
  });

  it("GET /strategies/:id/would-accept returns the vault's verdict, with negative ticks", async () => {
    const ok = harness();
    expect((await ok.call("GET", "/strategies/4/would-accept?lower=-600&upper=660")).json).toEqual({
      id: "4", tickLower: -600, tickUpper: 660, ok: true, data: "0x",
    });
    const sim = ok.chain.simulateContract.mock.calls[0]![0];
    expect(sim.args).toEqual([4n, -600, 660]);

    const data = vaultError("RebalanceCooldown");
    const no = harness({}, { accept: [false, data] });
    expect((await no.call("GET", "/strategies/4/would-accept?lower=-600&upper=660")).json).toEqual({
      id: "4", tickLower: -600, tickUpper: 660, ok: false, reason: "RebalanceCooldown", data,
    });
    for (const q of ["", "?lower=1", "?lower=a&upper=2", "?lower=1.5&upper=2", "?lower=-9999999&upper=2"]) {
      expect((await ok.call("GET", `/strategies/4/would-accept${q}`)).status).toBe(400);
    }
  });

  it("answers 502 without echoing an RPC error (it may hold the RPC URL)", async () => {
    const log = vi.fn();
    const { call } = harness({ log }, { reads: { leaderboard: () => { throw new Error("HTTP request failed. URL: https://rpc.example/v2/SECRET-KEY"); } } });
    const res = await call("GET", "/strategies");
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.json)).not.toContain("SECRET-KEY");
    expect(JSON.stringify(log.mock.calls)).not.toContain("SECRET-KEY");
  });

  it("caches reads for cacheTtlMs", async () => {
    const { call, chain } = harness({ cacheTtlMs: 60_000 });
    await call("GET", "/strategies");
    await call("GET", "/strategies");
    expect(chain.order.filter((o) => o === "read:leaderboard")).toHaveLength(1);
  });

  it("unknown routes are JSON 404s", async () => {
    const res = await harness().call("GET", "/nope");
    expect([res.status, res.json.error]).toEqual([404, "NotFound"]);
  });
});

describe("POST /signals", () => {
  it("relays a signed range and answers 202 with the transaction hash", async () => {
    const { call, chain } = harness();
    const body = await chain.signedBody();
    const res = await call("POST", "/signals", body);
    expect(res.status).toBe(202);
    expect(res.json).toEqual({
      hash: TX_HASH, id: "4", tickLower: -600, tickUpper: 660, deadline: "20000",
      signer: chain.manager.address, relayer: chain.relayer.address,
    });
    expect(chain.sent()).toEqual(["write:rebalanceWithSignal"]);
  });

  it("403 for a tampered range, 422 with the vault's reason, 400 for junk; none of them send", async () => {
    const { call, chain } = harness();
    const body = await chain.signedBody();
    const tampered = await call("POST", "/signals", { ...body, tickUpper: 720 });
    expect([tampered.status, tampered.json.error]).toEqual([403, "BadSignature"]);

    chain.state.accept = [false, vaultError("BadRange")];
    const refused = await call("POST", "/signals", body);
    expect([refused.status, refused.json.error, refused.json.reason]).toEqual([422, "RangeRefused", "BadRange"]);

    expect((await call("POST", "/signals", "{not json")).status).toBe(400);
    expect((await call("POST", "/signals", [1, 2])).status).toBe(400);
    expect((await call("POST", "/signals", { ...body, signature: "0x12" })).status).toBe(400);
    expect(chain.sent()).toEqual([]);
  });

  it("rejects oversized bodies", async () => {
    const { call } = harness();
    const res = await call("POST", "/signals", { pad: "x".repeat(20_000) });
    expect(res.status).toBe(413);
  });

  it("applies the per-client limit", async () => {
    const { call } = harness({ ipLimiter: new RateLimiter(2, 60_000), clientKey: () => "1.2.3.4" });
    expect((await call("POST", "/signals", {})).status).toBe(400);
    expect((await call("POST", "/signals", {})).status).toBe(400);
    const limited = await call("POST", "/signals", {});
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });
});

describe("webhooks", () => {
  const sub = { url: "https://hooks.example.com/omegafi", events: ["Rebalance", "OutOfRange"], strategyId: 4 };

  it("creates (secret shown once), lists without secrets, deletes", async () => {
    const { call, store } = harness();
    const created = await call("POST", "/webhooks", sub);
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ url: sub.url, events: sub.events, strategyId: "4" });
    expect(created.json.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(store.size).toBe(1);

    const listed = await call("GET", "/webhooks");
    expect(listed.json.webhooks).toHaveLength(1);
    expect(listed.json.webhooks[0].id).toBe(created.json.id);
    expect(JSON.stringify(listed.json)).not.toContain("whsec_");

    expect((await call("DELETE", `/webhooks/${created.json.id}`)).json).toEqual({ deleted: true });
    expect((await call("DELETE", `/webhooks/${created.json.id}`)).status).toBe(404);
    expect(store.size).toBe(0);
  });

  it("refuses private and loopback targets (SSRF)", async () => {
    const { call, store } = harness();
    for (const url of ["http://127.0.0.1:8545/", "http://localhost/hook", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://10.0.0.8/hook"]) {
      const res = await call("POST", "/webhooks", { ...sub, url });
      expect([res.status, res.json.error]).toEqual([400, "ForbiddenUrl"]);
    }
    const rebind = harness({ resolveHost: async () => ["192.168.1.5"] });
    expect((await rebind.call("POST", "/webhooks", sub)).json.error).toBe("ForbiddenUrl");
    expect(store.size).toBe(0);
  });

  it("allows local targets only with allowLocalWebhooks", async () => {
    const { call } = harness({ allowLocalWebhooks: true });
    expect((await call("POST", "/webhooks", { ...sub, url: "http://127.0.0.1:9999/hook" })).status).toBe(201);
  });

  it("validates events and strategyId", async () => {
    const { call } = harness();
    expect((await call("POST", "/webhooks", { ...sub, events: [] })).status).toBe(400);
    expect((await call("POST", "/webhooks", { ...sub, events: ["Nope"] })).status).toBe(400);
    expect((await call("POST", "/webhooks", { ...sub, events: "Rebalance" })).status).toBe(400);
    expect((await call("POST", "/webhooks", { ...sub, strategyId: -1 })).status).toBe(400);
    expect((await call("POST", "/webhooks", { ...sub, strategyId: "abc" })).status).toBe(400);
    expect((await call("POST", "/webhooks", { url: sub.url, events: ["Deposit", "Deposit"] })).json.events).toEqual(["Deposit"]);
  });

  it("requires the API key when one is configured", async () => {
    const { call } = harness({ apiKey: "s3cret" });
    expect((await call("POST", "/webhooks", sub)).status).toBe(401);
    expect((await call("GET", "/webhooks")).status).toBe(401);
    expect((await call("GET", "/webhooks", undefined, { authorization: "Bearer wrong" })).status).toBe(401);
    expect((await call("DELETE", "/webhooks/x", undefined, { authorization: "Bearer s3cre" })).status).toBe(401);
    const auth = { authorization: "Bearer s3cret" };
    expect((await call("POST", "/webhooks", sub, auth)).status).toBe(201);
    expect((await call("GET", "/webhooks", undefined, auth)).status).toBe(200);
    // reads stay public
    expect((await call("GET", "/strategies")).status).toBe(200);
  });
});
