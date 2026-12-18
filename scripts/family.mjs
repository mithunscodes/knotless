// End to end on a real node: a family account with two members, a daily
// solo budget with a per-payment cap, two-member approvals for bigger spends, a stranger refused,
// and a move to a new phone without touching the family account.
//
//   node family.mjs              local quickstart node (docker, port 8000)
//   KNOTLESS_NETWORK=testnet node family.mjs
import { Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import {
  balance, connect, deploy, fundedKeypair, nativeToken, send, sendWithAuth,
  transferOp, upload, XLM, xlm,
} from "./lib/stellar.mjs";
import { ed25519Signer, familyApproval, familyArgs, walletSelfApproval } from "./lib/knotless.mjs";

const WASM = new URL("../target/wasm32v1-none/release/", import.meta.url).pathname;
const net = await connect();
console.log(`network: ${net.name} (${net.passphrase})`);

const payer = await fundedKeypair(net); // pays fees only; holds no family money
const token = await nativeToken(net, payer);
const walletCode = await upload(net, payer, `${WASM}knotless_member_wallet.wasm`);
const familyCode = await upload(net, payer, `${WASM}knotless_family.wasm`);

const person = async (name) => {
  const keypair = Keypair.random();
  const wallet = await deploy(net, payer, walletCode, [ed25519Signer(keypair)]);
  return { name, keypair, wallet };
};
const mom = await person("mom");
const dad = await person("dad");
const stranger = await person("stranger");

const family = await deploy(net, payer, familyCode, familyArgs({
  members: [mom.wallet, dad.wallet],
  threshold: 2,
  soloLimits: { [token]: 100n * XLM },
  paymentCaps: { [token]: 60n * XLM },
  windowSecs: 86_400n,
  leafCodes: [walletCode],
}));
await send(net, payer, transferOp(token, payer.publicKey(), family, 500n * XLM));
const shop = (await fundedKeypair(net)).publicKey();
console.log(`family account ${family}, funded with 500 XLM; solo budget 100 XLM a day, at most 60 XLM a payment; 2 approvals above it`);

let failures = 0;
async function step(label, expectOk, run) {
  let outcome;
  try {
    const res = await run();
    outcome = { ok: true, hash: res?.hash };
  } catch (e) {
    outcome = { ok: false, why: e.message };
  }
  const pass = outcome.ok === expectOk;
  if (!pass) failures++;
  const link = outcome.hash && net.explorer ? `  ${net.explorer("tx", outcome.hash)}` : "";
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}: ${outcome.ok ? "done" : `refused (${outcome.why})`}${link}`);
}

const pay = (amount, ...approvers) =>
  sendWithAuth(net, payer, transferOp(token, family, shop, amount * XLM), familyApproval(net, family, approvers));

await step("Mom pays 70 XLM alone (over the 60 XLM per-payment cap)", false, () => pay(70n, mom));
await step("Mom pays 60 XLM alone", true, () => pay(60n, mom));
await step("Dad pays 40 XLM alone (same family budget)", true, () => pay(40n, dad));
await step("Mom pays 1 XLM more alone (budget used up)", false, () => pay(1n, mom));
await step("Mom and Dad pay 200 XLM together", true, () => pay(200n, mom, dad));
await step("A stranger's wallet approves 1 XLM", false, () => pay(1n, stranger));
await step("Mom and a stranger approve 200 XLM", false, () => pay(200n, mom, stranger));

// New phone: Mom adds a key on her new phone, then retires the old one,
// in her own wallet. The family account is not touched.
const newPhone = Keypair.random();
const walletCall = (fn, signer) => ({
  contract: mom.wallet, function: fn, args: [ed25519Signer(signer)],
});
const { Operation } = await import("@stellar/stellar-sdk");
await step("Mom's old phone adds her new phone's key", true, () =>
  sendWithAuth(net, payer, Operation.invokeContractFunction(walletCall("add_signer", newPhone)),
    walletSelfApproval(net, mom.wallet, mom.keypair)));
await step("Mom's new phone retires the old phone's key", true, () =>
  sendWithAuth(net, payer, Operation.invokeContractFunction(walletCall("remove_signer", mom.keypair)),
    walletSelfApproval(net, mom.wallet, newPhone)));
const momNew = { ...mom, keypair: newPhone };
await step("The old phone's key approves a family payment", false, () => pay(200n, mom, dad));
await step("The new phone's key approves a family payment", true, () => pay(200n, momNew, dad));

console.log(`family ${xlm(await balance(net, payer, token, family))}, shop ${xlm(await balance(net, payer, token, shop) - 10_000n * XLM)} received`);
console.log(failures ? `FAMILY FLOW: ${failures} step(s) failed` : "FAMILY FLOW: all steps behaved as expected");
process.exit(failures ? 1 : 0);
