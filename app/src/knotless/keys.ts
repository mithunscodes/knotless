// A member's keys, and how they become the member wallet's `Signer` and
// `Proof` values (see contracts/member-wallet/src/lib.rs).
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { createPasskey, fromBase64Url, fromHex, signWithPasskey, toBase64Url, toHex, type Assertion } from "../passkey/webauthn";

export type KeyKind = "passkey" | "ed25519";

interface KeyBase {
  /** Where the key lives, for people: "Asha's phone". */
  label: string;
}

/** A passkey. Its private key never leaves the authenticator. */
export interface PasskeyKey extends KeyBase {
  kind: "passkey";
  credentialId: string; // base64url
  publicKey: string; // hex, 65 bytes
}

/**
 * A demo key kept in this browser's storage, for trying Knotless without
 * passkey prompts. Testnet only: anyone with access to this browser has it.
 */
export interface DemoKey extends KeyBase {
  kind: "ed25519";
  secret: string;
}

export type MemberKey = PasskeyKey | DemoKey;

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(b);

export async function createKey(kind: KeyKind, owner: string, label: string): Promise<MemberKey> {
  if (kind === "ed25519") return { kind, label, secret: Keypair.random().secret() };
  const passkey = await createPasskey(`${owner} · Knotless family`, owner);
  return {
    kind,
    label,
    credentialId: toBase64Url(passkey.credentialId),
    publicKey: toHex(passkey.publicKey),
  };
}

/** The wallet's `Signer` for this key. */
export function signerVal(key: MemberKey): xdr.ScVal {
  return key.kind === "passkey"
    ? xdr.ScVal.scvVec([sym("Passkey"), bytes(fromHex(key.publicKey))])
    : xdr.ScVal.scvVec([sym("Ed25519"), bytes(Keypair.fromSecret(key.secret).rawPublicKey())]);
}

/** Two keys are the same signer. */
export const sameKey = (a: MemberKey, b: MemberKey) => signerVal(a).toXDR("hex") === signerVal(b).toXDR("hex");

/**
 * Signs a 32-byte authorization payload and returns the wallet's `Proof`.
 * For a passkey, the browser asks the person to confirm.
 */
export async function proofVal(key: MemberKey, payload: Uint8Array): Promise<xdr.ScVal> {
  if (key.kind === "ed25519") {
    const kp = Keypair.fromSecret(key.secret);
    return xdr.ScVal.scvVec([sym("Ed25519"), bytes(kp.rawPublicKey()), bytes(kp.sign(payload))]);
  }
  const assertion = await signWithPasskey(fromBase64Url(key.credentialId), payload);
  return passkeyProof(fromHex(key.publicKey), assertion);
}

/** `Proof::Passkey(public_key, WebAuthnSignature)` for an assertion. */
export function passkeyProof(publicKey: Uint8Array, assertion: Assertion): xdr.ScVal {
  // `WebAuthnSignature` is a struct: a map with its field names in order.
  const webauthn = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: sym("authenticator_data"), val: bytes(assertion.authenticatorData) }),
    new xdr.ScMapEntry({ key: sym("client_data_json"), val: bytes(assertion.clientDataJSON) }),
    new xdr.ScMapEntry({ key: sym("signature"), val: bytes(assertion.signature) }),
  ]);
  return xdr.ScVal.scvVec([sym("Passkey"), bytes(publicKey), webauthn]);
}
