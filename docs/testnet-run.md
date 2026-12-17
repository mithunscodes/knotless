# Testnet run, 17 December 2026

Everything below ran on the public Stellar testnet (protocol 30,
`Test SDF Network ; September 2015`) on 17 December 2026. Each link opens
the transaction on stellar.expert. Testnet is reset from time to time; after
a reset these links stop working, and the commands at the end recreate all
of it.

## Passkeys, from the web app

`app/e2e/passkeys.mjs` with `E2E_NETWORK=testnet`: the web app in headless
Chrome, with Chrome's virtual WebAuthn authenticator. The passkeys are P-256
credentials made by Chrome's WebAuthn stack, and each member wallet verifies
its passkey's assertion on chain. All 15 checks passed.

| Step | Transaction |
| --- | --- |
| Mom pays 60 XLM alone, one passkey | [0b66d44c…](https://stellar.expert/explorer/testnet/tx/0b66d44c60197a39e4cd4ec78338d406d41b095302fbb32ae801f3074d5bc97a) |
| Dad pays 40 XLM alone (same daily allowance) | [f35026e9…](https://stellar.expert/explorer/testnet/tx/f35026e9cd15dd7413e44eb8cdd971b1169226b1c273b8d008606a8a82579786) |
| Mom tries 1 XLM alone, allowance used up | refused in simulation: `NeedsMoreApprovals` |
| Mom and Dad pay 200 XLM, two passkeys | [eca9770e…](https://stellar.expert/explorer/testnet/tx/eca9770e91fa6def0f15641f3e916a2ae9eec5973b64cf3ad98088b82130a11e) |
| Dad's old phone after he moved to a new one | refused in simulation by Dad's wallet: `UnknownSigner` |
| Dad pays 50 XLM alone with his new phone's passkey | [0e402ae8…](https://stellar.expert/explorer/testnet/tx/0e402ae8beb0270f0fe8f6fad7fb211fc063e5c7a40edad6094e1186cd863d87) |

Decoded, the two-passkey payment carries one authorization entry for the
family account: credentials `ADDRESS_WITH_DELEGATES`, the family's own
signature `Void`, and two delegate nodes (Mom's and Dad's wallets), each
holding a `Proof::Passkey` with the WebAuthn assertion. The solo payment
has the same shape with one delegate.

## Family flow, from the scripts

`scripts/family.mjs` (ed25519 member keys). All 10 steps behaved as
expected. Family account
[CCEA4237…](https://stellar.expert/explorer/testnet/contract/CCEA4237WTG4XTUZHQJ6RIECVDRGEQY3BIA465QEVGOGODILXLTDXWCC).

| Step | Result |
| --- | --- |
| Mom pays 60 XLM alone | [70682bf0…](https://stellar.expert/explorer/testnet/tx/70682bf0843c85ae37e9b04ef134a6929d18707550cb7f997a5dcd482e882fa8) |
| Dad pays 40 XLM alone | [d23cfbeb…](https://stellar.expert/explorer/testnet/tx/d23cfbebd2b21194599e30520bdf04aa9037f0159706b9180e7a326b11e696c8) |
| Mom pays 1 XLM more alone | refused |
| Mom and Dad pay 200 XLM | [b63fb94c…](https://stellar.expert/explorer/testnet/tx/b63fb94c62c231e9f5e1c64492445496fc22955f55e4377e937f189141e96793) |
| A stranger's wallet approves 1 XLM | refused |
| Mom and a stranger approve 200 XLM | refused |
| Mom's old phone adds her new phone's key | [5fb11fdf…](https://stellar.expert/explorer/testnet/tx/5fb11fdfe2f332f9877bedb2e15a768c23677ed721cbb211050797d00a8a6c1c) |
| Mom's new phone retires the old key | [e6a28ce0…](https://stellar.expert/explorer/testnet/tx/e6a28ce00579195aadf1c1e1a1dc57e50fc2134af0e4d2e4cd721b34f3088a73) |
| The old key approves a payment | refused |
| The new key approves a payment | [1a6ece49…](https://stellar.expert/explorer/testnet/tx/1a6ece494595452e3f38437e855f3f7e5e405bda1e9c7b3aa2053c0fd4763302) |

## The zero-signature loop, from the scripts

`scripts/loop-lab.mjs`. A delegating account with no loop guard
([CC6GWEQZ…](https://stellar.expert/explorer/testnet/contract/CC6GWEQZLMK546AOXJ6B7G6B323LCJ6PHYQUELWHX4ZWUFZRLTGXA2LB))
and a stock OpenZeppelin stellar-accounts 0.8.0 smart account that lists it
as a `Delegated` signer
([CA3RQGAU…](https://stellar.expert/explorer/testnet/contract/CA3RQGAUT7C7ZMIWDR4O6RAJIEJAZEHU7O4QGCWOHMDKSQXWBWURUZFB)).

- A thief holding no key of either account took all 100 XLM:
  [dc44bd1c…](https://stellar.expert/explorer/testnet/tx/dc44bd1c9290c5c69cbc13a9af4c910938793755e7c45ef4046cdf545cbe9631).
  The authorization's only "signature" is the OpenZeppelin account's
  `Delegated` signer with empty bytes.
- A Knotless family refused the same OpenZeppelin account three ways:
  `check_wallet` returned `LoopRisk`, founding a family with it failed, and
  the thief's zero-signature authorization against the family failed. Mom's
  real approval still paid.

## Reproduce

```sh
make build
cd scripts && npm ci
KNOTLESS_NETWORK=testnet node family.mjs
KNOTLESS_NETWORK=testnet node loop-lab.mjs
cd ../app && npm ci && npm run build
E2E_NETWORK=testnet npm run e2e
```
