import {
  encodeAbiParameters,
  keccak256,
  recoverMessageAddress,
  type Address,
  type Hex,
} from "viem";

/** A range a strategy's manager wants applied, as it is signed and relayed. */
export type Signal = {
  /** Strategy id. */
  id: bigint;
  tickLower: number;
  tickUpper: number;
  /** Unix seconds after which the autopilot refuses the signal. */
  deadline: bigint;
};

export type SignedSignal = Signal & { signature: Hex };

export type SignalHashParams = Signal & {
  chainId: number | bigint;
  /** CuratorAutopilot address. */
  autopilot: Address;
  /** `autopilot.signalNonce(id)` at the time of signing. It goes up by one with every applied signal. */
  nonce: bigint;
};

/**
 * Reproduces `CuratorAutopilot.signalHash` offline:
 * keccak256(abi.encode(block.chainid, address(autopilot), id, signalNonce[id], tickLower, tickUpper, deadline)).
 *
 * The signer signs this hash with personal_sign (EIP-191), i.e. `signMessage({ message: { raw: hash } })`.
 * Prefer `client.signRange`, which reads the hash from the contract so the nonce cannot be stale.
 */
export function computeSignalHash(p: SignalHashParams): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint64" },
        { type: "int24" },
        { type: "int24" },
        { type: "uint64" },
      ],
      [BigInt(p.chainId), p.autopilot, p.id, p.nonce, p.tickLower, p.tickUpper, p.deadline],
    ),
  );
}

/**
 * The address that signed `hash` with personal_sign. The autopilot accepts a signal only when this equals
 * `signerOf(id)`. Note the autopilot (OpenZeppelin ECDSA) accepts only 65-byte signatures with a low `s`.
 */
export function recoverSignalSigner(hash: Hex, signature: Hex): Promise<Address> {
  return recoverMessageAddress({ message: { raw: hash }, signature });
}
