import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { HttpError } from "../src/errors";
import { postJson, WebhookDispatcher, type SendFn, type WebhookPayload } from "../src/webhooks/dispatcher";
import { toPayload } from "../src/webhooks/events";
import { verifySignature } from "../src/webhooks/sign";
import { WebhookStore } from "../src/webhooks/store";

const payload = (over: Partial<WebhookPayload> = {}): WebhookPayload => ({
  id: "31337-0xabc-0",
  type: "Rebalance",
  chainId: 31337,
  strategyIds: ["4"],
  blockNumber: 99n,
  transactionHash: "0xabc",
  logIndex: 0,
  data: { id: 4n, tickLower: -600, tickUpper: 660, liquidity: 2n ** 100n, signal: true },
  ...over,
});

const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe("WebhookStore", () => {
  it("matches by event and strategy", () => {
    const store = new WebhookStore();
    const all = store.add({ url: "https://a.example/", events: ["Rebalance", "Migrate"] });
    const four = store.add({ url: "https://b.example/", events: ["Rebalance"], strategyId: "4" });
    const five = store.add({ url: "https://c.example/", events: ["Migrate"], strategyId: "5" });
    expect(store.matching("Rebalance", ["4"]).map((s) => s.id)).toEqual([all.id, four.id]);
    expect(store.matching("Rebalance", ["7"]).map((s) => s.id)).toEqual([all.id]);
    expect(store.matching("Migrate", ["4", "5"]).map((s) => s.id)).toEqual([all.id, five.id]); // either side of a migration
    expect(store.matching("Deposit", ["4"])).toEqual([]);
    expect(new Set(store.list().map((s) => s.secret)).size).toBe(3);
  });

  it("persists to a JSON file readable only by its owner, and reloads it", () => {
    const dir = mkdtempSync(join(tmpdir(), "omegafi-webhooks-"));
    try {
      const file = join(dir, "webhooks.json");
      const store = new WebhookStore(file);
      const a = store.add({ url: "https://a.example/", events: ["Deposit"], strategyId: "2" });
      const b = store.add({ url: "https://b.example/", events: ["Withdraw"] });
      store.remove(b.id);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);

      const reloaded = new WebhookStore(file);
      expect(reloaded.list()).toEqual([a]);
      expect(reloaded.get(a.id)?.secret).toBe(a.secret);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caps the number of subscriptions", () => {
    const store = new WebhookStore(undefined, 1);
    store.add({ url: "https://a.example/", events: ["Deposit"] });
    expect(() => store.add({ url: "https://b.example/", events: ["Deposit"] })).toThrow(HttpError);
  });
});

describe("toPayload", () => {
  it("builds a stable id and carries the event's arguments", () => {
    const p = toPayload("Migrate", 1301, [1n, 2n], {
      blockNumber: 7n,
      transactionHash: "0xdead",
      logIndex: 3,
      args: { user: "0xu", fromId: 1n, toId: 2n, sharesIn: 5n, sharesOut: 4n },
    });
    expect(p).toEqual({
      id: "1301-0xdead-3",
      type: "Migrate",
      chainId: 1301,
      strategyIds: ["1", "2"],
      blockNumber: 7n,
      transactionHash: "0xdead",
      logIndex: 3,
      data: { user: "0xu", fromId: 1n, toId: 2n, sharesIn: 5n, sharesOut: 4n },
    });
  });
});

describe("WebhookDispatcher", () => {
  it("signs each delivery with the subscription's own secret and sends bigints as strings", async () => {
    const store = new WebhookStore();
    const a = store.add({ url: "https://a.example/", events: ["Rebalance"] });
    const b = store.add({ url: "https://b.example/", events: ["Rebalance"], strategyId: "4" });
    store.add({ url: "https://c.example/", events: ["Deposit"] });
    const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
    const send: SendFn = async (url, body, headers) => {
      sent.push({ url, body, headers });
      return 200;
    };
    const d = new WebhookDispatcher({ store, allowLocal: false, send, now: () => 1_700_000_000_000 });
    expect(d.dispatch(payload())).toBe(2);
    await settle();

    expect(sent.map((s) => s.url)).toEqual(["https://a.example/", "https://b.example/"]);
    expect(JSON.parse(sent[0]!.body)).toEqual({
      id: "31337-0xabc-0",
      type: "Rebalance",
      chainId: 31337,
      strategyIds: ["4"],
      blockNumber: "99",
      transactionHash: "0xabc",
      logIndex: 0,
      data: { id: "4", tickLower: -600, tickUpper: 660, liquidity: "1267650600228229401496703205376", signal: true },
    });
    const at = { nowSec: 1_700_000_000 };
    expect(verifySignature(a.secret, sent[0]!.headers["x-omegafi-signature"], sent[0]!.body, at)).toBe(true);
    expect(verifySignature(b.secret, sent[1]!.headers["x-omegafi-signature"], sent[1]!.body, at)).toBe(true);
    expect(verifySignature(b.secret, sent[0]!.headers["x-omegafi-signature"], sent[0]!.body, at)).toBe(false);
    expect(sent[0]!.headers["x-omegafi-event"]).toBe("Rebalance");
    expect(sent[0]!.headers["x-omegafi-delivery"]).toBe("31337-0xabc-0");
    expect(d.pending).toBe(0);
  });

  it("retries failures with the configured backoff, then succeeds", async () => {
    const store = new WebhookStore();
    store.add({ url: "https://a.example/", events: ["Rebalance"] });
    const attempts: number[] = [];
    const results: (number | Error)[] = [500, new Error("ECONNRESET"), 302, 204];
    const send: SendFn = async () => {
      attempts.push(Date.now());
      const r = results[attempts.length - 1]!;
      if (r instanceof Error) throw r;
      return r;
    };
    const d = new WebhookDispatcher({ store, allowLocal: false, send, retryDelaysMs: [20, 40, 80] });
    d.dispatch(payload());
    await settle(250);
    expect(attempts).toHaveLength(4);
    expect(attempts[1]! - attempts[0]!).toBeGreaterThanOrEqual(18);
    expect(attempts[2]! - attempts[1]!).toBeGreaterThanOrEqual(38);
    expect(attempts[3]! - attempts[2]!).toBeGreaterThanOrEqual(78);
    expect(d.pending).toBe(0);
  });

  it("gives up after the last retry and logs it", async () => {
    const store = new WebhookStore();
    store.add({ url: "https://a.example/", events: ["Rebalance"] });
    let n = 0;
    const logs: string[] = [];
    const d = new WebhookDispatcher({
      store,
      allowLocal: false,
      send: async () => (n++, 503),
      retryDelaysMs: [5, 5],
      log: (m) => logs.push(m),
    });
    d.dispatch(payload());
    await settle(80);
    expect(n).toBe(3);
    expect(d.pending).toBe(0);
    expect(logs.join()).toContain("gave up");
    expect(logs.join()).not.toContain("whsec_");
  });

  it("stops retrying a subscription that was deleted, and stop() cancels waiting retries", async () => {
    const store = new WebhookStore();
    const sub = store.add({ url: "https://a.example/", events: ["Rebalance"] });
    let n = 0;
    const d = new WebhookDispatcher({ store, allowLocal: false, send: async () => (n++, 500), retryDelaysMs: [20, 20] });
    d.dispatch(payload());
    await settle(5);
    store.remove(sub.id);
    await settle(60);
    expect(n).toBe(1);
    expect(d.pending).toBe(0);

    store.add({ url: "https://b.example/", events: ["Rebalance"] });
    d.dispatch(payload());
    await settle(5);
    d.stop();
    await settle(50);
    expect(n).toBe(2);
    expect(d.pending).toBe(0);
    expect(d.dispatch(payload())).toBe(0);
  });
});

describe("postJson against a real local server", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  async function listen(handler: (req: IncomingMessage, body: string) => number): Promise<string> {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.statusCode = handler(req, body);
        res.end("ok");
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  }

  it("delivers a signed body end to end when local targets are allowed", async () => {
    const seen: { sig?: string; body: string; event?: string }[] = [];
    const url = await listen((req, body) => {
      seen.push({ sig: req.headers["x-omegafi-signature"] as string, body, event: req.headers["x-omegafi-event"] as string });
      return 200;
    });
    const store = new WebhookStore();
    const sub = store.add({ url, events: ["Rebalance"] });
    const d = new WebhookDispatcher({ store, allowLocal: true });
    d.dispatch(payload());
    await settle(150);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.event).toBe("Rebalance");
    expect(verifySignature(sub.secret, seen[0]!.sig, seen[0]!.body)).toBe(true);
    expect(JSON.parse(seen[0]!.body).data.liquidity).toBe((2n ** 100n).toString());
  });

  it("refuses to connect to loopback when local targets are not allowed, by IP and by name", async () => {
    let hits = 0;
    const url = await listen(() => (hits++, 200));
    const opts = { allowLocal: false, timeoutMs: 2_000 };
    await expect(postJson(url, "{}", {}, opts)).rejects.toThrow(/non-public/);
    await expect(postJson(url.replace("127.0.0.1", "localhost"), "{}", {}, opts)).rejects.toThrow(/non-public/);
    expect(hits).toBe(0);
  });

  it("does not follow redirects and reports the status", async () => {
    const url = await listen(() => 302);
    expect(await postJson(url, "{}", {}, { allowLocal: true, timeoutMs: 2_000 })).toBe(302);
  });
});
