// The contracts this app deploys, their constructor arguments, and how the
// app approves on behalf of a family (a CAP-71 delegate tree) or of one
// member's own wallet.
import {
  Address,
  authorizeEntry,
  buildWithDelegatesEntry,
  inspectAuthEntry,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import type { Authorize } from "../stellar/chain";
import { proofVal, type MemberKey } from "./keys";

// Built by `make build` at the repo root; Vite bundles the exact bytes.
import familyWasmUrl from "../../../target/wasm32v1-none/release/knotless_family.wasm?url";
import memberWalletWasmUrl from "../../../target/wasm32v1-none/release/knotless_member_wallet.wasm?url";
import naiveDelegatorWasmUrl from "../../../loop-lab/target/wasm32v1-none/release/loop_lab_naive_delegator.wasm?url";
import ozWalletWasmUrl from "../../../loop-lab/target/wasm32v1-none/release/loop_lab_oz_wallet.wasm?url";

export const WASM = {
  family: familyWasmUrl,
  memberWallet: memberWalletWasmUrl,
  naiveDelegator: naiveDelegatorWasmUrl,
  ozWallet: ozWalletWasmUrl,
} as const;

export async function loadWasm(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load contract code (${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

export const DAY_SECS = 86_400n;

export interface FamilyRules {
  members: string[];
  threshold: number;
  /** Solo budget per token contract, in the token's smallest unit. */
  soloLimits: Record<string, bigint>;
  /** Most one solo payment may move, per token contract. */
  paymentCaps?: Record<string, bigint>;
  windowSecs: bigint;
  /** Wasm hashes of vetted leaf wallets. */
  leafCodes: Uint8Array[];
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** A token -> i128 map as an ScVal. Map keys must be sorted. */
function tokenMap(amounts: Record<string, bigint>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.entries(amounts)
      .map(([token, amount]) => ({ key: Address.fromString(token).toScVal(), amount }))
      .sort((a, b) => compareBytes(a.key.toXDR(), b.key.toXDR()))
      .map(({ key, amount }) => new xdr.ScMapEntry({ key, val: nativeToScVal(amount, { type: "i128" }) })),
  );
}

/** The family account's constructor arguments. */
export function familyArgs(rules: FamilyRules): xdr.ScVal[] {
  return [
    xdr.ScVal.scvVec(rules.members.map((m) => Address.fromString(m).toScVal())),
    xdr.ScVal.scvU32(rules.threshold),
    tokenMap(rules.soloLimits),
    tokenMap(rules.paymentCaps ?? {}),
    nativeToScVal(rules.windowSecs, { type: "u64" }),
    xdr.ScVal.scvVec(rules.leafCodes.map((h) => xdr.ScVal.scvBytes(h))),
  ];
}

export interface Approver {
  name: string;
  wallet: string;
  key: MemberKey;
}

const authorizer = (entry: xdr.SorobanAuthorizationEntry) => inspectAuthEntry(entry).address;

/**
 * Approves the family's authorization entry with `approvers`. The family
 * holds no key: its entry becomes ADDRESS_WITH_DELEGATES, naming each
 * approver's wallet, and every wallet signs the same payload with its own
 * key. The family's `__check_auth` checks the approvers against its rules
 * and hands each one to its wallet with `delegate_auth`.
 *
 * Approvers sign one after another, so passkey prompts never overlap.
 * `onSign` is told who is about to sign.
 */
export function familyApproval(
  passphrase: string,
  family: string,
  approvers: Approver[],
  onSign: (approver: Approver) => void = () => {},
): Authorize {
  return async (entries, validUntil) => {
    const out: xdr.SorobanAuthorizationEntry[] = [];
    for (const entry of entries) {
      if (authorizer(entry) !== family) {
        out.push(entry);
        continue;
      }
      let signed = buildWithDelegatesEntry({
        entry,
        validUntilLedgerSeq: validUntil,
        delegates: approvers.map((a) => ({ address: a.wallet })),
      });
      for (const approver of approvers) {
        onSign(approver);
        signed = await authorizeEntry(
          signed,
          async (_preimage, payload) => ({ signatureScVal: await proofVal(approver.key, payload) }),
          validUntil,
          passphrase,
          approver.wallet,
        );
      }
      out.push(signed);
    }
    return out;
  };
}

/** Approves a member wallet's own entry (e.g. adding a key) with one of its keys. */
export function walletApproval(passphrase: string, wallet: string, key: MemberKey): Authorize {
  return async (entries, validUntil) => {
    const out: xdr.SorobanAuthorizationEntry[] = [];
    for (const entry of entries) {
      out.push(
        authorizer(entry) !== wallet
          ? entry
          : await authorizeEntry(
              entry,
              async (_preimage, payload) => ({ signatureScVal: await proofVal(key, payload) }),
              validUntil,
              passphrase,
            ),
      );
    }
    return out;
  };
}

export const FAMILY_ERRORS: Record<number, string> = {
  1: "No member approved it.",
  2: "That wallet is not a member of this family.",
  3: "Refused by the loop guard: that wallet's code is not a vetted leaf wallet, so it could approve with no signature at all.",
  4: "One person can't approve this alone: it's more than what's left of today's allowance (or it isn't a plain payment). Another member needs to approve.",
  5: "That would leave too few members to reach the approval threshold.",
  6: "That wallet is already a member.",
  7: "That wallet is not a member.",
  8: "The family has reached a limit (10 members, 8 budgeted tokens, 16 vetted codes).",
  9: "That amount is not allowed.",
  10: "One person can't approve this alone: it's over the limit for one payment. Another member needs to approve.",
};

export const WALLET_ERRORS: Record<number, string> = {
  1: "the wallet does not know that key (it was removed, or never added)",
  2: "that key is already on the wallet",
  3: "a wallet must keep at least one key",
  4: "the wallet already has 10 keys",
  10: "the passkey's client data is too long",
  11: "the passkey response is not a sign-in assertion",
  12: "the passkey signed a different challenge",
  13: "the passkey's authenticator data is too short",
  14: "the passkey did not report user presence",
  15: "the passkey did not report user verification (Face ID, fingerprint or PIN)",
};
