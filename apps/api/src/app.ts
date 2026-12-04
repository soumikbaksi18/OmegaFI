import { timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { revertReason, type OmegaClient } from "@omegafi/sdk";

import { HttpError } from "./errors";
import { stringifyJson } from "./json";
import type { RateLimiter } from "./rateLimit";
import { assertPublicUrl, type ResolveFn } from "./webhooks/ssrf";
import { parseSubscriptionFields, withoutSecret, type WebhookStore } from "./webhooks/store";
import type { RelayResult } from "./relayer";

export type AppDeps = {
  omega: OmegaClient;
  store: WebhookStore;
  /** POST /signals. Throws HttpError for anything it refuses. */
  relay: (body: unknown) => Promise<RelayResult>;
  /** Extra fields for GET /health (block number, relayer address...). */
  health: () => Promise<Record<string, unknown>>;
  allowLocalWebhooks: boolean;
  /** When set, the /webhooks endpoints need `Authorization: Bearer <key>`. */
  apiKey?: string;
  corsOrigin?: string;
  /** How long chain reads are reused, in ms. 0 turns the cache off. */
  cacheTtlMs?: number;
  /** Per-client limit on the POST endpoints. */
  ipLimiter?: RateLimiter;
  /** Identify the caller for `ipLimiter`. */
  clientKey?: (c: Context) => string;
  resolveHost?: ResolveFn;
  log?: (message: string) => void;
};

function parseId(raw: string): bigint {
  if (!/^\d{1,78}$/.test(raw)) throw new HttpError(400, "InvalidRequest", "strategy id must be a non-negative integer");
  return BigInt(raw);
}

function parseTickQuery(raw: string | undefined, name: string): number {
  if (raw === undefined || !/^-?\d{1,7}$/.test(raw) || Math.abs(Number(raw)) > 2 ** 23 - 1) {
    throw new HttpError(400, "InvalidRequest", `query parameter ${name} must be an int24 tick`);
  }
  return Number(raw);
}

function sameKey(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp(deps: AppDeps): Hono {
  const { omega, store } = deps;
  const app = new Hono();
  const ttl = deps.cacheTtlMs ?? 0;
  const cache = new Map<string, { at: number; value: Promise<unknown> }>();

  /** Share one chain read between requests that arrive within `ttl`, so traffic cannot multiply RPC load. */
  function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (ttl <= 0) return load();
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < ttl) return hit.value as Promise<T>;
    if (cache.size > 1_000) cache.clear();
    const value = load();
    cache.set(key, { at: now, value });
    value.catch(() => cache.delete(key));
    return value;
  }

  const send = (c: Context, data: unknown, status: 200 | 201 | 202 = 200) =>
    c.body(stringifyJson(data), status, { "content-type": "application/json; charset=utf-8" });

  async function jsonBody(c: Context): Promise<Record<string, unknown>> {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new HttpError(400, "InvalidRequest", "body must be valid JSON");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new HttpError(400, "InvalidRequest", "body must be a JSON object");
    }
    return body as Record<string, unknown>;
  }

  app.use("*", cors({ origin: deps.corsOrigin ?? "*" }));
  app.use(
    "*",
    bodyLimit({
      maxSize: 16 * 1024,
      onError: () => {
        throw new HttpError(413, "TooLarge", "request body is too large");
      },
    }),
  );

  const limitClient = async (c: Context, next: () => Promise<void>) => {
    if (deps.ipLimiter) {
      const verdict = deps.ipLimiter.take(deps.clientKey?.(c) ?? "unknown");
      if (!verdict.ok) {
        throw new HttpError(429, "RateLimited", "too many requests", { retryAfterSec: verdict.retryAfterSec }, {
          "Retry-After": String(verdict.retryAfterSec),
        });
      }
    }
    await next();
  };

  const requireKey = async (c: Context, next: () => Promise<void>) => {
    if (deps.apiKey) {
      const header = c.req.header("authorization") ?? "";
      const given = header.startsWith("Bearer ") ? header.slice(7) : "";
      if (!sameKey(given, deps.apiKey)) throw new HttpError(401, "Unauthorized", "missing or wrong API key");
    }
    await next();
  };

  // ================================================================ reads

  app.get("/health", async (c) => send(c, { ok: true, webhooks: store.size, ...(await deps.health()) }));

  app.get("/strategies", async (c) => send(c, { strategies: await cached("leaderboard", () => omega.leaderboard()) }));

  app.get("/strategies/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    return send(c, { strategy: await cached(`strategy:${id}`, () => omega.strategy(id)) });
  });

  app.get("/strategies/:id/would-accept", async (c) => {
    const id = parseId(c.req.param("id"));
    const lower = parseTickQuery(c.req.query("lower"), "lower");
    const upper = parseTickQuery(c.req.query("upper"), "upper");
    const verdict = await cached(`accept:${id}:${lower}:${upper}`, () => omega.wouldAccept(id, lower, upper));
    return send(c, { id, tickLower: lower, tickUpper: upper, ...verdict });
  });

  app.get("/positions/:address", async (c) => {
    const address = c.req.param("address");
    if (!isAddress(address, { strict: false })) throw new HttpError(400, "InvalidRequest", "not a valid address");
    const user: Address = getAddress(address);
    return send(c, { address: user, positions: await cached(`positions:${user.toLowerCase()}`, () => omega.positions(user)) });
  });

  app.get("/markets/:poolId", async (c) => {
    const poolId = c.req.param("poolId");
    if (!/^0x[0-9a-fA-F]{64}$/.test(poolId)) throw new HttpError(400, "InvalidRequest", "pool id must be 32 bytes of hex");
    const key = poolId.toLowerCase() as Hex;
    return send(c, { poolId: key, market: await cached(`market:${key}`, () => omega.market(key)) });
  });

  // ================================================================ relayer

  app.post("/signals", limitClient, async (c) => send(c, await deps.relay(await jsonBody(c)), 202));

  // ================================================================ webhooks

  app.post("/webhooks", limitClient, requireKey, async (c) => {
    const body = await jsonBody(c);
    const fields = parseSubscriptionFields(body);
    const url = await assertPublicUrl(body.url, { allowLocal: deps.allowLocalWebhooks, resolve: deps.resolveHost });
    const sub = store.add({ url: url.toString(), ...fields });
    // the only time the secret is shown
    return send(c, sub, 201);
  });

  app.get("/webhooks", requireKey, (c) => send(c, { webhooks: store.list().map(withoutSecret) }));

  app.delete("/webhooks/:id", requireKey, (c) => {
    if (!store.remove(c.req.param("id") ?? "")) throw new HttpError(404, "NotFound", "no such webhook");
    return send(c, { deleted: true });
  });

  // ================================================================ errors

  app.notFound((c) => c.body(stringifyJson({ error: "NotFound", message: "no such route" }), 404, {
    "content-type": "application/json; charset=utf-8",
  }));

  app.onError((error, c) => {
    const reply = (status: number, payload: Record<string, unknown>, headers: Record<string, string> = {}) =>
      new Response(stringifyJson(payload), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", ...headers },
      });
    if (error instanceof HttpError) {
      return reply(error.status, { error: error.code, message: error.message, ...error.details }, error.headers);
    }
    const revert = revertReason(error);
    if (revert?.name === "UnknownStrategy") return reply(404, { error: "UnknownStrategy", message: "no such strategy" });
    if (revert) return reply(422, { error: "Reverted", message: `the contract call reverted: ${revert.name}`, reason: revert.name });
    // an RPC error's message can contain the RPC URL, and with it a provider key: never echo it
    deps.log?.(`${c.req.method} ${c.req.path} failed: ${error instanceof Error ? error.name : "unknown error"}`);
    return reply(502, { error: "UpstreamError", message: "the chain could not be read; try again" });
  });

  return app;
}
