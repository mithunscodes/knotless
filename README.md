# Knotless

**A family account on Stellar that holds no key.** Each member approves with
their own wallet, through Protocol 27's native delegation (CAP-71), and a
loop guard makes sure no wallet can ever approve on the family's behalf
without a real signature.

**Try it: [mithunscodes.github.io/knotless](https://mithunscodes.github.io/knotless/)**
(public testnet, test XLM only; needs a browser with passkeys).

Built for Stellar Hacks: Full Orbit (DoraHacks, December 2026). Ran on the
public testnet on 17 December 2026 with passkeys, including a payment
approved through a link opened in a second browser:
[the transactions](docs/testnet-run.md).

## Why

Families share money across borders: one person sends, another pays the rent
and the school fees. Shared accounts today mean sharing a secret key, or a
multisig that stores every member's key inside the account. Then a lost phone
means updating every shared account that phone could sign for.

Protocol 27 lets an account hand its authorization to other accounts
(CAP-71 native delegation). A Knotless family account stores its members'
**wallets**, not their keys. When the family pays, the members who approve
are named in the authorization, the family account checks them against its
rules, and each member's own wallet verifies that member's own signature.
Move to a new phone in your own wallet (or drop a lost one from another of
your devices), and every family account you belong to keeps working,
unchanged.

Delegation has a sharp edge, though: **the zero-signature loop**. If a
delegate authenticates one of its signers by asking that signer to authorize
(as OpenZeppelin's `Signer::Delegated` does), and that signer is the account
delegating to it, the host sees the delegating account as the delegate's
caller and approves it without a signature. Each vouches for the other, and
nobody signs anything. OpenZeppelin documents that this
[can't be detected from inside the delegate](docs/loop-hazard.md#where-it-is-documented),
and CAP-89 (a draft for Protocol 31) aims to close it in the protocol.
Knotless closes it today, from the delegator's side: it checks the code of
every wallet it delegates to, at every authorization.

## How it works

| Piece | What it does |
| --- | --- |
| [`contracts/family`](contracts/family) | The shared account. Holds no key. Fewer than `threshold` members can approve transfers of budgeted tokens until the family's solo budget for the window runs out, and no single payment may be over the per-payment cap. Everything else (payments over the cap or the budget, any other call, every rule change) needs `threshold` members. |
| [`contracts/member-wallet`](contracts/member-wallet) | A personal wallet unlocked by a passkey (WebAuthn, P-256, checked with the host's `secp256r1_verify`) or an ed25519 key. Holds up to 10 keys, so a member can add a new phone and retire a lost one. It is a **leaf**: `__check_auth` verifies one signature and never asks anyone else to authorize anything. |
| Loop guard ([`guard.rs`](contracts/family/src/guard.rs)) | Accepts an approving wallet only if it is a classic G account, or a contract whose current code is on the family's vetted list of leaf wallets. `Address::executable` resolves CAP-85 external references, so the hash checked is the code that will actually run. Checked at every authorization, because code can change after a wallet joins, even without the wallet doing anything (see below). |
| [`loop-lab`](loop-lab) | Reproduces the zero-signature loop with an **unmodified** OpenZeppelin smart account (stellar-accounts 0.8.0) and a delegating account with no guard. |
| [`app`](app) | The web app: start a family with passkeys, pay, send an approval link to another member's phone, change a rule, move to a new phone, and run the Loop Lab, all from the browser. No backend, no wallet extension. |

```mermaid
sequenceDiagram
    participant T as Token (SAC)
    participant F as Family account
    participant M as Mom's wallet
    participant D as Dad's wallet
    T->>F: require_auth (transfer 200 XLM)
    Note over F: approvals named in the entry: Mom, Dad<br/>both members? code vetted? (loop guard)<br/>2 approvals ≥ threshold
    F->>M: delegate_auth
    M-->>F: Mom's passkey signature verifies
    F->>D: delegate_auth
    D-->>F: Dad's passkey signature verifies
    F-->>T: approved
```

### Two ways a wallet's code changes under you

1. **The wallet upgrades itself.** The member wallet has `upgrade`. New code
   is refused by every family until the family vets it.
2. **Someone else repoints it (CAP-85).** A wallet deployed from an external
   executable reference runs whatever the reference's owner points it at.
   The owner can change thousands of wallets' code at once, and the wallets
   do nothing. The test
   [`cap85.rs`](contracts/family/src/test/cap85.rs) deploys Mom's wallet
   through a provider's reference, has the provider repoint it, and shows
   the family refusing Mom's very next approval, real key and all, while
   Dad's approvals still work.

## The web app

[`app/`](app) runs a family from the browser, on testnet by default:

- **Start a family.** Each member creates a passkey (Face ID, fingerprint,
  Windows Hello, or a phone through the browser's "use another device"
  option). The app deploys one member wallet per person, then the family
  account, and moves 500 test XLM in.
- **Pay.** Pick who pays, whom and how much. The app reads the allowance
  and the per-payment limit from the chain and says whether one approval is
  enough, and if not, which rule needs the second one: the payment is over
  the per-payment limit, over what's left of today's allowance, or both.
  The contract enforces both rules itself. It builds an
  `ADDRESS_WITH_DELEGATES` authorization naming the approving wallets; each
  member signs the same payload with their passkey (the WebAuthn challenge
  is the Soroban payload); then it simulates again with the signed tree, so
  the footprint covers every `__check_auth`, and submits.
- **Approval links.** When the other approver is somewhere else, the payer
  signs their part and the app makes a link and a QR code. The link carries
  the half-signed authorization entry, never a key. The other member opens it
  on their own phone and approves with their passkey; the app asks the
  browser for any passkey and checks with WebCrypto which waiting wallet's
  key made the signature, so that phone needs no family data. Then that
  phone submits. This works because every node of a delegate tree signs the
  same payload. A link works once (the family's nonce) and expires after
  8,640 ledgers, about 12 hours; the payer's screen sees it used.
- **Refusals in words.** The app reads the first contract error from the
  simulation's diagnostic events: "Dad's wallet refused it: the wallet does
  not know that key", not `Error(Auth, InvalidAction)`.
- **New phone.** The old passkey adds the new one to the member's wallet, the
  new one removes the old, and "Try the old phone" shows the old key
  refused. The family account is never touched.
- **Per-payment limit.** Set at the start next to the daily allowance
  (default 50 XLM of a 100 XLM day), so one tap can't spend the whole day's
  allowance. A payment over it needs a second approval even when the
  allowance could cover it.
- **Rule change.** Raising the allowance or the per-payment limit needs the
  threshold, never one member.
- **Loop Lab.** Builds the zero-signature loop with stock OpenZeppelin code,
  lets a stranger drain it, and shows Knotless refusing the same wallet.

[`app/e2e/passkeys.mjs`](app/e2e/passkeys.mjs) runs all of that in headless
Chrome, against a local network or testnet, with Chrome's virtual WebAuthn
authenticator: the passkeys are real P-256 credentials, and every approval
is verified on chain by the member wallets. For the approval link, Dad's
"phone" is a second Chrome profile whose authenticator holds only his
passkey.

## What is tested

Status on 17 December 2026. Rust tests run in the Soroban test host. The
scripts and the browser test ran against a local Stellar network at
protocol 30 (`stellar/quickstart`, also in CI) and against the public
testnet ([transactions](docs/testnet-run.md)).

| Suite | Count | Highlights |
| --- | --- | --- |
| Family account | 27 | Solo budget and windows; per-payment cap (over the cap needs the threshold even within the budget, and changing it needs the threshold); threshold approvals; strangers and forged signatures refused; rule changes can't lock the family out; the zero-signature loop drains a family that vetted a loop wallet by mistake, and stops once un-vetted; CAP-85 repointing caught at once; a **model-based property test** comparing random families, caps, approver sets, amounts and clock jumps against a reference model |
| Member wallet | 15 | ed25519 and passkey proofs; wrong challenge, registration responses, missing user verification, high-`s` signatures and tampered authenticator data refused; new phone in, old phone out; property tests |
| Loop Lab | 2 | Stock OpenZeppelin wallet: drained with zero signatures; control showing OpenZeppelin's checks really ran |
| `scripts/family.mjs` | 11 steps | On a real node: a solo payment over the per-payment cap refused, solo spends, budget exhausted, two-member spend, strangers refused, Mom moves to a new phone, old key refused, new key works |
| `scripts/loop-lab.mjs` | 1 run | On a real node: 100 XLM drained with zero signatures without a guard; Knotless refuses the same wallet at the door and in the authorization |
| `app/e2e/passkeys.mjs` | 23 checks | The web app in Chrome, virtual passkeys, real node: family created with two passkey wallets, a payment over the per-payment limit flagged and refused alone, solo spends, allowance used up, two-passkey spend, an approval link approved in a second browser profile that holds only Dad's passkey, new phone, old phone refused by its own wallet, allowance and per-payment limit raised by both, Loop Lab drained and refused |

## What is mocked, simplified or not done yet

- **Fees.** The scripts pay fees from a throwaway account funded by
  friendbot, never saved. The web app does the same with a throwaway account
  it keeps in your browser's storage. A real app would use a fee sponsor.
  No key of any kind is in this repository.
- **Demo keys.** The app's "Demo keys" option keeps ed25519 member keys in
  browser storage, to try it without passkey prompts. Passkeys' private keys
  never leave the authenticator.
- **One browser can play everyone.** For the demo, the browser that starts
  a family keeps every member's passkey id and the family's details in its
  storage, so one person can act as each member. Approval links move an
  approval to another device, but nothing sends the link for you: the payer
  shares it (copy, share sheet or QR code). There is no notification
  service.
- **No physical phones in the tests.** Every passkey in the automated tests
  comes from Chrome's virtual authenticator, and the "second device" is a
  second Chrome profile. Real authenticators (Face ID, Android, Windows
  Hello) produce the same kind of WebAuthn assertion, but they are not part
  of the automated tests.
- **A lost only key** can't be replaced inside the wallet: the wallet needs
  one of its current keys to change its keys. Synced passkeys (iCloud
  Keychain, Google Password Manager) cover most lost phones; otherwise the
  family can swap the member's wallet with `remove_member` and `add_member`,
  if the remaining members reach the threshold.
- `loop-lab`'s delegator has an unauthenticated `add_signer_unchecked`, for
  demo setup only. `contracts/loop-wallet` and everything in `loop-lab` are
  **deliberately unsafe**. Never hold funds with them.
- Solo budget windows are fixed, not sliding, so up to twice the budget can
  move across a window boundary.
- Not audited.

## How to run

The quickest way is the live app:
**[mithunscodes.github.io/knotless](https://mithunscodes.github.io/knotless/)**,
on the public testnet. Every push to `main` redeploys it
([workflow](.github/workflows/pages.yml)).

To run the same demo on your machine, one command:

```sh
make demo       # build the contracts, then open the web app on testnet
```

That needs Rust (the version is pinned in `rust-toolchain.toml`), the
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0 and
Node 22. Everything else below also needs Docker, for a local network:

```sh
make test       # build every contract and run all Rust tests
make lint       # rustfmt, clippy (warnings are errors), app type check
make node       # start a local Stellar network on :8000
make e2e        # against it: family flow and Loop Lab scripts, then the
                # web app in headless Chrome with virtual passkeys
make app-dev    # the web app against the local network
make app        # the web app for testnet, built into app/dist
cd scripts && KNOTLESS_NETWORK=testnet node family.mjs   # scripts on testnet
```

Passkeys belong to the site that made them: a family started on the live
app can't be used from `localhost`, and the other way round.

## Security notes

- Vetting a wallet's code is a trust decision. Only vet wallets whose
  `__check_auth` verifies signatures and asks no one else to authorize.
- G accounts are accepted as leaves because today they are verified natively
  by their keys. If CAP-72 (contract signers on G accounts, a Protocol 31
  draft) ships, that stops being true and the guard must check them too.
- When a family refuses an authorization, clients only see the host's
  `Error(Auth, InvalidAction)`. Apps must explain refusals themselves; the
  contract's error codes show up in simulation diagnostics, which is where
  the web app reads them.
- An approval link shows the payment's details to anyone who holds it. It
  cannot move money without another member's real signature, and the
  family's rules are checked again when it is submitted.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
