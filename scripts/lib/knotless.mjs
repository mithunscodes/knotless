// Knotless-specific encoding: member wallet keys and proofs, family
// constructor arguments, and family approvals as CAP-71 delegate trees.
import {
  Address,
  authorizeEntry,
  buildWithDelegatesEntry,
  inspectAuthEntry,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";

/** The address an authorization entry is for, or null for the source account. */
const authorizer = (entry) => inspectAuthEntry(entry).address;

const sym = (s) => xdr.ScVal.scvSymbol(s);
const bytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));

/** `Signer::Ed25519(public_key)` for a member wallet. */
export const ed25519Signer = (kp) => xdr.ScVal.scvVec([sym("Ed25519"), bytes(kp.rawPublicKey())]);

/** `Proof::Ed25519(public_key, signature)` over a 32-byte payload. */
export const ed25519Proof = (kp, payload) =>
  xdr.ScVal.scvVec([sym("Ed25519"), bytes(kp.rawPublicKey()), bytes(kp.sign(Buffer.from(payload)))]);

/** A token -> i128 map as an ScVal. Map keys must be sorted. */
function tokenMap(amounts) {
  return xdr.ScVal.scvMap(
    Object.entries(amounts)
      .map(([token, amount]) => ({ key: Address.fromString(token).toScVal(), amount }))
      .sort((a, b) => Buffer.compare(a.key.toXDR(), b.key.toXDR()))
      .map(({ key, amount }) => new xdr.ScMapEntry({ key, val: nativeToScVal(amount, { type: "i128" }) })),
  );
}

/** Constructor arguments for the family account. */
export function familyArgs({ members, threshold, soloLimits, paymentCaps = {}, windowSecs, leafCodes }) {
  return [
    xdr.ScVal.scvVec(members.map((m) => Address.fromString(m).toScVal())),
    xdr.ScVal.scvU32(threshold),
    tokenMap(soloLimits),
    tokenMap(paymentCaps),
    nativeToScVal(windowSecs, { type: "u64" }),
    xdr.ScVal.scvVec(leafCodes.map((h) => bytes(h))),
  ];
}

/**
 * Returns an `authorize` callback for `sendWithAuth` that approves the
 * family's entry with `approvers` ({ wallet, keypair }). The family holds no
 * key: its entry becomes ADDRESS_WITH_DELEGATES, and each member's wallet
 * signs the same payload with its own key.
 */
export function familyApproval(net, family, approvers) {
  return async (entries, until) =>
    Promise.all(
      entries.map(async (entry) => {
        if (authorizer(entry) !== family) return entry;
        let signed = buildWithDelegatesEntry({
          entry,
          validUntilLedgerSeq: until,
          delegates: approvers.map((a) => ({ address: a.wallet })),
        });
        for (const a of approvers) {
          signed = await authorizeEntry(
            signed,
            async (_preimage, payload) => ({ signatureScVal: ed25519Proof(a.keypair, payload) }),
            until,
            net.passphrase,
            a.wallet,
          );
        }
        return signed;
      }),
    );
}

/** Returns an `authorize` callback for a member wallet acting for itself. */
export function walletSelfApproval(net, wallet, keypair) {
  return async (entries, until) =>
    Promise.all(
      entries.map((entry) =>
        authorizer(entry) !== wallet
          ? entry
          : authorizeEntry(
              entry,
              async (_preimage, payload) => ({ signatureScVal: ed25519Proof(keypair, payload) }),
              until,
              net.passphrase,
            ),
      ),
    );
}

export const FAMILY_ERRORS = {
  1: "NoApprovals",
  2: "NotAMember",
  3: "LoopRisk",
  4: "NeedsMoreApprovals",
  5: "InvalidThreshold",
  6: "AlreadyMember",
  7: "UnknownMember",
  8: "LimitReached",
  9: "InvalidAmount",
};
