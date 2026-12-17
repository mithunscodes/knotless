// Approval requests: one member starts a family payment and signs their
// part; the link carries the half-signed authorization to the others, who
// approve from their own devices.
//
// This works because of how native delegation signs: every wallet in the
// delegate tree signs the same payload (the family's authorization,
// address-bound, with its nonce and expiry), so the signatures can be
// gathered on different devices, in any order. The link holds nothing
// secret: without the other members' passkeys it can't move anything, and
// it stops working at its expiry ledger or once used.
import {
  Address,
  authorizeEntry,
  buildAuthorizationEntryPreimage,
  buildInvocationTree,
  buildWithDelegatesEntry,
  hash,
  inspectAuthEntry,
  type ExecuteInvocation,
  type Keypair,
  xdr,
} from "@stellar/stellar-sdk";
import { fromBase64Url, signWithAnyPasskey, toBase64Url, verifyAssertion } from "../passkey/webauthn";
import { transferOp, type Chain, type Sent } from "../stellar/chain";
import type { NetworkName } from "../stellar/network";
import { approverOf, castOf, explain, keyWord } from "./flows";
import { passkeyProof, proofVal, type MemberKey } from "./keys";
import type { FamilyRecord, Member } from "./store";
import type { Steps } from "./steps";

/** How long a request stays valid: about 12 hours of 5-second ledgers. */
export const REQUEST_TTL_LEDGERS = 8_640;

export interface ApprovalRequest {
  network: NetworkName;
  /** The family's ADDRESS_WITH_DELEGATES entry, partly signed. */
  entry: xdr.SorobanAuthorizationEntry;
  /** Labels for the entry's approvers, in the entry's order. Never trusted. */
  approverNames: string[];
  /** Label for the payee. Never trusted. */
  payeeName: string;
  /** Who started the request, as the sender wrote it. */
  from: string;
}

const MAX_LABEL = 40;
const label = (v: unknown) => (typeof v === "string" ? v.slice(0, MAX_LABEL) : "");

/**
 * Packs a request for a link: version, network, the entry's XDR, then a
 * little JSON of labels, base64url once. About 1.1 kB for a two-member
 * payment, small enough for a QR code.
 */
export function encodeRequest(request: ApprovalRequest): string {
  const entry = request.entry.toXDR();
  const labels = new TextEncoder().encode(JSON.stringify({ a: request.approverNames, t: request.payeeName, f: request.from }));
  const out = new Uint8Array(4 + entry.length + labels.length);
  out.set([1, request.network === "local" ? 1 : 0, entry.length >> 8, entry.length & 0xff]);
  out.set(entry, 4);
  out.set(labels, 4 + entry.length);
  return toBase64Url(out);
}

export function decodeRequest(text: string): ApprovalRequest {
  const bad = () => new Error("This is not a Knotless approval link, or it was cut short.");
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(text);
  } catch {
    throw bad();
  }
  const length = (bytes[2] << 8) | bytes[3];
  if (bytes.length < 4 + length || bytes[0] !== 1 || bytes[1] > 1) throw bad();
  try {
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(bytes.slice(4, 4 + length));
    const labels = JSON.parse(new TextDecoder().decode(bytes.slice(4 + length)) || "{}") as { a?: unknown[]; t?: unknown; f?: unknown };
    return {
      network: bytes[1] === 1 ? "local" : "testnet",
      entry,
      approverNames: Array.isArray(labels.a) ? labels.a.map(label) : [],
      payeeName: label(labels.t),
      from: label(labels.f) || "A family member",
    };
  } catch {
    throw bad();
  }
}

/** A link to this app's approval page for `request`. */
export function requestUrl(request: ApprovalRequest): string {
  const url = new URL(location.href);
  url.search = request.network === "local" ? "?network=local" : "";
  url.hash = `#/approve/${encodeRequest(request)}`;
  return url.toString();
}

/** What an entry authorizes, read from the entry itself. */
export interface RequestDetails {
  family: string;
  nonce: bigint;
  validUntil: number;
  call: ExecuteInvocation;
  /** Set when the call is a plain transfer out of the family. */
  transfer: { token: string; to: string; amount: bigint } | null;
  /** Calls the authorized call makes in turn, which this approval also covers. */
  nestedCalls: number;
  approvers: { wallet: string; signed: boolean }[];
}

export function describe(entry: xdr.SorobanAuthorizationEntry): RequestDetails {
  const info = inspectAuthEntry(entry);
  if (info.credentialType !== "addressWithDelegates" || !info.address || info.nonce === null || info.signatureExpirationLedger === null) {
    throw new Error("This link does not hold a family approval.");
  }
  const tree = buildInvocationTree(info.invocation);
  if (tree.type !== "execute") throw new Error("This link asks to create a contract, which Knotless never asks for.");
  const call = tree.args as ExecuteInvocation;
  const [from, to, amount] = call.args as [unknown, unknown, unknown];
  const transfer =
    call.function === "transfer" && call.args.length === 3 && from === info.address && typeof to === "string" && typeof amount === "bigint"
      ? { token: call.source, to, amount }
      : null;
  return {
    family: info.address,
    nonce: info.nonce,
    validUntil: info.signatureExpirationLedger,
    call,
    transfer,
    nestedCalls: tree.invocations.length,
    approvers: info.signers.slice(1).map((s) => ({ wallet: s.address, signed: s.signed })),
  };
}

/** The 32-byte payload every wallet in the entry signs. */
export function payloadOf(entry: xdr.SorobanAuthorizationEntry, passphrase: string): Uint8Array {
  const { signatureExpirationLedger } = inspectAuthEntry(entry);
  return hash(buildAuthorizationEntryPreimage(entry, signatureExpirationLedger ?? 0, passphrase).toXDR());
}

// ----- Starting a request -----

export interface StartedRequest {
  request: ApprovalRequest;
  details: RequestDetails;
}

/**
 * Prepares a family payment that `approvers` must approve, and signs it here
 * for `signHere` (who must be among them). The rest approve from the link.
 */
export async function startPaymentRequest(
  chain: Chain,
  payer: Keypair,
  record: FamilyRecord,
  payment: { to: string; toName: string; amount: bigint; approvers: Member[]; signHere: Member[] },
  steps: Steps,
): Promise<StartedRequest> {
  const passphrase = chain.network.passphrase;
  const { unsigned, validUntil } = await steps.run("Prepare the payment", async () => {
    const { entries } = await chain.prepareCall(payer, transferOp(record.token, record.family, payment.to, payment.amount));
    const familyEntry = entries.find((e) => inspectAuthEntry(e).address === record.family);
    if (!familyEntry) throw new Error("The payment needs no approval from the family account.");
    const validUntil = (await chain.latestLedger()) + REQUEST_TTL_LEDGERS;
    const delegates = payment.approvers.map((m) => ({ address: m.wallet }));
    return { unsigned: buildWithDelegatesEntry({ entry: familyEntry, validUntilLedgerSeq: validUntil, delegates }), validUntil };
  });
  let entry = unsigned;
  for (const member of payment.signHere) {
    const key = member.keys[0];
    entry = await steps.run(`${member.name} approves with the ${keyWord(key)} on ${key.label}`, () =>
      authorizeEntry(entry, async (_preimage, payload) => ({ signatureScVal: await proofVal(key, payload) }), validUntil, passphrase, member.wallet),
    );
  }
  const details = describe(entry);
  const nameOf = (wallet: string) => record.members.find((m) => m.wallet === wallet)?.name ?? "";
  const request: ApprovalRequest = {
    network: chain.network.name,
    entry,
    approverNames: details.approvers.map((a) => nameOf(a.wallet)),
    payeeName: payment.toName,
    from: payment.signHere.map((m) => m.name).join(" and "),
  };
  steps.note(`Waiting for ${payment.approvers.filter((m) => !payment.signHere.includes(m)).map((m) => m.name).join(" and ")}: send them the link`);
  return { request, details };
}

/** Whether the request's nonce was used: its transaction went through. */
export async function requestUsed(chain: Chain, details: RequestDetails): Promise<boolean> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(details.family).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: details.nonce })),
      durability: xdr.ContractDataDurability.temporary,
    }),
  );
  const { entries } = await chain.server.getLedgerEntries(key);
  return entries.length > 0;
}

// ----- Approving a request -----

/** A key this browser holds for one of the wallets the request waits for. */
export interface LocalSigner {
  name: string;
  wallet: string;
  key: MemberKey;
}

export function localSigners(details: RequestDetails, record: FamilyRecord | null): LocalSigner[] {
  if (!record || record.family !== details.family) return [];
  const waiting = new Set(details.approvers.filter((a) => !a.signed).map((a) => a.wallet));
  return record.members.filter((m) => waiting.has(m.wallet)).map((m) => approverOf(m));
}

/**
 * Adds one approval to the entry: with a key this browser holds, or else
 * with whichever passkey the person picks, matched to a waiting wallet by
 * checking the assertion against each wallet's passkeys on chain.
 */
export async function approve(
  chain: Chain,
  reader: string,
  entry: xdr.SorobanAuthorizationEntry,
  signer: LocalSigner | null,
  steps: Steps,
): Promise<{ entry: xdr.SorobanAuthorizationEntry; wallet: string }> {
  const passphrase = chain.network.passphrase;
  const details = describe(entry);
  const payload = payloadOf(entry, passphrase);
  let wallet: string;
  let proof: xdr.ScVal;
  if (signer) {
    wallet = signer.wallet;
    proof = await steps.run(`${signer.name} approves with the ${keyWord(signer.key)} on ${signer.key.label}`, () => proofVal(signer.key, payload));
  } else {
    const assertion = await steps.run("Approve with your passkey", () => signWithAnyPasskey(payload));
    const match = await steps.run("Find which member wallet that passkey unlocks", async () => {
      for (const { wallet, signed } of details.approvers) {
        if (signed) continue;
        const signers = await chain.read<[string, Uint8Array][]>(reader, wallet, "signers");
        for (const [kind, publicKey] of signers) {
          if (kind === "Passkey" && (await verifyAssertion(publicKey, assertion))) return { wallet, publicKey };
        }
      }
      throw new Error("That passkey isn't a key of any wallet this request is waiting for.");
    });
    wallet = match.wallet;
    proof = passkeyProof(match.publicKey, assertion);
  }
  const signed = await authorizeEntry(entry, async () => ({ signatureScVal: proof }), details.validUntil, passphrase, wallet);
  return { entry: signed, wallet };
}

/** Submits the request's call with its fully approved entry. */
export async function submitRequest(chain: Chain, payer: Keypair, entry: xdr.SorobanAuthorizationEntry, record: FamilyRecord | null, steps: Steps): Promise<Sent> {
  const fn = inspectAuthEntry(entry).invocation.function;
  if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("This request is not a contract call.");
  const step = steps.begin("Stellar checks the approvals and settles it");
  try {
    const sent = await chain.submitWithAuth(payer, xdr.HostFunction.hostFunctionTypeInvokeContract(fn.contractFn), [entry]);
    step.done({ kind: "tx", id: sent.hash });
    return sent;
  } catch (e) {
    step.refuse(explain(e, record ? castOf(record) : { family: describe(entry).family }));
    throw e;
  }
}
