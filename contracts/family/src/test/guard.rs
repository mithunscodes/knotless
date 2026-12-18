//! The loop guard, and the zero-signature loop it exists to stop.

use knotless_loop_wallet::LoopWallet;
use knotless_member_wallet::testutils::{self as wt, DelegateSigner};
use soroban_sdk::{
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    xdr::ScVal,
    Address, Env, Map, Vec,
};
use std::vec;

use super::{can_create, code_of, Fam, DAY, FUNDS};
use crate::{Error, FamilyAccount, FamilyAccountClient};

/// A family whose one member is a loop wallet that names the family as its
/// signer, with the loop wallet's code on the vetted list. Vetting it is the
/// mistake the guard exists to prevent; making it here shows the loop is
/// real when the guard is bypassed.
struct Looped {
    env: Env,
    family: Address,
    looper: Address,
    token: Address,
    thief: Address,
}

fn family_with_vetted_loop_wallet() -> Looped {
    let env = Env::default();
    let family = Address::generate(&env);
    let looper = env.register(LoopWallet, (family.clone(),));
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let loop_code = code_of(&env, &looper);
    env.register_at(
        &family,
        FamilyAccount,
        (
            Vec::from_array(&env, [looper.clone()]),
            1u32,
            Map::<Address, i128>::new(&env),
            Map::<Address, i128>::new(&env),
            DAY,
            Vec::from_array(&env, [loop_code]),
        ),
    );
    env.mock_all_auths();
    StellarAssetClient::new(&env, &token).mint(&family, &FUNDS);
    env.set_auths(&[]);
    Looped {
        thief: Address::generate(&env),
        env,
        family,
        looper,
        token,
    }
}

/// The attacker's authorization: the family, approved by the loop wallet,
/// with no signature anywhere.
fn steal_everything(l: &Looped, nonce: i64) -> bool {
    let inv = wt::invocation(
        &l.token,
        "transfer",
        vec![
            wt::sc_address(&l.family),
            wt::sc_address(&l.thief),
            wt::to_scval(&l.env, FUNDS),
        ],
    );
    let no_signature = |_: &[u8; 32]| ScVal::Void;
    let delegates: [(Address, DelegateSigner); 1] = [(l.looper.clone(), &no_signature)];
    l.env.set_auths(&[wt::delegated_entry(
        &l.env,
        &l.family,
        nonce,
        l.env.ledger().sequence() + 100,
        inv,
        &delegates,
    )]);
    TokenClient::new(&l.env, &l.token)
        .try_transfer(&l.family, &l.thief, &FUNDS)
        .is_ok()
}

#[test]
fn the_zero_signature_loop_is_real_when_a_loop_wallet_is_vetted() {
    let l = family_with_vetted_loop_wallet();
    assert!(steal_everything(&l, 1), "drained with no key at all");
    assert_eq!(TokenClient::new(&l.env, &l.token).balance(&l.thief), FUNDS);
}

#[test]
fn un_vetting_the_code_stops_the_loop_at_the_next_authorization() {
    let l = family_with_vetted_loop_wallet();
    let client = FamilyAccountClient::new(&l.env, &l.family);
    let loop_code = code_of(&l.env, &l.looper);
    // Add an honest member, so the family can still reach its threshold
    // once the loop wallet stops counting.
    let mom_key = knotless_member_wallet::testutils::Ed25519Key::from_seed(7);
    let mom = super::member_wallet(&l.env, &mom_key);
    l.env.mock_all_auths();
    client.set_leaf_code(&code_of(&l.env, &mom), &true);
    client.add_member(&mom);
    client.set_leaf_code(&loop_code, &false);
    l.env.set_auths(&[]);

    assert!(
        !steal_everything(&l, 2),
        "the guard now refuses the loop wallet"
    );
    assert_eq!(client.check_wallet_result(&l.looper), Err(Error::LoopRisk));
    assert_eq!(TokenClient::new(&l.env, &l.token).balance(&l.family), FUNDS);
}

#[test]
fn a_loop_wallet_cannot_join() {
    let f = Fam::new(2, 2, 100);
    let looper = f.env.register(LoopWallet, (f.family.clone(),));
    assert_eq!(
        f.client().check_wallet_result(&looper),
        Err(Error::LoopRisk)
    );

    f.approve(
        f.invocation("add_member", vec![wt::sc_address(&looper)]),
        &[0, 1],
    );
    assert_eq!(f.client().try_add_member(&looper), Err(Ok(Error::LoopRisk)));

    assert!(
        !can_create(
            &f.env,
            (
                Vec::from_array(&f.env, [looper]),
                1u32,
                Map::<Address, i128>::new(&f.env),
                DAY,
                Vec::from_array(&f.env, [f.leaf.clone()]),
            ),
        ),
        "nor be a founding member"
    );
}

#[test]
fn the_family_cannot_be_its_own_member() {
    let f = Fam::new(2, 2, 100);
    assert_eq!(
        f.client().check_wallet_result(&f.family),
        Err(Error::LoopRisk)
    );
}

#[test]
fn vetted_wallets_and_unknown_addresses() {
    let f = Fam::new(2, 2, 100);
    assert_eq!(f.client().check_wallet_result(&f.wallets[0].0), Ok(()));
    assert_eq!(
        f.client().check_wallet_result(&Address::generate(&f.env)),
        Err(Error::LoopRisk),
        "an address with no contract or account behind it"
    );
}

impl FamilyAccountClient<'_> {
    /// `check_wallet` as a plain result.
    fn check_wallet_result(&self, wallet: &Address) -> Result<(), Error> {
        match self.try_check_wallet(wallet) {
            Ok(Ok(())) => Ok(()),
            Err(Ok(e)) => Err(e),
            other => panic!("unexpected: {other:?}"),
        }
    }
}
