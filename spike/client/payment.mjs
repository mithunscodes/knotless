// Day-1 kill test, step 2: a 2-member native-delegation payment on a real
// Stellar node (protocol 30). Usage: node payment.mjs <rpcUrl> <wasmPath>
import fs from "node:fs";
import {
  Keypair, rpc, TransactionBuilder, Operation, Asset, Address, nativeToScVal,
  scValToNative, xdr, buildWithDelegatesEntry, authorizeEntry, inspectAuthEntry, hash,
} from "@stellar/stellar-sdk";

const RPC = process.argv[2] ?? "http://localhost:8000/rpc";
const WASM = process.argv[3];
const server = new rpc.Server(RPC, { allowHttp: RPC.startsWith("http://") });
const { passphrase, friendbotUrl } = await server.getNetwork();
const XLM = 10_000_000n;

const kp = () => Keypair.random();
const [payer, mom, dad, kid, stranger] = [kp(), kp(), kp(), kp(), kp()];
const name = new Map([[mom.publicKey(), "mom"], [dad.publicKey(), "dad"], [stranger.publicKey(), "stranger"]]);
for (const k of [payer, mom, dad, kid, stranger]) {
  const r = await fetch(`${friendbotUrl}?addr=${k.publicKey()}`);
  if (!r.ok) throw new Error("friendbot " + (await r.text()));
}

async function send(op, signers = [payer]) {
  const acct = await server.getAccount(payer.publicKey());
  let tx = new TransactionBuilder(acct, { fee: "10000000", networkPassphrase: passphrase })
    .addOperation(op).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error("SIM: " + sim.error);
  tx = rpc.assembleTransaction(tx, sim).build();
  for (const s of signers) tx.sign(s);
  return finish(tx);
}
async function finish(tx) {
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("SEND: " + JSON.stringify(sent.errorResult) + " " + (sent.diagnosticEvents ?? []).map((d) => JSON.stringify(scValToNative(d.event().body().v0().data()))).join(" | "));
  const res = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (res.status !== "SUCCESS") throw new Error("TX " + res.status);
  return res;
}

// 1. Upload and deploy the family account: members mom and dad, solo limit 100 XLM.
const wasm = fs.readFileSync(WASM);
await send(Operation.uploadContractWasm({ wasm }));
const deployed = await send(Operation.createCustomContract({
  address: Address.fromString(payer.publicKey()),
  wasmHash: hash(wasm),
  salt: Buffer.alloc(32, 7),
  constructorArgs: [
    nativeToScVal([Address.fromString(mom.publicKey()), Address.fromString(dad.publicKey())]),
    nativeToScVal(100n * XLM, { type: "i128" }),
  ],
}));
const family = Address.fromScVal(deployed.returnValue).toString();
const sac = Asset.native().contractId(passphrase);
// Local networks may not have the native SAC deployed yet (testnet does).
try { await send(Operation.createStellarAssetContract({ asset: Asset.native() })); } catch (e) { if (!/ExistingValue|exist/i.test(e.message)) console.log("SAC deploy:", e.message.slice(0, 120)); }
console.log("family account:", family);

// 2. Fund it with 500 XLM through the native SAC.
const transferOp = (from, to, amt) => Operation.invokeContractFunction({
  contract: sac, function: "transfer",
  args: [nativeToScVal(Address.fromString(from)), nativeToScVal(Address.fromString(to)), nativeToScVal(amt, { type: "i128" })],
});
await send(transferOp(payer.publicKey(), family, 500n * XLM));

const bal = async (who) => {
  const acct = await server.getAccount(payer.publicKey());
  const tx = new TransactionBuilder(acct, { fee: "100", networkPassphrase: passphrase })
    .addOperation(Operation.invokeContractFunction({ contract: sac, function: "balance", args: [nativeToScVal(Address.fromString(who))] }))
    .setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  return Number(scValToNative(sim.result.retval) / XLM);
};

// 3. Pay from the family account. The family account holds no key: its auth
// entry is ADDRESS_WITH_DELEGATES, signed only by the chosen members' own keys.
async function familyPay(amountXlm, signers) {
  const acct = await server.getAccount(payer.publicKey());
  let tx = new TransactionBuilder(acct, { fee: "10000000", networkPassphrase: passphrase })
    .addOperation(transferOp(family, kid.publicKey(), BigInt(amountXlm) * XLM)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error("SIM1: " + sim.error);
  const latest = (await server.getLatestLedger()).sequence;
  const until = latest + 100;
  let entry = buildWithDelegatesEntry({
    entry: sim.result.auth[0], validUntilLedgerSeq: until,
    delegates: signers.map((k) => ({ address: k.publicKey() })),
  });
  for (const k of signers) entry = await authorizeEntry(entry, k, until, passphrase, k.publicKey());
  const info = inspectAuthEntry(entry);
  const op = tx.operations[0];
  let tx2 = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: "10000000", networkPassphrase: passphrase })
    .addOperation(Operation.invokeHostFunction({ func: op.func, auth: [entry] })).setTimeout(60).build();
  const sim2 = await server.simulateTransaction(tx2); // enforcing-mode re-sim with real signatures
  if (rpc.Api.isSimulationError(sim2)) return { ok: false, why: (sim2.error.match(/Error\(Contract, #\d+\)/) ?? sim2.error.match(/Error\([^)]*\)/) ?? [""])[0], info };
  tx2 = rpc.assembleTransaction(tx2, sim2).build();
  tx2.sign(payer);
  await finish(tx2);
  return { ok: true, info };
}

const results = [];
async function run(label, amt, signers, expectOk) {
  let r;
  try { r = await familyPay(amt, signers); } catch (e) { r = { ok: false, why: String(e.message).slice(0, 300) }; }
  const pass = r.ok === expectOk;
  results.push(pass);
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}: ${r.ok ? "paid" : "refused"}` +
    (r.info ? `  [cred=${r.info.credentialType}, signers=${r.info.signers.map((s) => (name.get(s.address) ?? "family") + (s.signed ? "*" : "")).join(",")}]` : "") +
    (r.ok ? "" : `  (${r.why})`));
}

await run("10 XLM, mom alone (under solo limit)", 10, [mom], true);
await run("200 XLM, mom alone (over limit)", 200, [mom], false);
await run("200 XLM, mom + dad", 200, [mom, dad], true);
await run("10 XLM, stranger (not a member)", 10, [stranger], false);
console.log(`family balance: ${await bal(family)} XLM, kid balance: ${await bal(kid.publicKey())} XLM`);
console.log(results.every(Boolean) ? "STEP 2: PASS" : "STEP 2: FAIL");
process.exit(results.every(Boolean) ? 0 : 1);
