import { describe, expect, it } from "vitest";
import {
  concat,
  createWalletClient,
  encodeAbiParameters,
  hashMessage,
  http,
  keccak256,
  numberToHex,
  pad,
  parseAbiParameters,
  recoverAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { computeSignalHash, createOmegaClient, recoverSignalSigner } from "../src";

const AUTOPILOT: Address = "0x00000000000000000000000000000000000A0710";
const base = {
  chainId: 1301,
  autopilot: AUTOPILOT,
  id: 4n,
  nonce: 7n,
  tickLower: -887220,
  tickUpper: -120,
  deadline: 1_900_000_000n,
};

/** One 32-byte ABI word, built by hand (two's complement for negatives). */
const word = (v: bigint | number, signed = false): Hex => numberToHex(v, { size: 32, signed });

describe("computeSignalHash", () => {
  it("is keccak256 of seven 32-byte words, in the contract's order", () => {
    const packed = concat([
      word(base.chainId),
      pad(AUTOPILOT, { size: 32 }),
      word(base.id),
      word(base.nonce),
      word(base.tickLower, true),
      word(base.tickUpper, true),
      word(base.deadline),
    ]);
    expect(packed.length).toBe(2 + 7 * 64);
    expect(computeSignalHash(base)).toBe(keccak256(packed));
  });

  it("matches viem's abi.encode of the Solidity signature", () => {
    const encoded = encodeAbiParameters(
      parseAbiParameters(
        "uint256 chainid, address autopilot, uint256 id, uint64 nonce, int24 tickLower, int24 tickUpper, uint64 deadline",
      ),
      [1301n, AUTOPILOT, base.id, base.nonce, base.tickLower, base.tickUpper, base.deadline],
    );
    expect(computeSignalHash(base)).toBe(keccak256(encoded));
  });

  it("sign-extends negative ticks", () => {
    const packed = concat([word(1), pad(AUTOPILOT, { size: 32 }), word(1), word(0), word(-60, true), word(60), word(1)]);
    expect(word(-60, true)).toBe("0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc4");
    expect(
      computeSignalHash({ chainId: 1, autopilot: AUTOPILOT, id: 1n, nonce: 0n, tickLower: -60, tickUpper: 60, deadline: 1n }),
    ).toBe(keccak256(packed));
  });

  it("changes with every field", () => {
    const h = computeSignalHash(base);
    const variants = [
      { ...base, chainId: 31337 },
      { ...base, autopilot: "0x00000000000000000000000000000000000A0711" as Address },
      { ...base, id: 5n },
      { ...base, nonce: 8n },
      { ...base, tickLower: base.tickLower + 60 },
      { ...base, tickUpper: base.tickUpper + 60 },
      { ...base, deadline: base.deadline + 1n },
    ];
    const hashes = new Set([h, ...variants.map(computeSignalHash)]);
    expect(hashes.size).toBe(variants.length + 1);
  });

  it("refuses ticks that do not fit int24", () => {
    expect(() => computeSignalHash({ ...base, tickLower: 2 ** 23 })).toThrow();
  });
});

describe("signature round trip", () => {
  const account = privateKeyToAccount(generatePrivateKey());

  it("a personal_sign over the hash recovers to the signer, as OpenZeppelin's ECDSA would", async () => {
    const hash = computeSignalHash(base);
    const signature = await account.signMessage({ message: { raw: hash } });
    expect(signature.length).toBe(2 + 65 * 2);
    expect(await recoverSignalSigner(hash, signature)).toBe(account.address);
    // the contract's own path: ecrecover(toEthSignedMessageHash(hash))
    const digest = keccak256(concat(["0x19457468657265756d205369676e6564204d6573736167653a0a3332", hash]));
    expect(digest).toBe(hashMessage({ raw: hash }));
    expect(await recoverAddress({ hash: digest, signature })).toBe(account.address);
  });

  it("a signature over one range does not recover to the signer for another", async () => {
    const signature = await account.signMessage({ message: { raw: computeSignalHash(base) } });
    const other = computeSignalHash({ ...base, tickUpper: base.tickUpper + 60 });
    expect(await recoverSignalSigner(other, signature)).not.toBe(account.address);
  });

  it("client.signRange signs the hash the autopilot reports", async () => {
    const calls: string[] = [];
    const publicClient = {
      readContract: async (p: { functionName: string; address: Address; args: readonly unknown[] }) => {
        calls.push(p.functionName);
        expect(p.functionName).toBe("signalHash");
        expect(p.address).toBe(AUTOPILOT);
        const [id, tickLower, tickUpper, deadline] = p.args as [bigint, number, number, bigint];
        return computeSignalHash({ ...base, id, tickLower, tickUpper, deadline });
      },
    } as unknown as PublicClient;
    const walletClient = createWalletClient({ account, transport: http("http://127.0.0.1:1") });
    const omega = createOmegaClient({
      publicClient,
      walletClient,
      deployment: { hook: AUTOPILOT, vault: AUTOPILOT, lens: AUTOPILOT, autopilot: AUTOPILOT },
    });
    const signature = await omega.signRange({ id: 4, tickLower: -600, tickUpper: 660, deadline: base.deadline });
    expect(calls).toEqual(["signalHash"]);
    const expected = computeSignalHash({ ...base, tickLower: -600, tickUpper: 660 });
    expect(await recoverSignalSigner(expected, signature)).toBe(account.address);
  });
});
