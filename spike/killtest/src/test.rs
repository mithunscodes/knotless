extern crate std;

use super::*;
use soroban_sdk::{
    map,
    testutils::{Address as _, Ledger},
    vec,
    xdr::{
        InvokeContractArgs, ScAddress, ScVal, SorobanAddressCredentials,
        SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
        SorobanDelegateSignature, StringM, VecM,
    },
    Bytes, IntoVal, TryFromVal, Val,
};

/// A leaf signer used for the "honest path" of the guard: it approves and
/// never authenticates back through its invoker. (Stands in for a passkey
/// verifier account.)
#[contract]
pub struct LeafSigner;
#[contractimpl]
impl CustomAccountInterface for LeafSigner {
    type Signature = ();
    type Error = DelegatorError;
    fn __check_auth(_e: Env, _p: Hash<32>, _s: (), _c: Vec<Context>) -> Result<(), DelegatorError> {
        Ok(())
    }
}

fn sc(a: &Address) -> ScAddress {
    a.clone().try_into().unwrap()
}

/// What the OZ account receives as its "signature": one Delegated(member)
/// signer with EMPTY signature bytes. No key material anywhere.
fn empty_oz_payload(env: &Env, member: &Address) -> ScVal {
    let p = AuthPayload {
        signers: map![env, (Signer::Delegated(member.clone()), Bytes::new(env))],
        context_rule_ids: vec![env, 0u32],
    };
    let v: Val = p.into_val(env);
    ScVal::try_from_val(env, &v).unwrap()
}

/// Auth entry: `member` authorizes `vault.withdraw(member, amount)` with a
/// Void signature of its own, naming `delegate` as its CAP-71 delegate.
fn member_entry(
    vault: &Address,
    member: &Address,
    amount: i128,
    delegate: &Address,
    delegate_sig: ScVal,
) -> SorobanAuthorizationEntry {
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: sc(member),
                    nonce: 7,
                    signature_expiration_ledger: 1000,
                    signature: ScVal::Void,
                },
                delegates: std::vec![SorobanDelegateSignature {
                    address: sc(delegate),
                    signature: delegate_sig,
                    nested_delegates: VecM::default(),
                }]
                .try_into()
                .unwrap(),
            },
        ),
        root_invocation: SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: sc(vault),
                function_name: StringM::try_from("withdraw").unwrap().into(),
                args: std::vec![ScVal::Address(sc(member)), {let v: Val = amount.into_val(&soroban_sdk::Env::default()); ScVal::try_from_val(&soroban_sdk::Env::default(), &v).unwrap()}]
                    .try_into()
                    .unwrap(),
            }),
            sub_invocations: VecM::default(),
        },
    }
}

struct Setup {
    env: Env,
    vault: Address,
    member: Address,
    shared: Address,
}

/// The dangerous but plausible configuration: a member's native wallet (B)
/// accepts the shared OZ account (A) as a delegate (e.g. "let the family
/// account co-sign for me"), and A lists B as a Delegated signer.
fn setup(guard: bool) -> Setup {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let vault = env.register(Vault, ());
    let member = env.register(NativeDelegator, (guard,));
    let shared = env.register(OzAccount, (member.clone(),));
    NativeDelegatorClient::new(&env, &member).allow(&shared);
    Setup { env, vault, member, shared }
}

#[test]
fn kill_test_zero_signature_loop_unguarded() {
    let s = setup(false);
    let env = &s.env;
    env.set_auths(&[member_entry(
        &s.vault,
        &s.member,
        1_000_000,
        &s.shared,
        empty_oz_payload(env, &s.member),
    )]);
    // If this returns, the member's wallet authorized a withdrawal with zero
    // signatures anywhere in the tree.
    let out = VaultClient::new(env, &s.vault).withdraw(&s.member, &1_000_000);
    assert_eq!(out, 1_000_000);
    std::println!("UNGUARDED: withdraw(member, 1_000_000) authorized with ZERO signatures");
}

#[test]
fn kill_test_loop_guard_blocks_it() {
    let s = setup(true);
    let env = &s.env;
    env.set_auths(&[member_entry(
        &s.vault,
        &s.member,
        1_000_000,
        &s.shared,
        empty_oz_payload(env, &s.member),
    )]);
    let r = VaultClient::new(env, &s.vault).try_withdraw(&s.member, &1_000_000);
    std::println!("GUARDED: result = {:?}", r);
    assert!(r.is_err(), "guard must reject the loop");
}

#[test]
fn guard_still_allows_honest_leaf_signer() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let vault = env.register(Vault, ());
    let member = env.register(NativeDelegator, (true,));
    let leaf = env.register(LeafSigner, ());
    let client = NativeDelegatorClient::new(&env, &member);
    client.allow(&leaf);
    let exe = env.as_contract(&member, || leaf.executable());
    std::println!("leaf executable = {:?}", exe);
    match exe {
        Some(Executable::Wasm(h)) => client.allow_code(&h),
        other => panic!("unexpected executable {:?}", other),
    }
    env.set_auths(&[member_entry(&vault, &member, 5, &leaf, ScVal::Void)]);
    assert_eq!(VaultClient::new(&env, &vault).withdraw(&member, &5), 5);
}

#[test]
fn control_wrong_delegate_is_rejected() {
    // Sanity: the setup is not just "everything passes". An unknown delegate
    // must be refused by the unguarded delegator too.
    let s = setup(false);
    let env = &s.env;
    let stranger = env.register(LeafSigner, ());
    env.set_auths(&[member_entry(&s.vault, &s.member, 1, &stranger, ScVal::Void)]);
    assert!(VaultClient::new(env, &s.vault).try_withdraw(&s.member, &1).is_err());
}

#[test]
fn control_no_auth_is_rejected() {
    let s = setup(false);
    let env = &s.env;
    env.set_auths(&[]);
    let _ = Address::generate(env);
    assert!(VaultClient::new(env, &s.vault).try_withdraw(&s.member, &1).is_err());
}

#[test]
fn differential_guard_is_the_only_difference() {
    // Same guarded wallet, but the shared OZ account's code is (wrongly)
    // allow-listed: the zero-signature loop comes back. So the guard's code
    // check, and nothing else, is what blocks it.
    let s = setup(true);
    let env = &s.env;
    let h = match env.as_contract(&s.member, || s.shared.executable()) {
        Some(Executable::Wasm(h)) => h,
        o => panic!("{:?}", o),
    };
    NativeDelegatorClient::new(env, &s.member).allow_code(&h);
    env.set_auths(&[member_entry(&s.vault, &s.member, 9, &s.shared, empty_oz_payload(env, &s.member))]);
    assert_eq!(VaultClient::new(env, &s.vault).withdraw(&s.member, &9), 9);
}

#[test]
fn control_oz_check_really_runs() {
    // Unguarded, but the OZ payload points at a rule id that does not exist:
    // must fail. Proves the success above went through OZ's do_check_auth
    // and was not a host shortcut.
    let s = setup(false);
    let env = &s.env;
    let p = AuthPayload {
        signers: map![env, (Signer::Delegated(s.member.clone()), Bytes::new(env))],
        context_rule_ids: vec![env, 42u32],
    };
    let v: Val = p.into_val(env);
    let bad = ScVal::try_from_val(env, &v).unwrap();
    env.set_auths(&[member_entry(&s.vault, &s.member, 1, &s.shared, bad)]);
    assert!(VaultClient::new(env, &s.vault).try_withdraw(&s.member, &1).is_err());
}
