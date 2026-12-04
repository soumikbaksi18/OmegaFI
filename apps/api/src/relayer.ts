import { isAddressEqual, zeroAddress, type Address, type Hex } from "viem";
import { recoverSignalSigner, revertReason, type OmegaClient, type SignedSignal } from "@omegafi/sdk";

import { HttpError } from "./errors";
import type { RateLimiter } from "./rateLimit";

const UINT64_MAX = 2n ** 64n - 1n;
const UINT256_MAX = 2n ** 256n - 1n;
const INT24_MIN = -(2 ** 23);
const INT24_MAX = 2 ** 23 - 1;

function bad(field: string, expected: string): HttpError {
  return new HttpError(400, "InvalidRequest", `${field} must be ${expected}`, { field });
}

function parseUint(value: unknown, field: string, max: bigint): bigint {
  let v: bigint;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) v = BigInt(value);
  else if (typeof value === "string" && /^\d{1,78}$/.test(value)) v = BigInt(value);
  else throw bad(field, "a non-negative integer (number or decimal string)");
  if (v > max) throw bad(field, "smaller");
  return v;
}

function parseTick(value: unknown, field: string): number {
  const n = typeof value === "string" && /^-?\d{1,7}$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < INT24_MIN || n > INT24_MAX) {
    throw bad(field, "an int24 tick");
  }
  return n;
}

/**
 * Validate a POST /signals body. The result is frozen: from here on the relayer only ever passes this object
 * along, it has no code that builds or adjusts a range.
 */
export function parseSignal(body: unknown): Readonly<SignedSignal> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "InvalidRequest", "body must be a JSON object");
  }
  const b = body as Record<string, unknown>;
  const signature = b.signature;
  // OpenZeppelin's ECDSA.recover, which the autopilot uses, takes 65-byte signatures only
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    throw bad("signature", "a 65-byte hex string");
  }
  return Object.freeze({
    id: parseUint(b.id, "id", UINT256_MAX),
    tickLower: parseTick(b.tickLower, "tickLower"),
    tickUpper: parseTick(b.tickUpper, "tickUpper"),
    deadline: parseUint(b.deadline, "deadline", UINT64_MAX),
    signature: signature as Hex,
  });
}

export type RelayDeps = {
  /** SDK client whose wallet is the relayer's gas account. Without a wallet, relaying is off. */
  omega: OmegaClient;
  /** Per-strategy budget of accepted signals. */
  limiter: RateLimiter;
  /** Strategy ids with a relayed transaction not yet mined. */
  inFlight: Set<string>;
  /** How long to hold a strategy's in-flight slot while waiting for its transaction. Default 120 000. */
  receiptTimeoutMs?: number;
  log?: (message: string) => void;
};

export type RelayResult = {
  /** Hash of the `rebalanceWithSignal` transaction the relayer sent. */
  hash: Hex;
  id: bigint;
  tickLower: number;
  tickUpper: number;
  deadline: bigint;
  signer: Address;
  relayer: Address;
};

/**
 * Relay a manager's signed range: the relayer pays the gas for `rebalanceWithSignal`.
 *
 * Order matters. Nothing is sent, and no gas is spent, unless every step before it passes:
 *   1. the signature recovers to `autopilot.signerOf(id)` for the hash the autopilot itself reports;
 *   2. the strategy has no relayed transaction pending, and is within its rate limit;
 *   3. `lens.wouldAccept` says the vault would take the range (its reason is returned otherwise);
 *   4. the exact transaction simulates successfully from the relayer's account.
 *
 * The relayer cannot alter the manager's decision. `signal` is the caller's own frozen input and is the only
 * source of the values sent; and the contract would reject anything else anyway, because the signature is
 * over (chain, autopilot, id, nonce, tickLower, tickUpper, deadline).
 */
export async function relaySignal(deps: RelayDeps, body: unknown): Promise<RelayResult> {
  const { omega } = deps;
  const signal = parseSignal(body);
  const relayer = omega.walletClient?.account?.address;
  if (!relayer) throw new HttpError(503, "RelayerDisabled", "this server has no relayer key configured");

  // 1. who signed it, and is that the strategy's signer?
  const [hash, signer] = await Promise.all([omega.signalHash(signal), omega.signerOf(signal.id)]);
  if (isAddressEqual(signer, zeroAddress)) {
    throw new HttpError(422, "NoSigner", `strategy ${signal.id} has no signer: it does not take signed ranges`);
  }
  let recovered: Address;
  try {
    recovered = await recoverSignalSigner(hash, signal.signature);
  } catch {
    throw new HttpError(400, "BadSignature", "signature is not a valid secp256k1 signature");
  }
  if (!isAddressEqual(recovered, signer)) {
    throw new HttpError(
      403,
      "BadSignature",
      "signature does not recover to the strategy's signer. Sign autopilot.signalHash(id, tickLower, tickUpper, deadline) " +
        "with personal_sign; the hash includes the strategy's nonce, which changes after every applied signal.",
      { recovered, signer },
    );
  }

  // 2. one transaction per strategy at a time, and not too many. Only correctly signed requests reach this
  // point, so a stranger cannot use up a manager's budget.
  const key = signal.id.toString();
  if (deps.inFlight.has(key)) {
    throw new HttpError(409, "SignalInFlight", `a relayed transaction for strategy ${key} is still pending`);
  }
  const rate = deps.limiter.take(key);
  if (!rate.ok) {
    throw new HttpError(429, "RateLimited", `too many signals for strategy ${key}`, { retryAfterSec: rate.retryAfterSec }, {
      "Retry-After": String(rate.retryAfterSec),
    });
  }

  // 3. would the vault take this range?
  const verdict = await omega.wouldAccept(signal.id, signal.tickLower, signal.tickUpper);
  if (!verdict.ok) {
    throw new HttpError(422, "RangeRefused", `the vault would refuse this range: ${verdict.reason}`, {
      reason: verdict.reason,
      ...(verdict.args ? { args: verdict.args } : {}),
    });
  }

  // 4. simulate the exact transaction, then send it. `submitRange` does both, with the same arguments.
  deps.inFlight.add(key);
  let tx: Hex;
  try {
    tx = await omega.submitRange(signal);
  } catch (error) {
    deps.inFlight.delete(key);
    const revert = revertReason(error);
    if (revert) {
      throw new HttpError(422, "SimulationFailed", `the transaction would revert: ${revert.name}`, { reason: revert.name });
    }
    deps.log?.(`relay of strategy ${key} failed to send: ${error instanceof Error ? error.name : "unknown error"}`);
    throw new HttpError(502, "SendFailed", "the relayer could not send the transaction");
  }

  // hold the strategy's slot until the transaction is mined: until then a second copy would still simulate fine
  const timeout = new Promise<void>((resolve) => {
    const t = setTimeout(resolve, deps.receiptTimeoutMs ?? 120_000);
    t.unref?.();
  });
  void Promise.race([omega.waitForReceipt(tx).then(() => undefined), timeout])
    .catch(() => undefined)
    .finally(() => deps.inFlight.delete(key));

  deps.log?.(`relayed strategy ${key} [${signal.tickLower}, ${signal.tickUpper}) in ${tx}`);
  return {
    hash: tx,
    id: signal.id,
    tickLower: signal.tickLower,
    tickUpper: signal.tickUpper,
    deadline: signal.deadline,
    signer,
    relayer,
  };
}
