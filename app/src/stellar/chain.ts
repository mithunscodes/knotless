// A small client over Stellar RPC: fund, read, send, upload and deploy.
// Every transaction is paid for by a throwaway fee payer (see `feePayer`),
// which never holds family money.
import {
  Address,
  Asset,
  hash,
  humanizeEvents,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { Network } from "./network";

export const STROOPS_PER_XLM = 10_000_000n;

/** Highest inclusion fee we bid, in stroops. Only what's needed is charged. */
const MAX_INCLUSION_FEE = "1000000";

export interface Sent {
  hash: string;
  ledger: number;
  returnValue?: xdr.ScVal;
}

/**
 * Fills in the authorization entries a simulation asked for. `validUntil` is
 * the ledger the signatures expire at.
 */
export type Authorize = (
  entries: xdr.SorobanAuthorizationEntry[],
  validUntil: number,
) => Promise<xdr.SorobanAuthorizationEntry[]>;

/** Where a refusal came from: the first contract that returned an error. */
export interface Refusal {
  contract: string | null;
  code: number;
}

/** A refusal from the network, with the contract error behind it if known. */
export class ChainError extends Error {
  constructor(
    message: string,
    readonly refusal: Refusal | null,
    readonly detail: string,
  ) {
    super(message);
    this.name = "ChainError";
  }

  /**
   * Reads the simulation's diagnostic events. The first contract error is
   * the cause: e.g. a member wallet refusing a key, which the family account
   * and then the host pass up as an authorization failure.
   */
  static fromSimulation(sim: rpc.Api.SimulateTransactionErrorResponse): ChainError {
    for (const event of humanizeEvents(sim.events ?? [])) {
      const [kind, error] = event.topics as [unknown, { type?: string; code?: number } | undefined];
      if (kind === "error" && error?.type === "contract" && typeof error.code === "number") {
        const refusal = { contract: event.contractId ?? null, code: error.code };
        return new ChainError(`Error(Contract, #${error.code})`, refusal, sim.error);
      }
    }
    const host = sim.error.match(/Error\(\w+, \w+\)/);
    return new ChainError(host ? host[0] : sim.error.slice(0, 200), null, sim.error);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Chain {
  readonly server: rpc.Server;

  constructor(readonly network: Network) {
    this.server = new rpc.Server(network.rpcUrl, { allowHttp: network.rpcUrl.startsWith("http://") });
  }

  /** Creates and funds an account with friendbot. */
  async fund(publicKey: string, attempts = 8): Promise<void> {
    for (let i = 1; ; i++) {
      const res = await fetch(`${this.network.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`);
      if (res.ok) return;
      const body = await res.text();
      // Funding an account that already exists is fine.
      if (/createAccountAlreadyExist|already funded/i.test(body)) return;
      if (i >= attempts) throw new Error(`Friendbot refused (${res.status}). Try again in a minute.`);
      await sleep(2500);
    }
  }

  async accountExists(publicKey: string): Promise<boolean> {
    try {
      await this.server.getAccount(publicKey);
      return true;
    } catch {
      return false;
    }
  }

  async latestLedger(): Promise<number> {
    return (await this.server.getLatestLedger()).sequence;
  }

  private async build(source: Keypair, op: xdr.Operation) {
    const account = await this.server.getAccount(source.publicKey());
    return new TransactionBuilder(account, { fee: MAX_INCLUSION_FEE, networkPassphrase: this.network.passphrase })
      .addOperation(op)
      .setTimeout(180)
      .build();
  }

  private async simulate(tx: ReturnType<TransactionBuilder["build"]>) {
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw ChainError.fromSimulation(sim);
    return sim;
  }

  private async submit(tx: ReturnType<TransactionBuilder["build"]>): Promise<Sent> {
    let sent = await this.server.sendTransaction(tx);
    for (let i = 0; sent.status === "TRY_AGAIN_LATER" && i < 5; i++) {
      await sleep(1500);
      sent = await this.server.sendTransaction(tx);
    }
    if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
      throw new ChainError(`The network refused the transaction (${sent.status}).`, null, JSON.stringify(sent));
    }
    const res = await this.server.pollTransaction(sent.hash, { attempts: 60 });
    if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new ChainError(`Transaction ${sent.hash} ${res.status}.`, null, JSON.stringify(res));
    }
    return { hash: sent.hash, ledger: res.ledger, returnValue: res.returnValue };
  }

  /** Simulates, assembles, signs with `source` and submits one operation. */
  async send(source: Keypair, op: xdr.Operation): Promise<Sent> {
    const tx = await this.build(source, op);
    const ready = rpc.assembleTransaction(tx, await this.simulate(tx)).build();
    ready.sign(source);
    return this.submit(ready);
  }

  /**
   * Runs a contract call whose authorization entries `authorize` fills in.
   * The call is simulated again with the signed entries, so the footprint
   * covers what each account's `__check_auth` reads, then submitted.
   */
  async sendWithAuth(source: Keypair, op: xdr.Operation, authorize: Authorize, ttlLedgers = 120): Promise<Sent> {
    const { func, entries } = await this.prepareCall(source, op);
    const validUntil = (await this.latestLedger()) + ttlLedgers;
    return this.submitWithAuth(source, func, await authorize(entries, validUntil));
  }

  /** Simulates a contract call: its host function, and the authorization entries it needs. */
  async prepareCall(source: Keypair, op: xdr.Operation): Promise<{ func: xdr.HostFunction; entries: xdr.SorobanAuthorizationEntry[] }> {
    const tx = await this.build(source, op);
    const sim = await this.simulate(tx);
    return { func: (tx.operations[0] as Operation.InvokeHostFunction).func, entries: sim.result?.auth ?? [] };
  }

  /**
   * Submits a host function with signed authorization entries. It is
   * simulated with them first, so the footprint covers what each account's
   * `__check_auth` reads, and so a refusal shows up before anything is paid.
   */
  async submitWithAuth(source: Keypair, func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]): Promise<Sent> {
    const tx = await this.build(source, Operation.invokeHostFunction({ func, auth }));
    const ready = rpc.assembleTransaction(tx, await this.simulate(tx)).build();
    ready.sign(source);
    return this.submit(ready);
  }

  /** Calls a contract function in simulation and returns its result. */
  async read<T>(source: string, contract: string, fn: string, args: xdr.ScVal[] = []): Promise<T> {
    const account = await this.server.getAccount(source);
    const tx = new TransactionBuilder(account, { fee: MAX_INCLUSION_FEE, networkPassphrase: this.network.passphrase })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(30)
      .build();
    const sim = await this.simulate(tx);
    return scValToNative(sim.result!.retval) as T;
  }

  /** Uploads contract code unless the network already has it. Returns its hash. */
  async uploadIfMissing(source: Keypair, wasm: Uint8Array): Promise<Uint8Array> {
    const wasmHash = hash(wasm);
    const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));
    const { entries } = await this.server.getLedgerEntries(key);
    if (entries.length === 0) await this.send(source, Operation.uploadContractWasm({ wasm }));
    return wasmHash;
  }

  /** Deploys a contract from uploaded code and returns its address. */
  async deploy(source: Keypair, wasmHash: Uint8Array, constructorArgs: xdr.ScVal[]): Promise<string> {
    const res = await this.send(
      source,
      Operation.createCustomContract({
        address: Address.fromString(source.publicKey()),
        wasmHash,
        salt: crypto.getRandomValues(new Uint8Array(32)),
        constructorArgs,
      }),
    );
    return Address.fromScVal(res.returnValue!).toString();
  }

  /** The native XLM token contract, deployed first on a fresh local node. */
  async nativeToken(source: Keypair): Promise<string> {
    const id = Asset.native().contractId(this.network.passphrase);
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(id).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      }),
    );
    const { entries } = await this.server.getLedgerEntries(key);
    if (entries.length === 0) {
      await this.send(source, Operation.createStellarAssetContract({ asset: Asset.native() }));
    }
    return id;
  }

  async balance(source: string, token: string, who: string): Promise<bigint> {
    return (await this.read<bigint | undefined>(source, token, "balance", [addressVal(who)])) ?? 0n;
  }
}

export const addressVal = (a: string) => Address.fromString(a).toScVal();
export const i128Val = (n: bigint) => nativeToScVal(n, { type: "i128" });

export function transferOp(token: string, from: string, to: string, amount: bigint): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: token,
    function: "transfer",
    args: [addressVal(from), addressVal(to), i128Val(amount)],
  });
}

export function xlmToStroops(xlm: string | number): bigint {
  const [whole, frac = ""] = String(xlm).trim().split(".");
  if (!/^\d+$/.test(whole || "0") || !/^\d*$/.test(frac) || frac.length > 7) throw new Error("Not an XLM amount");
  return BigInt(whole || "0") * STROOPS_PER_XLM + BigInt(frac.padEnd(7, "0"));
}

/** Whole amounts without decimals ("50"), others with two ("50.50"). */
export const formatXlmShort = (stroops: bigint): string => formatXlm(stroops, stroops % STROOPS_PER_XLM === 0n ? 0 : 2);

export function formatXlm(stroops: bigint, digits = 2): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const frac = (abs % STROOPS_PER_XLM).toString().padStart(7, "0").slice(0, digits);
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}${digits > 0 ? `.${frac}` : ""}`;
}
