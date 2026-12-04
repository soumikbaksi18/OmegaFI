import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import { HttpError } from "../errors";

export const WEBHOOK_EVENTS = ["OutOfRange", "Rebalance", "Deposit", "Withdraw", "Migrate"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export type Subscription = {
  id: string;
  url: string;
  events: WebhookEvent[];
  /** Decimal strategy id. Absent: every strategy. */
  strategyId?: string;
  /** HMAC key. Returned once, at creation; never listed. */
  secret: string;
  createdAt: string;
};

export type PublicSubscription = Omit<Subscription, "secret">;

export function withoutSecret(s: Subscription): PublicSubscription {
  const { secret: _secret, ...rest } = s;
  return rest;
}

function isSubscription(v: unknown): v is Subscription {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.id === "string" &&
    typeof s.url === "string" &&
    typeof s.secret === "string" &&
    typeof s.createdAt === "string" &&
    Array.isArray(s.events) &&
    s.events.every((e) => (WEBHOOK_EVENTS as readonly unknown[]).includes(e)) &&
    (s.strategyId === undefined || typeof s.strategyId === "string")
  );
}

/** Parse the `events` and `strategyId` fields of a POST /webhooks body. */
export function parseSubscriptionFields(body: Record<string, unknown>): { events: WebhookEvent[]; strategyId?: string } {
  const raw = body.events;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(400, "InvalidRequest", `events must be a non-empty array of: ${WEBHOOK_EVENTS.join(", ")}`);
  }
  const events = [...new Set(raw)];
  for (const e of events) {
    if (!(WEBHOOK_EVENTS as readonly unknown[]).includes(e)) {
      throw new HttpError(400, "InvalidRequest", `unknown event. Use: ${WEBHOOK_EVENTS.join(", ")}`);
    }
  }
  const sid = body.strategyId;
  if (sid === undefined || sid === null) return { events: events as WebhookEvent[] };
  const strategyId =
    typeof sid === "number" && Number.isSafeInteger(sid) && sid > 0
      ? String(sid)
      : typeof sid === "string" && /^[1-9]\d{0,77}$/.test(sid)
        ? sid
        : undefined;
  if (strategyId === undefined) throw new HttpError(400, "InvalidRequest", "strategyId must be a positive integer");
  return { events: events as WebhookEvent[], strategyId };
}

/** Webhook subscriptions: in memory, and mirrored to a JSON file when a path is given. */
export class WebhookStore {
  private readonly subs = new Map<string, Subscription>();

  constructor(
    private readonly file?: string,
    private readonly max = 200,
  ) {
    if (file && existsSync(file)) {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(parsed)) throw new Error(`${file} is not a webhook subscription file`);
      for (const s of parsed) if (isSubscription(s)) this.subs.set(s.id, s);
    }
  }

  get size(): number {
    return this.subs.size;
  }

  list(): Subscription[] {
    return [...this.subs.values()];
  }

  get(id: string): Subscription | undefined {
    return this.subs.get(id);
  }

  add(input: { url: string; events: WebhookEvent[]; strategyId?: string }): Subscription {
    if (this.subs.size >= this.max) {
      throw new HttpError(429, "TooManyWebhooks", `this server holds at most ${this.max} webhook subscriptions`);
    }
    const sub: Subscription = {
      id: randomUUID(),
      url: input.url,
      events: input.events,
      ...(input.strategyId ? { strategyId: input.strategyId } : {}),
      secret: `whsec_${randomBytes(32).toString("hex")}`,
      createdAt: new Date().toISOString(),
    };
    this.subs.set(sub.id, sub);
    this.persist();
    return sub;
  }

  remove(id: string): boolean {
    const had = this.subs.delete(id);
    if (had) this.persist();
    return had;
  }

  /** Subscriptions that want `event` for any of `strategyIds`. */
  matching(event: WebhookEvent, strategyIds: readonly string[]): Subscription[] {
    return this.list().filter(
      (s) => s.events.includes(event) && (s.strategyId === undefined || strategyIds.includes(s.strategyId)),
    );
  }

  private persist(): void {
    if (!this.file) return;
    // the file holds the HMAC secrets: owner-only, and replaced atomically
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.list(), null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
