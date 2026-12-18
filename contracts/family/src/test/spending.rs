use knotless_member_wallet::testutils::{self as wt, Ed25519Key};
use soroban_sdk::{
    testutils::{Address as _, Events as _},
    token::StellarAssetClient,
    Address, Event as _,
};
use std::vec;

use super::{Fam, DAY, FUNDS, START};
use crate::events::Approved;

#[test]
fn one_member_spends_alone_within_the_daily_budget() {
    let f = Fam::new(2, 2, 100);
    assert!(f.pay(&[0], 60));
    assert!(
        f.pay(&[1], 40),
        "the budget is the family's, shared by members"
    );
    assert!(!f.pay(&[0], 1), "the budget is used up");
    assert_eq!(f.balance(&f.shop), 100);

    let budget = f.client().budget(&f.token).unwrap();
    assert_eq!((budget.limit, budget.spent), (100, 100));
    assert_eq!(budget.resets_at, START + DAY);
}

#[test]
fn two_members_spend_beyond_the_budget() {
    let f = Fam::new(2, 2, 100);
    assert!(f.pay(&[0, 1], 5_000));
    assert_eq!(f.balance(&f.shop), 5_000);
    assert_eq!(f.balance(&f.family), FUNDS - 5_000);
    let budget = f.client().budget(&f.token).unwrap();
    assert_eq!(
        budget.spent, 0,
        "family-approved spends don't use the solo budget"
    );
}

#[test]
fn the_budget_reopens_after_the_window() {
    let f = Fam::new(2, 2, 100);
    assert!(f.pay(&[0], 100));
    f.advance(DAY - 1);
    assert!(!f.pay(&[0], 1));
    f.advance(1);
    assert!(f.pay(&[0], 100));
    assert_eq!(f.balance(&f.shop), 200);
}

#[test]
fn a_refused_spend_uses_none_of_the_budget() {
    let f = Fam::new(2, 2, 100);
    assert!(!f.pay(&[0], 101));
    assert!(f.pay(&[0], 100));
}

#[test]
fn a_zero_budget_means_every_spend_needs_the_threshold() {
    let f = Fam::new(3, 2, 0);
    assert!(!f.pay(&[0], 1));
    assert!(f.pay(&[0, 2], 1));
}

#[test]
fn a_threshold_of_one_lets_any_member_do_anything() {
    let f = Fam::new(2, 1, 0);
    assert!(f.pay(&[1], 9_000));
}

#[test]
fn approvals_from_strangers_are_refused() {
    let f = Fam::new(2, 2, 100);
    let stranger = f.stranger();
    assert!(!f.pay(&[stranger], 1), "a stranger alone");
    assert!(
        !f.pay(&[0, stranger], 500),
        "a stranger can't make up the threshold"
    );
    assert_eq!(f.balance(&f.shop), 0);
}

#[test]
fn a_forged_member_signature_is_refused() {
    let f = Fam::new(2, 2, 100);
    let thief = Ed25519Key::from_seed(66);
    f.approve_signed_by(f.transfer_invocation(10), &[(0, &thief)]);
    assert!(f
        .token_client()
        .try_transfer(&f.family, &f.shop, &10)
        .is_err());
    assert_eq!(f.balance(&f.shop), 0);
}

#[test]
fn an_authorization_without_approvals_is_refused() {
    let f = Fam::new(2, 2, 100);
    assert!(!f.pay(&[], 1));
    f.env.set_auths(&[]);
    assert!(f
        .token_client()
        .try_transfer(&f.family, &f.shop, &1)
        .is_err());
}

#[test]
fn only_transfers_of_budgeted_tokens_count_as_small() {
    let f = Fam::new(2, 2, 100);

    // An allowance is not a transfer, however small.
    let approve = wt::invocation(
        &f.token,
        "approve",
        vec![
            wt::sc_address(&f.family),
            wt::sc_address(&f.shop),
            wt::to_scval(&f.env, 1i128),
            wt::to_scval(&f.env, 200u32),
        ],
    );
    f.approve(approve.clone(), &[0]);
    assert!(f
        .token_client()
        .try_approve(&f.family, &f.shop, &1, &200)
        .is_err());
    f.approve(approve, &[0, 1]);
    f.token_client().approve(&f.family, &f.shop, &1, &200);

    // A token with no solo budget needs the threshold for any amount.
    let other = f
        .env
        .register_stellar_asset_contract_v2(Address::generate(&f.env))
        .address();
    f.env.mock_all_auths();
    StellarAssetClient::new(&f.env, &other).mint(&f.family, &50);
    let transfer = wt::invocation(
        &other,
        "transfer",
        vec![
            wt::sc_address(&f.family),
            wt::sc_address(&f.shop),
            wt::to_scval(&f.env, 1i128),
        ],
    );
    let other_client = soroban_sdk::token::TokenClient::new(&f.env, &other);
    f.approve(transfer.clone(), &[0]);
    assert!(other_client.try_transfer(&f.family, &f.shop, &1).is_err());
    f.approve(transfer, &[0, 1]);
    other_client.transfer(&f.family, &f.shop, &1);
}

#[test]
fn approvals_are_published() {
    let f = Fam::new(2, 2, 100);
    assert!(f.pay(&[1], 5));
    let mine = f.env.events().all().filter_by_contract(&f.family);
    let solo = Approved {
        approvers: soroban_sdk::vec![&f.env, f.wallets[1].0.clone()],
        solo: true,
    };
    assert_eq!(mine.events(), &[solo.to_xdr(&f.env, &f.family)]);

    assert!(f.pay(&[0, 1], 500));
    let mine = f.env.events().all().filter_by_contract(&f.family);
    let mut approvers = soroban_sdk::vec![&f.env, f.wallets[0].0.clone(), f.wallets[1].0.clone()];
    if f.wallets[1].0 < f.wallets[0].0 {
        approvers = soroban_sdk::vec![&f.env, f.wallets[1].0.clone(), f.wallets[0].0.clone()];
    }
    let family = Approved {
        approvers,
        solo: false,
    };
    assert_eq!(mine.events(), &[family.to_xdr(&f.env, &f.family)]);
}

#[test]
fn a_payment_over_the_cap_needs_the_threshold_even_within_the_budget() {
    let f = Fam::with_cap(2, 2, 100, Some(40));
    assert!(!f.pay(&[0], 41), "over the cap, though the budget has 100");
    assert!(f.pay(&[0], 40), "at the cap");
    assert!(f.pay(&[1], 40));
    assert!(
        !f.pay(&[0], 21),
        "under the cap, but only 20 of the budget is left"
    );
    assert!(f.pay(&[0], 20));
    assert!(f.pay(&[0, 1], 500), "two members aren't capped");

    let budget = f.client().budget(&f.token).unwrap();
    assert_eq!((budget.spent, budget.per_payment), (100, Some(40)));
}
