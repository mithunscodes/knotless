# Knotless kill test: PASSED (16 December 2026)

Both kill-test steps pass. Step 2 ran on a real Stellar node (stellar/quickstart, core v30.0.0, protocol 30, same protocol as testnet) inside Docker, because the build machine can't reach the public testnet yet. A rerun on public testnet is still owed.

## Step 1: the zero-signature loop is real, and the loop guard stops it

Setup: a member's native CAP-71 wallet ("B", the shape of SDF's ModularAccount example) accepts a shared OpenZeppelin smart account ("A", stellar-accounts 0.8.0, stock `do_check_auth`) as its delegate, and A lists B as a `Signer::Delegated`.

| Test | Where | Result |
| --- | --- | --- |
| Attacker withdraws from B with **no key at all** (A's "signature" is `Delegated(B)` with empty bytes) | Rust unit test (soroban-sdk 28) | Authorized |
| Same attack, real transactions, native XLM | Local P30 node | **Drained 100 XLM** from B. Attacker holds no key of A or B |
| Same attack against B with the Knotless loop guard (`Address::executable()` must be a G account or allow-listed leaf Wasm) | Both | Refused, 0 XLM moved |
| Guard plus A's code wrongly allow-listed | Rust | Loop comes back, so the guard is the only thing blocking it |
| Controls: unknown delegate, no auth, bad OZ rule id | Rust | All refused, so OZ's check really runs |

This is the hazard OpenZeppelin documents on `validate_no_delegated_context_contract` ("neither case is detectable from within this smart account"). It is not a new vulnerability; Knotless's point is that the *delegator* side can detect it.

## Step 2: 2-member native-delegation payment

Family account (Wasm, soroban-sdk 30): no key of its own, members are mom and dad (plain G accounts), solo limit 100 XLM. Client: `@stellar/stellar-sdk` 17.5.0, `buildWithDelegatesEntry` + `authorizeEntry(..., forAddress)`.

| Payment | Signers | Expected | Result |
| --- | --- | --- | --- |
| 10 XLM | mom | pay | paid |
| 200 XLM | mom | refuse | refused |
| 200 XLM | mom + dad | pay | paid |
| 10 XLM | stranger | refuse | refused |

Final balances matched: family 500 → 290 XLM.

## Problems found (none kill the idea)

1. Refusals surface only as `Error(Auth, InvalidAction)`; the contract's own reason (needs a second member, loop risk) doesn't reach the client. The UI must explain refusals itself.
2. The guard only accepts G accounts or allow-listed Wasm hashes. Passkey members (C addresses) need their wallet's Wasm hash on the allowlist, and that list needs an owner and an update path.
3. soroban-sdk 28+ wants `stellar contract build` (spec shaking). I built with a bypass flag, which is fine for running but not for publishing contract specs. Install stellar-cli for the real build.
4. Public testnet run not done yet.
5. Optional SEP-45 anchor sign-in not tried.

## How to rerun

- `killtest/`: `cargo test` (no network).
- Local node: `docker run -d -p 8000:8000 stellar/quickstart:latest --local`, build Wasm (`cargo build --release --target wasm32v1-none`; `--features oz` / `--features member` for the loop contracts), then `node client/loop.mjs http://localhost:8000/rpc oz.wasm member.wasm` and `node client/payment.mjs http://localhost:8000/rpc knotless_family.wasm`.
- Testnet: same scripts with `https://soroban-testnet.stellar.org`. Keys are generated per run and never saved.
