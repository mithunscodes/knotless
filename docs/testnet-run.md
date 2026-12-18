# Testnet run, 17 December 2026

Everything below ran on the public Stellar testnet (protocol 30,
`Test SDF Network ; September 2015`) on 17 December 2026. Each link opens
the transaction on stellar.expert. Testnet is reset from time to time; after
a reset these links stop working, and the commands at the end recreate all
of it.

This run predates the per-payment cap (added 18 December 2026), so the
family below has a daily allowance only.

## Passkeys, from the web app

`app/e2e/passkeys.mjs` with `E2E_NETWORK=testnet`: the web app in headless
Chrome, with Chrome's virtual WebAuthn authenticator. The passkeys are P-256
credentials made by Chrome's WebAuthn stack, and each member wallet verifies
its passkey's assertion on chain. All 20 checks passed. Family account
[CCIV6NWP…](https://stellar.expert/explorer/testnet/contract/CCIV6NWPJIFZS2GCPCNJZZMWYDWLEBQXKYYHJEW3M4G3VDHBCIU66WKJ).

| Step | Transaction |
| --- | --- |
| Mom pays 60 XLM alone, one passkey | [3538bba7…](https://stellar.expert/explorer/testnet/tx/3538bba7da51e66b610c1eb76b6b9c50b7c0c6441d6f229c9baeca15f8a2ce8f) |
| Dad pays 40 XLM alone (same daily allowance) | [5bdfd0ab…](https://stellar.expert/explorer/testnet/tx/5bdfd0ab8c11e8d745401fd5e7bb2a19d9996c6fe258e8d97b88421ae84fde27) |
| Mom tries 1 XLM alone, allowance used up | refused in simulation: `NeedsMoreApprovals` |
| Mom and Dad pay 200 XLM, two passkeys | [f59f1202…](https://stellar.expert/explorer/testnet/tx/f59f1202456d1ae141e9fe79615b9277cb090cd9036098ee037c21dd916929c9) |
| Mom approves 120 XLM and sends Dad an approval link; Dad approves on a second device and that device submits | [48ec688f…](https://stellar.expert/explorer/testnet/tx/48ec688f09f011625bef2a1a0c9904329b9318a63de561d8b623fdd2289f6b8a) |
| Dad's old phone adds his new phone's passkey to his wallet | [ac45c676…](https://stellar.expert/explorer/testnet/tx/ac45c676c0ffdbd6cd51ff60721e4f4b1668d1a91f25ab5dd13b6ca3c1d0bb67) |
| Dad's new phone removes the old phone's passkey | [1f529370…](https://stellar.expert/explorer/testnet/tx/1f529370e9e25e50a859409d5bb79a760dee5bac139561e6a4e0f4190165b3c0) |
| Dad's old phone tries to approve a payment | refused in simulation by Dad's wallet: `UnknownSigner` |
| Mom and Dad (new phone) raise the daily allowance to 150 XLM | [133034ab…](https://stellar.expert/explorer/testnet/tx/133034ab0cf181590115844c4b00fbb95fbeb26dded62c51fae61e56edace9a9) |
| Dad pays 50 XLM alone with his new phone's passkey | [3adce6eb…](https://stellar.expert/explorer/testnet/tx/3adce6eb951937023f97c54fefca564129c5961b602539761540f17e662a6488) |

Decoded, every family payment and the allowance change carry one
authorization entry for the family account: credentials
`ADDRESS_WITH_DELEGATES`, the family's own signature `Void`, and one delegate
node per approving member wallet, each holding a `Proof::Passkey` with the
WebAuthn assertion. The family account itself never changed while Dad
changed phones.

The approval-link payment has exactly the same shape as the two-passkey
payment made in one browser. Mom's node was signed in her browser before the
link existed; Dad's node was signed on the second device, which knew nothing
about the family beyond the link. That works because every node in a
delegate tree signs the same payload (network, family address, nonce,
expiry ledger and call). In the test, the second device is a separate Chrome
profile whose virtual authenticator holds only a copy of Dad's passkey, not
a physical phone.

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
- The web app's Loop Lab page does the same in one click. Its run during the
  browser test drained another unguarded account the same way:
  [8260124f…](https://stellar.expert/explorer/testnet/tx/8260124faab88cfffa1a28c42ac2d0dd4849b2b920592c625376e6b0623f8652), whose
  only "signature" is again a `Delegated` signer with empty bytes.

## Reproduce

```sh
make build
cd scripts && npm ci
KNOTLESS_NETWORK=testnet node family.mjs
KNOTLESS_NETWORK=testnet node loop-lab.mjs
cd ../app && npm ci && npm run build
E2E_NETWORK=testnet npm run e2e
```
