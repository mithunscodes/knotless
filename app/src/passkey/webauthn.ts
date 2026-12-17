// Passkeys (WebAuthn, P-256) as Stellar signers.
//
// A member wallet stores a passkey's uncompressed public key and checks each
// assertion on chain with `secp256r1_verify`. The challenge we ask the
// authenticator to sign is the 32-byte Soroban authorization payload, so the
// browser's client data carries it as base64url, which the wallet checks.
import { decodeCbor } from "./cbor";

/** Order of the P-256 group. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_N = P256_N >> 1n;

/** DER prefix of a P-256 SubjectPublicKeyInfo, before the 65-byte point. */
const P256_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce,
  0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

export interface NewPasskey {
  credentialId: Uint8Array;
  /** SEC-1 uncompressed point: 0x04 || x || y. */
  publicKey: Uint8Array;
}

export interface Assertion {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** Compact r || s with s in low form, as the host's secp256r1_verify wants. */
  signature: Uint8Array;
}

export function passkeysSupported(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";
}

/** Creates a passkey for this site. The browser asks the person to confirm. */
export async function createPasskey(userName: string, displayName: string): Promise<NewPasskey> {
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Knotless" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: userName, displayName },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }], // ES256: P-256 with SHA-256
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      attestation: "none",
      timeout: 120_000,
    },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error("No passkey was created.");
  const response = credential.response as AuthenticatorAttestationResponse;
  return { credentialId: new Uint8Array(credential.rawId), publicKey: publicKeyOf(response) };
}

/** Asks the passkey to sign `challenge`. The browser asks the person to confirm. */
export async function signWithPasskey(credentialId: Uint8Array, challenge: Uint8Array): Promise<Assertion> {
  const credential = await navigator.credentials.get({
    publicKey: {
      challenge: Uint8Array.from(challenge),
      allowCredentials: [{ type: "public-key", id: Uint8Array.from(credentialId) }],
      userVerification: "required",
      timeout: 120_000,
    },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error("The passkey did not sign.");
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    authenticatorData: new Uint8Array(response.authenticatorData),
    clientDataJSON: new Uint8Array(response.clientDataJSON),
    signature: derToCompactLowS(new Uint8Array(response.signature)),
  };
}

/**
 * Asks any passkey this site has on the device to sign `challenge`: the
 * browser lets the person pick one. Used when this browser doesn't know
 * which passkey belongs to whom, e.g. on the phone of a member who opened
 * an approval link.
 */
export async function signWithAnyPasskey(challenge: Uint8Array): Promise<Assertion> {
  const credential = await navigator.credentials.get({
    publicKey: { challenge: Uint8Array.from(challenge), userVerification: "required", timeout: 120_000 },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error("The passkey did not sign.");
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    authenticatorData: new Uint8Array(response.authenticatorData),
    clientDataJSON: new Uint8Array(response.clientDataJSON),
    signature: derToCompactLowS(new Uint8Array(response.signature)),
  };
}

/**
 * Whether `publicKey` made this assertion: the same check the member wallet
 * runs on chain (minus the client data checks), done here with WebCrypto to
 * find which of a wallet's passkeys signed.
 */
export async function verifyAssertion(publicKey: Uint8Array, assertion: Assertion): Promise<boolean> {
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(assertion.clientDataJSON)));
  const signed = concatBytes(assertion.authenticatorData, clientHash);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Uint8Array.from(assertion.signature), Uint8Array.from(signed));
}

/** The new credential's public key, from SPKI if the browser offers it, else from COSE. */
function publicKeyOf(response: AuthenticatorAttestationResponse): Uint8Array {
  const spki = response.getPublicKey?.();
  if (spki) return publicKeyFromSpki(new Uint8Array(spki));
  const attestation = decodeCbor(new Uint8Array(response.attestationObject)) as Map<unknown, unknown>;
  return publicKeyFromAuthData(attestation.get("authData") as Uint8Array);
}

export function publicKeyFromSpki(spki: Uint8Array): Uint8Array {
  const prefixOk = spki.length === 91 && P256_SPKI_PREFIX.every((b, i) => spki[i] === b);
  if (!prefixOk || spki[26] !== 0x04) throw new Error("This passkey does not use a P-256 key.");
  return spki.slice(26);
}

/**
 * Reads the COSE key from authenticator data with attested credential data:
 * rpIdHash (32) | flags (1) | signCount (4) | aaguid (16) | idLen (2) | id | COSE key.
 */
export function publicKeyFromAuthData(authData: Uint8Array): Uint8Array {
  const flags = authData[32];
  if (!(flags & 0x40)) throw new Error("The passkey returned no public key.");
  const idLen = (authData[53] << 8) | authData[54];
  const cose = decodeCbor(authData.slice(55 + idLen)) as Map<number, unknown>;
  const x = cose.get(-2) as Uint8Array | undefined;
  const y = cose.get(-3) as Uint8Array | undefined;
  if (cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1 || x?.length !== 32 || y?.length !== 32) {
    throw new Error("This passkey does not use a P-256 key.");
  }
  return concatBytes(Uint8Array.of(0x04), x, y);
}

/**
 * Converts an ASN.1 DER ECDSA signature to compact r || s, and moves s to
 * low form (s <= n/2). Authenticators may return either form; the Soroban
 * host only accepts low S.
 */
export function derToCompactLowS(der: Uint8Array): Uint8Array {
  let i = 0;
  const fail = () => {
    throw new Error("Malformed passkey signature.");
  };
  if (der[i++] !== 0x30) fail();
  const seqLen = der[i++];
  if (seqLen & 0x80 || i + seqLen !== der.length) fail();
  const integer = (): bigint => {
    if (der[i++] !== 0x02) fail();
    const len = der[i++];
    if (len === 0 || len > 33 || i + len > der.length) fail();
    const value = der.slice(i, i + len).reduce((acc, b) => (acc << 8n) | BigInt(b), 0n);
    i += len;
    return value;
  };
  const r = integer();
  let s = integer();
  if (i !== der.length || r === 0n || s === 0n || r >= P256_N || s >= P256_N) fail();
  if (s > HALF_N) s = P256_N - s;
  return concatBytes(bigTo32(r), bigTo32(s));
}

function bigTo32(n: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export function fromHex(hex: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/i.test(hex)) throw new Error("Not hex");
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
}
