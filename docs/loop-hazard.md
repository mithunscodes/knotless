# The zero-signature loop

## The short version

Under CAP-71 (Protocol 27), an account can delegate its authorization: its
`__check_auth` calls `delegate_auth(delegate)`, and the host runs the
delegate's `__check_auth` with the same payload and contexts.

Some accounts authenticate a signer by asking that signer to authorize:
`signer.require_auth_for_args(..)`. OpenZeppelin's `Signer::Delegated` works
this way. When the host evaluates that `require_auth`, it checks whether the
signer is the **invoker** of the current frame, and if so, approves it
without a signature, because a contract calling you has, by definition,
authorized that call.

Put the two together and the accounts vouch for each other:

```mermaid
sequenceDiagram
    participant T as Token
    participant V as Delegating account (victim)
    participant W as Wallet with Delegated(victim)
    T->>V: require_auth(transfer everything)
    V->>W: delegate_auth (W is a registered delegate)
    Note over W: authenticate Delegated(victim):<br/>victim.require_auth_for_args(..)
    W->>V: is the victim authorized?
    Note over V: the victim invoked this frame,<br/>so the host approves it, no signature
    V-->>W: yes
    W-->>V: approved
    V-->>T: approved
```

Nobody signed anything. In the Loop Lab, a thief who holds no key of either
account moves the victim's whole balance.

## Where it is documented

- OpenZeppelin `stellar-accounts` 0.8.0, `src/smart_account/storage.rs`, on
  `validate_no_delegated_context_contract`: it lists two cases in which a
  `Delegated(addr)` signer is authorized without any signature, the first
  being `addr` delegating to the smart account through CAP-71, and says
  neither is detectable from within the smart account.
- CAP-89 (draft, targeting Protocol 31) proposes protocol changes to close
  this class of problem.

## Why the delegator can stop it

The delegate can't see the loop: from inside its `__check_auth`, the
delegator is just its caller. The delegator can: it chooses whom to
delegate to, and Soroban lets it read any address's code with
`Address::executable()`.

So a Knotless family account only delegates to wallets that can't call back:

- **Classic G accounts.** The host verifies them by their ed25519 keys; they
  run no code.
- **Contracts whose code is on the family's vetted list of leaf wallets.** A
  leaf wallet's `__check_auth` verifies a signature and asks nobody else to
  authorize anything. The Knotless member wallet is one.

And it checks at **every** authorization, not only when a member joins,
because code changes:

- A wallet can upgrade itself (`update_current_contract`).
- A wallet deployed from a CAP-85 external executable reference (Protocol 28)
  runs whatever the reference's owner points the reference at. The owner can
  change the code of every wallet using that reference at once, with no
  transaction from the wallets themselves. `Address::executable()` resolves
  the reference, so the guard always checks the code that will actually run.

## Reproducing it

- Rust, unmodified OpenZeppelin code: `cd loop-lab && cargo test`.
- Rust, Knotless: `cargo test -p knotless-family guard` and
  `cargo test -p knotless-family cap85`.
- A real node: `make node && make e2e` runs `scripts/loop-lab.mjs`, which
  drains a guard-less account with zero signatures and then shows a Knotless
  family refusing the same wallet.
