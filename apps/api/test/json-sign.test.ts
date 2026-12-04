import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { stringifyJson } from "../src/json";
import { SIGNATURE_HEADER, signatureHeader, signPayload, verifySignature } from "../src/webhooks/sign";

describe("stringifyJson", () => {
  it("writes bigints as decimal strings, at any depth, without losing precision", () => {
    const big = 2n ** 256n - 1n;
    const json = stringifyJson({ a: 1n, nested: { list: [big, -5n, 3] }, s: "x", n: null, b: true });
    expect(JSON.parse(json)).toEqual({
      a: "1",
      nested: { list: ["115792089237316195423570985008687907853269984665640564039457584007913129639935", "-5", 3] },
      s: "x",
      n: null,
      b: true,
    });
  });

  it("handles a bare bigint and viem-style readonly tuples", () => {
    expect(stringifyJson(9007199254740993n)).toBe('"9007199254740993"');
    expect(stringifyJson([true, 1n] as const)).toBe('[true,"1"]');
  });

  it("plain JSON.stringify would have thrown", () => {
    expect(() => JSON.stringify({ a: 1n })).toThrow(TypeError);
  });
});

describe("webhook signatures", () => {
  const secret = "whsec_test";
  const body = '{"type":"Rebalance","strategyIds":["4"]}';

  it("is HMAC-SHA256 of `${timestamp}.${body}` in hex", () => {
    const expected = createHmac("sha256", secret).update(`1700000000.${body}`).digest("hex");
    expect(signPayload(secret, 1_700_000_000, body)).toBe(expected);
    expect(signatureHeader(secret, 1_700_000_000, body)).toBe(`t=1700000000,v1=${expected}`);
    expect(SIGNATURE_HEADER).toBe("x-omegafi-signature");
  });

  it("matches a known vector", () => {
    // RFC 4231 test case 2
    expect(createHmac("sha256", "Jefe").update("what do ya want for nothing?").digest("hex")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
    expect(signPayload("Jefe", 1, "x")).toBe(createHmac("sha256", "Jefe").update("1.x").digest("hex"));
  });

  it("verifies a fresh signature", () => {
    const header = signatureHeader(secret, 1_700_000_000, body);
    expect(verifySignature(secret, header, body, { nowSec: 1_700_000_100 })).toBe(true);
  });

  it("rejects a changed body, a wrong secret, a stale timestamp and junk", () => {
    const header = signatureHeader(secret, 1_700_000_000, body);
    const at = { nowSec: 1_700_000_000 };
    expect(verifySignature(secret, header, body + " ", at)).toBe(false);
    expect(verifySignature("whsec_other", header, body, at)).toBe(false);
    expect(verifySignature(secret, header, body, { nowSec: 1_700_000_301 })).toBe(false);
    expect(verifySignature(secret, header.replace("t=1700000000", "t=1700000001"), body, at)).toBe(false);
    expect(verifySignature(secret, undefined, body, at)).toBe(false);
    expect(verifySignature(secret, "v1=abc", body, at)).toBe(false);
    expect(verifySignature(secret, "t=1700000000,v1=zz", body, at)).toBe(false);
  });
});
