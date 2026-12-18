//! CAP-85 external references: a wallet's code can change without the
//! wallet doing anything, when whoever owns the reference repoints it. The
//! guard resolves each wallet's code at every authorization, so the family
//! notices at once.

use knotless_member_wallet::testutils::Ed25519Key;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, ContractExecutable, ContractExecutableRef, Env, Map, String, Vec,
};

use super::{code_of, member_wallet, DAY, FUNDS, MEMBER_WALLET_WASM, START};
use crate::{Error, FamilyAccount, FamilyAccountClient};

mod loop_wallet_wasm {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/knotless_loop_wallet.wasm"
    );
}

/// A wallet provider that publishes wallet code through an executable
/// reference. Test-only: anyone can repoint it.
#[contract]
pub struct WalletProvider;

#[contractimpl]
impl WalletProvider {
    pub fn publish(env: Env, tag: String, wasm_hash: BytesN<32>) {
        env.executable_refs().set(&tag, &wasm_hash);
    }
}

#[test]
fn a_wallet_repointed_through_an_external_reference_is_refused_at_once() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(START);
    let wallet_code = env.deployer().upload_contract_wasm(MEMBER_WALLET_WASM);
    let other_code = env.deployer().upload_contract_wasm(loop_wallet_wasm::WASM);

    // Mom's wallet runs whatever the provider's "member-wallet" reference
    // points at. Today that's the vetted member wallet.
    let provider = env.register(WalletProvider, ());
    let tag = String::from_str(&env, "member-wallet");
    let publish = WalletProviderClient::new(&env, &provider);
    publish.publish(&tag, &wallet_code);
    env.mock_all_auths();
    let mom_key = Ed25519Key::from_seed(1);
    let mom = env
        .deployer()
        .with_address(Address::generate(&env), [1u8; 32])
        .deploy_contract(
            ContractExecutable::ExternalRef(ContractExecutableRef {
                owner: provider.clone(),
                tag: tag.clone(),
            }),
            (mom_key.signer(&env),),
        );
    let dad_key = Ed25519Key::from_seed(2);
    let dad = member_wallet(&env, &dad_key);
    assert_eq!(
        code_of(&env, &mom),
        wallet_code,
        "resolved through the reference"
    );

    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let family = env.register(
        FamilyAccount,
        (
            Vec::from_array(&env, [mom.clone(), dad.clone()]),
            2u32,
            Map::from_array(&env, [(token.clone(), 100i128)]),
            Map::<Address, i128>::new(&env),
            DAY,
            Vec::from_array(&env, [wallet_code.clone()]),
        ),
    );
    StellarAssetClient::new(&env, &token).mint(&family, &FUNDS);
    let fam = FamilyAccountClient::new(&env, &family);
    assert_eq!(fam.try_check_wallet(&mom), Ok(Ok(())));

    // The provider repoints the reference. Mom did nothing.
    publish.publish(&tag, &other_code);
    assert_eq!(code_of(&env, &mom), other_code);
    assert_eq!(fam.try_check_wallet(&mom), Err(Ok(Error::LoopRisk)));
    assert_eq!(
        fam.try_check_wallet(&dad),
        Ok(Ok(())),
        "Dad's wallet is unaffected"
    );

    // From the very next authorization, Mom's approvals stop counting, even
    // with her real key.
    let shop = Address::generate(&env);
    let e = &env;
    let pay = |nonce: i64, approvers: &[(&Address, &Ed25519Key)]| -> bool {
        use knotless_member_wallet::testutils::{self as wt, DelegateSigner};
        use soroban_sdk::xdr::ScVal;
        use std::{boxed::Box, vec, vec::Vec as StdVec};
        type Sign<'a> = Box<dyn Fn(&[u8; 32]) -> ScVal + 'a>;
        let signers: StdVec<(Address, Sign)> = approvers
            .iter()
            .map(|&(w, k)| {
                let s: Sign = Box::new(move |p: &[u8; 32]| wt::to_scval(e, k.sign(e, p)));
                (w.clone(), s)
            })
            .collect();
        let delegates: StdVec<(Address, DelegateSigner)> = signers
            .iter()
            .map(|(a, f)| (a.clone(), f.as_ref() as DelegateSigner))
            .collect();
        let inv = wt::invocation(
            &token,
            "transfer",
            vec![
                wt::sc_address(&family),
                wt::sc_address(&shop),
                wt::to_scval(e, 10i128),
            ],
        );
        e.set_auths(&[wt::delegated_entry(e, &family, nonce, 200, inv, &delegates)]);
        TokenClient::new(e, &token)
            .try_transfer(&family, &shop, &10)
            .is_ok()
    };
    assert!(!pay(1, &[(&mom, &mom_key)]));
    assert!(!pay(2, &[(&mom, &mom_key), (&dad, &dad_key)]));
    assert!(pay(3, &[(&dad, &dad_key)]), "Dad alone, within the budget");
    assert_eq!(TokenClient::new(&env, &token).balance(&shop), 10);
}
