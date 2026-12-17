extern crate std;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use proptest::prelude::*;
use soroban_sdk::{testutils::Ledger, vec, BytesN, Env, IntoVal, Vec};

use crate::{
    testutils::{self, Assertion, Ed25519Key, PasskeyKey},
    webauthn, Error, MemberWallet, MemberWalletClient, Proof, Signer,
};

const PAYLOAD: [u8; 32] = [7; 32];

fn setup(signer: impl FnOnce(&Env) -> Signer) -> (Env, soroban_sdk::Address) {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let signer = signer(&env);
    let wallet = env.register(MemberWallet, (signer,));
    (env, wallet)
}

fn check(env: &Env, wallet: &soroban_sdk::Address, payload: &[u8; 32], proof: Proof) -> bool {
    env.try_invoke_contract_check_auth::<Error>(
        wallet,
        &BytesN::from_array(env, payload),
        proof.into_val(env),
        &Vec::new(env),
    )
    .is_ok()
}

fn check_err(env: &Env, wallet: &soroban_sdk::Address, proof: Proof) -> Option<Error> {
    match env.try_invoke_contract_check_auth::<Error>(
        wallet,
        &BytesN::from_array(env, &PAYLOAD),
        proof.into_val(env),
        &Vec::new(env),
    ) {
        Err(Ok(e)) => Some(e),
        _ => None,
    }
}

#[test]
fn ed25519_key_unlocks() {
    let key = Ed25519Key::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    assert!(check(&env, &wallet, &PAYLOAD, key.sign(&env, &PAYLOAD)));
}

#[test]
fn ed25519_signature_over_another_payload_fails() {
    let key = Ed25519Key::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    assert!(!check(&env, &wallet, &PAYLOAD, key.sign(&env, &[8; 32])));
}

#[test]
fn unknown_key_is_refused() {
    let key = Ed25519Key::from_seed(1);
    let stranger = Ed25519Key::from_seed(2);
    let (env, wallet) = setup(|e| key.signer(e));
    assert_eq!(
        check_err(&env, &wallet, stranger.sign(&env, &PAYLOAD)),
        Some(Error::UnknownSigner)
    );
    let passkey = PasskeyKey::from_seed(2);
    assert_eq!(
        check_err(&env, &wallet, passkey.sign(&env, &PAYLOAD)),
        Some(Error::UnknownSigner)
    );
}

#[test]
fn passkey_assertion_unlocks() {
    let key = PasskeyKey::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    assert!(check(&env, &wallet, &PAYLOAD, key.sign(&env, &PAYLOAD)));
}

#[test]
fn passkey_assertion_for_another_challenge_is_refused() {
    let key = PasskeyKey::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    let proof = key.sign_with(
        &env,
        &PAYLOAD,
        &Assertion {
            challenge: Some([9; 32]),
            ..Default::default()
        },
    );
    assert_eq!(check_err(&env, &wallet, proof), Some(Error::WrongChallenge));
}

#[test]
fn passkey_registration_response_is_refused() {
    let key = PasskeyKey::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    let proof = key.sign_with(
        &env,
        &PAYLOAD,
        &Assertion {
            client_data_type: "webauthn.create",
            ..Default::default()
        },
    );
    assert_eq!(check_err(&env, &wallet, proof), Some(Error::WrongType));
}

#[test]
fn passkey_needs_user_presence_and_verification() {
    let key = PasskeyKey::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    let no_uv = key.sign_with(
        &env,
        &PAYLOAD,
        &Assertion {
            flags: 0x01,
            ..Default::default()
        },
    );
    assert_eq!(
        check_err(&env, &wallet, no_uv),
        Some(Error::UserNotVerified)
    );
    let no_up = key.sign_with(
        &env,
        &PAYLOAD,
        &Assertion {
            flags: 0x04,
            ..Default::default()
        },
    );
    assert_eq!(check_err(&env, &wallet, no_up), Some(Error::UserNotPresent));
}

#[test]
fn passkey_high_s_signature_is_refused() {
    let key = PasskeyKey::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    // Find a payload whose signature comes out with a high `s`.
    for i in 0u8..64 {
        let payload = [i; 32];
        let a = Assertion {
            keep_high_s: true,
            ..Default::default()
        };
        let (proof, was_high) = key.sign_detailed(&env, &payload, &a);
        if was_high {
            assert!(!check(&env, &wallet, &payload, proof));
            assert!(check(&env, &wallet, &payload, key.sign(&env, &payload)));
            return;
        }
    }
    panic!("no high-s signature found");
}

#[test]
fn passkey_tampered_authenticator_data_is_refused() {
    let key = PasskeyKey::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    let Proof::Passkey(pk, mut sig) = key.sign(&env, &PAYLOAD) else {
        unreachable!()
    };
    // Bump the signature counter after signing.
    sig.authenticator_data.set(36, 1);
    assert!(!check(&env, &wallet, &PAYLOAD, Proof::Passkey(pk, sig)));
}

#[test]
fn oversized_client_data_is_refused() {
    let key = PasskeyKey::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    let Proof::Passkey(pk, mut sig) = key.sign(&env, &PAYLOAD) else {
        unreachable!()
    };
    let padding = [b' '; webauthn::MAX_CLIENT_DATA];
    sig.client_data_json
        .append(&soroban_sdk::Bytes::from_slice(&env, &padding));
    assert_eq!(
        check_err(&env, &wallet, Proof::Passkey(pk, sig)),
        Some(Error::ClientDataTooLong)
    );
}

#[test]
fn new_phone_adds_its_passkey_then_retires_the_old_one() {
    let old_phone = PasskeyKey::from_seed(1);
    let new_phone = PasskeyKey::from_seed(2);
    let (env, wallet) = setup(|e| old_phone.signer(e));
    let client = MemberWalletClient::new(&env, &wallet);
    let exp = env.ledger().sequence() + 100;

    // The old phone adds the new phone's passkey.
    let add = testutils::invocation(
        &wallet,
        "add_signer",
        std::vec![testutils::to_scval(&env, new_phone.signer(&env))],
    );
    env.set_auths(&[testutils::self_entry(&env, &wallet, 1, exp, add, |p| {
        old_phone.sign(&env, p)
    })]);
    client.add_signer(&new_phone.signer(&env));

    // The new phone retires the old one.
    let remove = testutils::invocation(
        &wallet,
        "remove_signer",
        std::vec![testutils::to_scval(&env, old_phone.signer(&env))],
    );
    env.set_auths(&[testutils::self_entry(&env, &wallet, 2, exp, remove, |p| {
        new_phone.sign(&env, p)
    })]);
    client.remove_signer(&old_phone.signer(&env));

    assert_eq!(client.signers(), vec![&env, new_phone.signer(&env)]);
    assert_eq!(
        check_err(&env, &wallet, old_phone.sign(&env, &PAYLOAD)),
        Some(Error::UnknownSigner)
    );
    assert!(check(
        &env,
        &wallet,
        &PAYLOAD,
        new_phone.sign(&env, &PAYLOAD)
    ));
}

#[test]
fn last_signer_cannot_be_removed() {
    let key = Ed25519Key::from_seed(1);
    let (env, wallet) = setup(|e| key.signer(e));
    let client = MemberWalletClient::new(&env, &wallet);
    let exp = env.ledger().sequence() + 100;
    let remove = testutils::invocation(
        &wallet,
        "remove_signer",
        std::vec![testutils::to_scval(&env, key.signer(&env))],
    );
    env.set_auths(&[testutils::self_entry(&env, &wallet, 1, exp, remove, |p| {
        key.sign(&env, p)
    })]);
    assert_eq!(
        client.try_remove_signer(&key.signer(&env)),
        Err(Ok(Error::LastSigner))
    );
}

#[test]
fn rule_changes_need_the_wallets_own_key() {
    let key = Ed25519Key::from_seed(1);
    let attacker = Ed25519Key::from_seed(66);
    let (env, wallet) = setup(|e| key.signer(e));
    let client = MemberWalletClient::new(&env, &wallet);
    let exp = env.ledger().sequence() + 100;
    let add = testutils::invocation(
        &wallet,
        "add_signer",
        std::vec![testutils::to_scval(&env, attacker.signer(&env))],
    );
    env.set_auths(&[testutils::self_entry(&env, &wallet, 1, exp, add, |p| {
        attacker.sign(&env, p)
    })]);
    assert!(client.try_add_signer(&attacker.signer(&env)).is_err());
    env.set_auths(&[]);
    assert!(client.try_add_signer(&attacker.signer(&env)).is_err());
    assert_eq!(client.signers(), vec![&env, key.signer(&env)]);
}

proptest! {
    #[test]
    fn base64url_matches_reference(bytes in prop::array::uniform32(any::<u8>())) {
        let mut out = [0u8; 43];
        webauthn::base64url_32(&bytes, &mut out);
        prop_assert_eq!(std::str::from_utf8(&out).unwrap(), URL_SAFE_NO_PAD.encode(bytes));
    }

    #[test]
    fn passkey_proofs_bind_the_payload(seed in 1u64..1000, a in prop::array::uniform32(any::<u8>()), b in prop::array::uniform32(any::<u8>())) {
        let key = PasskeyKey::from_seed(seed);
        let (env, wallet) = setup(|e| key.signer(e));
        prop_assert!(check(&env, &wallet, &a, key.sign(&env, &a)));
        if a != b {
            prop_assert!(!check(&env, &wallet, &b, key.sign(&env, &a)));
        }
    }
}
