// Thin helpers over @stellar/stellar-sdk for the end-to-end scripts.
// Every key is generated per run, funded by friendbot and never saved.
import fs from "node:fs";
import {
  Address,
  Asset,
  hash,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

export const NETWORKS = {
  local: "http://localhost:8000/rpc",
  testnet: "https://soroban-testnet.stellar.org",
};

export const XLM = 10_000_000n;

export async function connect(name = process.env.KNOTLESS_NETWORK ?? "local") {
  const url = NETWORKS[name] ?? name;
  const server = new rpc.Server(url, { allowHttp: url.startsWith("http://") });
  const { passphrase, friendbotUrl } = await server.getNetwork();
  const isTestnet = passphrase.startsWith("Test SDF Network");
  return {
    name,
    server,
    passphrase,
    friendbotUrl,
    explorer: isTestnet ? (kind, id) => `https://stellar.expert/explorer/testnet/${kind}/${id}` : null,
  };
}

export async function fundedKeypair(net, attempts = 10) {
  const kp = Keypair.random();
  for (let i = 1; ; i++) {
    const res = await fetch(`${net.friendbotUrl}?addr=${encodeURIComponent(kp.publicKey())}`);
    if (res.ok) return kp;
    if (i >= attempts) throw new Error(`friendbot refused: ${res.status} ${await res.text()}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** The first host error in a simulation or submission message, if any. */
export function hostError(message) {
  const s = String(message);
  return (s.match(/Error\(Contract, #\d+\)/) ?? s.match(/Error\(\w+, \w+\)/) ?? [s.slice(0, 160)])[0];
}

async function submit(net, tx) {
  const sent = await net.server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`submission failed: ${JSON.stringify(sent.errorResult)}`);
  }
  const res = await net.server.pollTransaction(sent.hash, { attempts: 40 });
  if (res.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ${res.status}`);
  return { ...res, hash: sent.hash };
}

async function build(net, source, op) {
  const account = await net.server.getAccount(source.publicKey());
  return new TransactionBuilder(account, { fee: "10000000", networkPassphrase: net.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
}

/** Simulates, assembles, signs with `source` and submits one operation. */
export async function send(net, source, op) {
  const tx = await build(net, source, op);
  const sim = await net.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(hostError(sim.error));
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(source);
  return submit(net, ready);
}

/**
 * Runs a contract call whose authorization entries the caller fills in.
 * `authorize(entries, untilLedger)` returns the signed entries. The call is
 * simulated again with them, so the footprint covers what each account's
 * `__check_auth` reads, then submitted.
 */
export async function sendWithAuth(net, source, op, authorize) {
  const first = await build(net, source, op);
  const sim = await net.server.simulateTransaction(first);
  if (rpc.Api.isSimulationError(sim)) throw new Error(hostError(sim.error));
  const until = (await net.server.getLatestLedger()).sequence + 200;
  const auth = await authorize(sim.result?.auth ?? [], until);
  const signedOp = Operation.invokeHostFunction({ func: first.operations[0].func, auth });
  const second = await build(net, source, signedOp);
  const sim2 = await net.server.simulateTransaction(second);
  if (rpc.Api.isSimulationError(sim2)) throw new Error(hostError(sim2.error));
  const ready = rpc.assembleTransaction(second, sim2).build();
  ready.sign(source);
  return submit(net, ready);
}

/** Reads a contract function's result by simulation. */
export async function read(net, source, contract, fn, args = []) {
  const tx = await build(net, source, Operation.invokeContractFunction({ contract, function: fn, args }));
  const sim = await net.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(hostError(sim.error));
  return scValToNative(sim.result.retval);
}

export async function upload(net, source, wasmPath) {
  const wasm = fs.readFileSync(wasmPath);
  await send(net, source, Operation.uploadContractWasm({ wasm }));
  return hash(wasm);
}

export async function deploy(net, source, wasmHash, constructorArgs) {
  const res = await send(
    net,
    source,
    Operation.createCustomContract({
      address: Address.fromString(source.publicKey()),
      wasmHash,
      salt: Keypair.random().rawPublicKey(),
      constructorArgs,
    }),
  );
  return Address.fromScVal(res.returnValue).toString();
}

/** The native XLM contract, deployed first on a fresh local network. */
export async function nativeToken(net, source) {
  try {
    await send(net, source, Operation.createStellarAssetContract({ asset: Asset.native() }));
  } catch (e) {
    if (!/ExistingValue|exist/i.test(e.message)) throw e;
  }
  return Asset.native().contractId(net.passphrase);
}

export function transferOp(token, from, to, amount) {
  return Operation.invokeContractFunction({
    contract: token,
    function: "transfer",
    args: [addr(from), addr(to), nativeToScVal(amount, { type: "i128" })],
  });
}

export const addr = (a) => nativeToScVal(Address.fromString(a));

export async function balance(net, source, token, who) {
  return (await read(net, source, token, "balance", [addr(who)])) ?? 0n;
}

export const xlm = (stroops) => `${Number(stroops) / Number(XLM)} XLM`;
