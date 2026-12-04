import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-omegafi-signature";

/** Hex HMAC-SHA256 of `${timestamp}.${body}` under the subscription's secret. */
export function signPayload(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

/** The value of the `X-OmegaFI-Signature` header: `t=<unix seconds>,v1=<hex hmac>`. */
export function signatureHeader(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${signPayload(secret, timestamp, body)}`;
}

/**
 * What a receiver does: check the header against the raw request body. Rejects signatures older than
 * `toleranceSec` (default 300), so a captured delivery cannot be replayed later.
 */
export function verifySignature(
  secret: string,
  header: string | undefined,
  body: string,
  options: { toleranceSec?: number; nowSec?: number } = {},
): boolean {
  if (!header) return false;
  const parts = new Map(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
    }),
  );
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1");
  if (!Number.isInteger(t) || !v1 || !/^[0-9a-f]{64}$/.test(v1)) return false;
  const now = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (options.toleranceSec ?? 300)) return false;
  return timingSafeEqual(Buffer.from(v1, "hex"), Buffer.from(signPayload(secret, t, body), "hex"));
}
