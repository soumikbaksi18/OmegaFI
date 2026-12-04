import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

import { stringifyJson } from "../json";
import { signatureHeader, SIGNATURE_HEADER } from "./sign";
import { guardedLookup, isPublicIp } from "./ssrf";
import type { Subscription, WebhookEvent, WebhookStore } from "./store";

/** The JSON body of a delivery. bigints inside `data` are decimal strings. */
export type WebhookPayload = {
  /** `<chainId>-<transactionHash>-<logIndex>`: the same for every retry, so receivers can de-duplicate. */
  id: string;
  type: WebhookEvent;
  chainId: number;
  /** The strategies the event concerns: one, or two for a migration (from, to). */
  strategyIds: string[];
  blockNumber: bigint;
  transactionHash: string;
  logIndex: number;
  /** The event's arguments as the contract emitted them. */
  data: Record<string, unknown>;
};

export type SendFn = (
  url: string,
  body: string,
  headers: Record<string, string>,
  options: { allowLocal: boolean; timeoutMs: number },
) => Promise<number>;

/**
 * POST `body` to `url` and resolve with the HTTP status. Redirects are not followed (a 3xx is a failure), and
 * the connection is refused unless the address dialled is public, whatever DNS said at registration.
 */
export const postJson: SendFn = (rawUrl, body, headers, options) =>
  new Promise((resolve, reject) => {
    const url = new URL(rawUrl);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!options.allowLocal && isIP(host) && !isPublicIp(host)) {
      reject(new Error("refused to connect to non-public address"));
      return;
    }
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(
      url,
      {
        method: "POST",
        headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
        lookup: guardedLookup(options.allowLocal),
        signal: AbortSignal.timeout(options.timeoutMs),
      },
      (res) => {
        res.resume(); // the response body is not needed
        res.on("end", () => resolve(res.statusCode ?? 0));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });

export type DispatcherOptions = {
  store: WebhookStore;
  allowLocal: boolean;
  /** Wait before each retry; its length is the number of retries. Default: 1 s, 5 s, 30 s, 2 min, 10 min. */
  retryDelaysMs?: readonly number[];
  timeoutMs?: number;
  /** Deliveries waiting or retrying at once; beyond it new ones are dropped. Default 5 000. */
  maxPending?: number;
  send?: SendFn;
  now?: () => number;
  log?: (message: string) => void;
};

/**
 * Delivers events to matching subscriptions. In memory: retries survive a slow receiver, not a restart of
 * this server.
 */
export class WebhookDispatcher {
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private pendingCount = 0;
  private stopped = false;
  private readonly retryDelaysMs: readonly number[];

  constructor(private readonly options: DispatcherOptions) {
    this.retryDelaysMs = options.retryDelaysMs ?? [1_000, 5_000, 30_000, 120_000, 600_000];
  }

  get pending(): number {
    return this.pendingCount;
  }

  /** Queue `payload` for every subscription that wants it. Returns how many deliveries were started. */
  dispatch(payload: WebhookPayload): number {
    if (this.stopped) return 0;
    const subs = this.options.store.matching(payload.type, payload.strategyIds);
    const body = stringifyJson(payload);
    let started = 0;
    for (const sub of subs) {
      if (this.pendingCount >= (this.options.maxPending ?? 5_000)) {
        this.options.log?.(`webhook queue full: dropped ${payload.type} ${payload.id} for ${sub.id}`);
        continue;
      }
      this.pendingCount++;
      started++;
      void this.attempt(sub.id, payload, body, 0);
    }
    return started;
  }

  private async attempt(subId: string, payload: WebhookPayload, body: string, tries: number): Promise<void> {
    // re-read the subscription: it may have been deleted while this delivery waited
    const sub: Subscription | undefined = this.options.store.get(subId);
    if (!sub || this.stopped) {
      this.pendingCount--;
      return;
    }
    const timestamp = Math.floor((this.options.now ?? Date.now)() / 1000);
    const headers = {
      "content-type": "application/json",
      "user-agent": "omegafi-webhooks/0.1",
      "x-omegafi-event": payload.type,
      "x-omegafi-delivery": payload.id,
      [SIGNATURE_HEADER]: signatureHeader(sub.secret, timestamp, body),
    };
    let failure: string;
    try {
      const status = await (this.options.send ?? postJson)(sub.url, body, headers, {
        allowLocal: this.options.allowLocal,
        timeoutMs: this.options.timeoutMs ?? 5_000,
      });
      if (status >= 200 && status < 300) {
        this.pendingCount--;
        return;
      }
      failure = `HTTP ${status}`;
    } catch (error) {
      failure = error instanceof Error ? error.message : "request failed";
    }
    const delay = this.retryDelaysMs[tries];
    if (delay === undefined || this.stopped) {
      this.pendingCount--;
      this.options.log?.(`webhook ${sub.id}: gave up on ${payload.type} ${payload.id} after ${tries + 1} attempts (${failure})`);
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.attempt(subId, payload, body, tries + 1);
    }, delay);
    timer.unref?.();
    this.timers.add(timer);
  }

  /** Cancel waiting retries. Deliveries already on the wire finish on their own. */
  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.pendingCount -= this.timers.size;
    this.timers.clear();
  }
}
