// What a family does: start, pay, change a rule, move to a new phone.
// Each flow reports its progress through `Steps`.
import { Keypair, nativeToScVal, Operation, xdr } from "@stellar/stellar-sdk";
import { toHex } from "../passkey/webauthn";
import { addressVal, Chain, ChainError, formatXlm, formatXlmShort, transferOp, type Authorize, type Sent } from "../stellar/chain";
import {
  DAY_SECS,
  FAMILY_ERRORS,
  familyApproval,
  familyArgs,
  loadWasm,
  WALLET_ERRORS,
  WASM,
  walletApproval,
  type Approver,
} from "./contracts";
import { createKey, signerVal, type KeyKind, type MemberKey } from "./keys";
import type { FamilyRecord, Member } from "./store";
import type { StepHandle, StepLink, Steps } from "./steps";

const txLink = (sent: Sent): StepLink => ({ kind: "tx", id: sent.hash });
export const keyWord = (key: MemberKey) => (key.kind === "passkey" ? "passkey" : "demo key");

/** Who the addresses in a refusal belong to, to explain it in words. */
export interface Cast {
  family?: string;
  token?: string;
  wallets?: { address: string; name: string }[];
}

export const castOf = (record: FamilyRecord): Cast => ({
  family: record.family,
  token: record.token,
  wallets: record.members.map((m) => ({ address: m.wallet, name: m.name })),
});

/** A refusal or failure in plain words. */
export function explain(e: unknown, cast: Cast = {}): string {
  if (e instanceof ChainError && e.refusal) {
    const { contract, code } = e.refusal;
    if (contract && contract === cast.family) return FAMILY_ERRORS[code] ?? `The family account refused it (#${code}).`;
    const wallet = cast.wallets?.find((w) => w.address === contract);
    if (wallet) return `${wallet.name}'s wallet refused it: ${WALLET_ERRORS[code] ?? `error #${code}`}.`;
    if (contract && contract === cast.token) {
      return code === 10 ? "There isn't enough XLM in the account." : `The token contract refused it (#${code}).`;
    }
    return `Contract ${contract?.slice(0, 6) ?? "?"}… refused it (error #${code}).`;
  }
  if (e instanceof DOMException && e.name === "NotAllowedError") return "The passkey prompt was cancelled or timed out.";
  return e instanceof Error ? e.message : String(e);
}

// ----- Starting a family -----

export interface FamilyPlan {
  names: string[];
  keyKind: KeyKind;
  threshold: number;
  /** Solo allowance per day, in stroops. */
  soloLimit: bigint;
  /** Most one person may pay alone at once, in stroops. */
  paymentCap: bigint;
  /** XLM moved in at the start, in stroops. */
  deposit: bigint;
}

export async function createFamily(chain: Chain, payer: Keypair, plan: FamilyPlan, steps: Steps): Promise<FamilyRecord> {
  // Two people to pay, created by friendbot while the rest runs.
  const payees = [
    { name: "Corner shop", keypair: Keypair.random() },
    { name: "Landlord", keypair: Keypair.random() },
  ];
  const payeesReady = Promise.all(payees.map((p) => chain.fund(p.keypair.publicKey())));
  payeesReady.catch(() => {}); // awaited below; don't report it twice

  const { walletCode, familyCode, token } = await steps.run("Put the Knotless contract code on the network (once per network)", async () => {
    const [walletWasm, familyWasm] = await Promise.all([loadWasm(WASM.memberWallet), loadWasm(WASM.family)]);
    return {
      walletCode: await chain.uploadIfMissing(payer, walletWasm),
      familyCode: await chain.uploadIfMissing(payer, familyWasm),
      token: await chain.nativeToken(payer),
    };
  });

  const members: Member[] = [];
  for (const name of plan.names) {
    const key = await steps.run(
      plan.keyKind === "passkey" ? `${name} creates a passkey` : `${name} gets a demo key`,
      () => createKey(plan.keyKind, name, `${name}'s phone`),
    );
    const wallet = await steps.run(
      `Deploy ${name}'s own wallet, unlocked by that ${keyWord(key)}`,
      () => chain.deploy(payer, walletCode, [signerVal(key)]),
      (address) => ({ kind: "contract", id: address }),
    );
    members.push({ name, wallet, keys: [key], retired: [] });
  }

  const family = await steps.run(
    `Create the family account: any one of you up to ${formatXlmShort(plan.paymentCap)} XLM a payment and ${formatXlm(plan.soloLimit, 0)} XLM a day, ${plan.threshold} of ${members.length} above that`,
    () =>
      chain.deploy(
        payer,
        familyCode,
        familyArgs({
          members: members.map((m) => m.wallet),
          threshold: plan.threshold,
          soloLimits: { [token]: plan.soloLimit },
          paymentCaps: { [token]: plan.paymentCap },
          windowSecs: DAY_SECS,
          leafCodes: [walletCode],
        }),
      ),
    (address) => ({ kind: "contract", id: address }),
  );

  await steps.run(
    `Move ${formatXlm(plan.deposit, 0)} test XLM into the family account`,
    () => chain.send(payer, transferOp(token, payer.publicKey(), family, plan.deposit)),
    txLink,
  );
  await steps.run("Set up two people to pay: a corner shop and a landlord", () => payeesReady);

  return {
    version: 1,
    network: chain.network.name,
    family,
    token,
    walletCode: toHex(walletCode),
    members,
    payees: payees.map((p) => ({ name: p.name, address: p.keypair.publicKey() })),
    activity: [],
    createdAt: Date.now(),
  };
}

// ----- Approving as a family -----

export const approverOf = (member: Member, key = member.keys[0]): Approver => ({ name: member.name, wallet: member.wallet, key });

/**
 * Runs a call on the family's behalf, approved by `approvers`, showing each
 * approval as its own step.
 */
async function asFamily(chain: Chain, payer: Keypair, record: FamilyRecord, op: xdr.Operation, approvers: Approver[], steps: Steps): Promise<Sent> {
  let current: StepHandle = steps.begin("Prepare the transaction");
  const approve = familyApproval(chain.network.passphrase, record.family, approvers, (a) => {
    current.done();
    current = steps.begin(`${a.name} approves with the ${keyWord(a.key)} on ${a.key.label}`);
  });
  const authorize: Authorize = async (entries, validUntil) => {
    const signed = await approve(entries, validUntil);
    current.done();
    current = steps.begin("Stellar checks the approvals and settles it");
    return signed;
  };
  try {
    const sent = await chain.sendWithAuth(payer, op, authorize);
    current.done(txLink(sent));
    return sent;
  } catch (e) {
    const why = explain(e, castOf(record));
    if (e instanceof ChainError && e.refusal) current.refuse(why);
    else current.fail(why);
    throw e;
  }
}

export interface Payment {
  to: string;
  amount: bigint;
  approvers: Member[];
}

export function pay(chain: Chain, payer: Keypair, record: FamilyRecord, payment: Payment, steps: Steps): Promise<Sent> {
  const op = transferOp(record.token, record.family, payment.to, payment.amount);
  return asFamily(chain, payer, record, op, payment.approvers.map((m) => approverOf(m)), steps);
}

/**
 * Tries to pay with a key that was taken off a member's wallet. `others`
 * approve too when the allowance can't cover the payment, so that the
 * family's rules pass and the member's own wallet is the one to answer.
 */
export function payWithRetiredKey(
  chain: Chain,
  payer: Keypair,
  record: FamilyRecord,
  member: Member,
  others: Member[],
  payment: { to: string; amount: bigint },
  steps: Steps,
): Promise<Sent> {
  const op = transferOp(record.token, record.family, payment.to, payment.amount);
  const approvers = [approverOf(member, member.retired[0]), ...others.map((m) => approverOf(m))];
  return asFamily(chain, payer, record, op, approvers, steps);
}

/** Sets the family's daily solo allowance. A rule change: needs the threshold. */
export function setAllowance(chain: Chain, payer: Keypair, record: FamilyRecord, approvers: Member[], limit: bigint, steps: Steps): Promise<Sent> {
  const op = Operation.invokeContractFunction({
    contract: record.family,
    function: "set_solo_limit",
    args: [addressVal(record.token), nativeToScVal(limit, { type: "i128" })],
  });
  return asFamily(chain, payer, record, op, approvers.map((m) => approverOf(m)), steps);
}

/** Sets the most one person may pay alone at once. A rule change: needs the threshold. */
export function setPaymentCap(chain: Chain, payer: Keypair, record: FamilyRecord, approvers: Member[], cap: bigint, steps: Steps): Promise<Sent> {
  const op = Operation.invokeContractFunction({
    contract: record.family,
    function: "set_payment_cap",
    args: [addressVal(record.token), nativeToScVal(cap, { type: "i128" })],
  });
  return asFamily(chain, payer, record, op, approvers.map((m) => approverOf(m)), steps);
}

export function topUp(chain: Chain, payer: Keypair, record: FamilyRecord, amount: bigint): Promise<Sent> {
  return chain.send(payer, transferOp(record.token, payer.publicKey(), record.family, amount));
}

// ----- A member's new phone -----

const walletCall = (wallet: string, fn: string, key: MemberKey) =>
  Operation.invokeContractFunction({ contract: wallet, function: fn, args: [signerVal(key)] });

/**
 * Moves a member to a new phone, inside their own wallet: the old phone adds
 * the new key, then the new phone removes the old one. The family account
 * is not involved: it still delegates to the same wallet.
 */
export async function moveToNewPhone(chain: Chain, payer: Keypair, member: Member, kind: KeyKind, steps: Steps): Promise<Member> {
  const passphrase = chain.network.passphrase;
  const oldKey = member.keys[0];
  const newKey = await steps.run(
    kind === "passkey" ? `${member.name} creates a passkey on the new phone` : `${member.name} gets a demo key for the new phone`,
    () => createKey(kind, member.name, `${member.name}'s new phone`),
  );
  await steps.run(
    `${member.name}'s old phone adds the new key to ${member.name}'s wallet`,
    () => chain.sendWithAuth(payer, walletCall(member.wallet, "add_signer", newKey), walletApproval(passphrase, member.wallet, oldKey)),
    txLink,
  );
  await steps.run(
    `${member.name}'s new phone removes the old phone's key`,
    () => chain.sendWithAuth(payer, walletCall(member.wallet, "remove_signer", oldKey), walletApproval(passphrase, member.wallet, newKey)),
    txLink,
  );
  steps.note("The family account did not change: it still delegates to the same wallet");
  const retired = { ...oldKey, label: `${member.name}'s old phone` };
  return { ...member, keys: [newKey, ...member.keys.slice(1)], retired: [retired, ...member.retired] };
}

// ----- Reading the family -----

export interface Budget {
  limit: bigint;
  spent: bigint;
  /** Unix seconds when the current window closes, or 0 if none is open. */
  resetsAt: number;
  /** Most one person may pay alone at once, or null if there is no such limit. */
  perPayment: bigint | null;
}

export interface FamilyView {
  balance: bigint;
  budget: Budget | null;
  threshold: number;
  members: string[];
  /** Number of keys on each member wallet. */
  keyCounts: Record<string, number>;
}

interface RawConfig {
  members: string[];
  threshold: number;
}

interface RawBudget {
  limit: bigint;
  spent: bigint;
  resets_at: bigint;
  /** Missing on families created before the per-payment limit existed. */
  per_payment?: bigint | null;
}

export async function readFamily(chain: Chain, reader: string, record: FamilyRecord): Promise<FamilyView> {
  const [balance, config, budget, keyCounts] = await Promise.all([
    chain.balance(reader, record.token, record.family),
    chain.read<RawConfig>(reader, record.family, "config"),
    chain.read<RawBudget | null | undefined>(reader, record.family, "budget", [addressVal(record.token)]),
    Promise.all(
      record.members.map(async (m) => [m.wallet, (await chain.read<unknown[]>(reader, m.wallet, "signers")).length] as const),
    ),
  ]);
  return {
    balance,
    budget: budget
      ? { limit: budget.limit, spent: budget.spent, resetsAt: Number(budget.resets_at), perPayment: budget.per_payment ?? null }
      : null,
    threshold: Number(config.threshold),
    members: config.members,
    keyCounts: Object.fromEntries(keyCounts),
  };
}

/** What's left of the solo allowance now. */
export function soloLeft(budget: Budget | null, nowSecs = Date.now() / 1000): bigint {
  if (!budget) return 0n;
  const open = budget.resetsAt > nowSecs;
  return open ? budget.limit - budget.spent : budget.limit;
}

/** Why one person can or can't approve a payment alone. */
export interface SoloCheck {
  solo: boolean;
  /** Left of today's allowance. */
  left: bigint;
  /** The payment is over the per-payment limit. */
  overCap: boolean;
  /** The payment is over what's left of today's allowance. */
  overAllowance: boolean;
}

/** Whether one person can approve `amount` alone, and if not, which rule stops it. */
export function soloCheck(budget: Budget | null, amount: bigint, nowSecs = Date.now() / 1000): SoloCheck {
  const left = soloLeft(budget, nowSecs);
  const overCap = budget?.perPayment != null && amount > budget.perPayment;
  const overAllowance = amount > left;
  return { solo: budget !== null && !overCap && !overAllowance, left, overCap, overAllowance };
}
