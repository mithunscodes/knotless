// What this browser remembers: the demo family it created, the member keys
// it holds (passkey ids, or demo keys), and a throwaway fee payer. Nothing
// here is needed to read the family: its rules and money live on chain.
import { Keypair } from "@stellar/stellar-sdk";
import type { Chain } from "../stellar/chain";
import type { NetworkName } from "../stellar/network";
import type { MemberKey } from "./keys";

export interface Member {
  name: string;
  wallet: string;
  /** Keys this browser can use for the wallet, newest first. */
  keys: MemberKey[];
  /** Keys taken off the wallet, kept to show they no longer work. */
  retired: MemberKey[];
}

export interface Payee {
  name: string;
  address: string;
}

export interface ActivityItem {
  at: number;
  tone: "ok" | "refused" | "info";
  text: string;
  tx?: string;
}

export interface FamilyRecord {
  version: 1;
  network: NetworkName;
  family: string;
  token: string;
  /** Wasm hash (hex) of the member wallet code the family vetted. */
  walletCode: string;
  members: Member[];
  payees: Payee[];
  activity: ActivityItem[];
  createdAt: number;
}

const familyKey = (network: NetworkName) => `knotless:${network}:family`;
const payerKey = (network: NetworkName) => `knotless:${network}:fee-payer`;

export function loadFamily(network: NetworkName): FamilyRecord | null {
  try {
    const raw = localStorage.getItem(familyKey(network));
    const parsed = raw ? (JSON.parse(raw) as FamilyRecord) : null;
    return parsed?.version === 1 ? parsed : null;
  } catch {
    return null;
  }
}

export function saveFamily(record: FamilyRecord): void {
  localStorage.setItem(familyKey(record.network), JSON.stringify(record));
}

export function forgetFamily(network: NetworkName): void {
  localStorage.removeItem(familyKey(network));
}

export function withActivity(record: FamilyRecord, item: Omit<ActivityItem, "at">): FamilyRecord {
  return { ...record, activity: [{ at: Date.now(), ...item }, ...record.activity].slice(0, 50) };
}

/**
 * The account that pays this browser's network fees: a random testnet
 * account, funded by friendbot the first time (and again after a testnet
 * reset). It never holds family money and can sign nothing for the family.
 */
export async function feePayer(chain: Chain): Promise<Keypair> {
  const key = payerKey(chain.network.name);
  const saved = localStorage.getItem(key);
  const payer = saved ? Keypair.fromSecret(saved) : Keypair.random();
  if (!saved) localStorage.setItem(key, payer.secret());
  if (!(await chain.accountExists(payer.publicKey()))) await chain.fund(payer.publicKey());
  return payer;
}
