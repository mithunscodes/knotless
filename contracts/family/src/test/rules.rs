use knotless_member_wallet::testutils::{self as wt, Ed25519Key};
#[allow(unused_imports)]
use soroban_sdk::Env;
use soroban_sdk::{testutils::Address as _, Address, Map, Vec};
use std::vec;

use super::{can_create, Fam, DAY};
use crate::Error;

#[test]
fn adding_a_member_needs_the_threshold() {
    let f = Fam::new(2, 2, 100);
    let grandma_key = Ed25519Key::from_seed(50);
    let grandma = super::member_wallet(&f.env, &grandma_key);
    let add = f.invocation("add_member", vec![wt::sc_address(&grandma)]);

    f.approve(add.clone(), &[0]);
    assert!(
        f.client().try_add_member(&grandma).is_err(),
        "one member can't"
    );

    f.approve(add, &[0, 1]);
    f.client().add_member(&grandma);
    assert_eq!(f.client().config().members.len(), 3);
}

#[test]
fn rule_changes_without_approvals_are_refused() {
    let f = Fam::new(2, 1, 100);
    f.env.set_auths(&[]);
    assert!(f.client().try_set_threshold(&1).is_err());
    let stranger = f.stranger();
    f.approve(
        f.invocation("set_threshold", vec![wt::to_scval(&f.env, 1u32)]),
        &[stranger],
    );
    assert!(f.client().try_set_threshold(&1).is_err());
}

#[test]
fn removing_a_member_cannot_lock_the_family_out() {
    let f = Fam::new(2, 2, 100);
    let mom = f.wallets[0].0.clone();
    f.approve(
        f.invocation("remove_member", vec![wt::sc_address(&mom)]),
        &[0, 1],
    );
    assert_eq!(
        f.client().try_remove_member(&mom),
        Err(Ok(Error::InvalidThreshold)),
        "one member left can't reach a threshold of two"
    );

    let f = Fam::new(3, 2, 100);
    let dad = f.wallets[1].0.clone();
    f.approve(
        f.invocation("remove_member", vec![wt::sc_address(&dad)]),
        &[0, 1],
    );
    f.client().remove_member(&dad);
    assert_eq!(f.client().config().members.len(), 2);
    assert!(!f.pay(&[1, 2], 500), "the removed member no longer counts");
    assert!(f.pay(&[0, 2], 500));
}

#[test]
fn the_threshold_must_be_reachable() {
    let f = Fam::new(3, 2, 100);
    for bad in [0u32, 4] {
        f.approve(
            f.invocation("set_threshold", vec![wt::to_scval(&f.env, bad)]),
            &[0, 1],
        );
        assert_eq!(
            f.client().try_set_threshold(&bad),
            Err(Ok(Error::InvalidThreshold))
        );
    }
    f.approve(
        f.invocation("set_threshold", vec![wt::to_scval(&f.env, 3u32)]),
        &[0, 1],
    );
    f.client().set_threshold(&3);
    assert!(!f.pay(&[0, 1], 500));
    assert!(f.pay(&[0, 1, 2], 500));
}

#[test]
fn changing_and_removing_a_budget() {
    let f = Fam::new(2, 2, 100);
    assert!(f.pay(&[0], 100));

    let raise = f.invocation(
        "set_solo_limit",
        vec![
            wt::sc_address(&f.token),
            wt::to_scval(&f.env, Some(300i128)),
        ],
    );
    f.approve(raise, &[0, 1]);
    f.client().set_solo_limit(&f.token, &Some(300));
    assert!(f.pay(&[0], 200), "spent 100 of the new 300");
    assert!(!f.pay(&[0], 1));

    let remove = f.invocation(
        "set_solo_limit",
        vec![wt::sc_address(&f.token), wt::to_scval(&f.env, None::<i128>)],
    );
    f.approve(remove, &[0, 1]);
    f.client().set_solo_limit(&f.token, &None);
    assert_eq!(f.client().budget(&f.token), None);
    f.advance(DAY);
    assert!(!f.pay(&[0], 1), "no budget: everything needs two");
}

#[test]
fn negative_budgets_and_empty_windows_are_refused() {
    let f = Fam::new(2, 2, 100);
    let neg = f.invocation(
        "set_solo_limit",
        vec![wt::sc_address(&f.token), wt::to_scval(&f.env, Some(-1i128))],
    );
    f.approve(neg, &[0, 1]);
    assert_eq!(
        f.client().try_set_solo_limit(&f.token, &Some(-1)),
        Err(Ok(Error::InvalidAmount))
    );
    f.approve(
        f.invocation("set_window", vec![wt::to_scval(&f.env, 0u64)]),
        &[0, 1],
    );
    assert_eq!(f.client().try_set_window(&0), Err(Ok(Error::InvalidAmount)));
}

#[test]
fn bad_families_cannot_be_created() {
    let f = Fam::new(2, 2, 100);
    let env = &f.env;
    let mom = f.wallets[0].0.clone();
    let dad = f.wallets[1].0.clone();
    let budget = Map::from_array(env, [(f.token.clone(), 100i128)]);
    let leaf = Vec::from_array(env, [f.leaf.clone()]);
    let both = Vec::from_array(env, [mom.clone(), dad.clone()]);
    let no_caps = Map::<Address, i128>::new(env);

    type Case = (Vec<Address>, u32, Map<Address, i128>, u64);
    let cases: [Case; 6] = [
        (
            Vec::from_array(env, [mom.clone(), mom.clone()]),
            1,
            budget.clone(),
            DAY,
        ),
        (both.clone(), 0, budget.clone(), DAY),
        (both.clone(), 3, budget.clone(), DAY),
        (Vec::new(env), 1, budget.clone(), DAY),
        (
            both.clone(),
            2,
            Map::from_array(env, [(f.token.clone(), -5i128)]),
            DAY,
        ),
        (both.clone(), 2, budget.clone(), 0),
    ];
    for (members, threshold, limits, window) in cases {
        assert!(!can_create(
            env,
            (
                members,
                threshold,
                limits,
                no_caps.clone(),
                window,
                leaf.clone()
            )
        ));
    }
    // A plain random contract address isn't a vetted wallet.
    assert!(!can_create(
        env,
        (
            Vec::from_array(env, [Address::generate(env)]),
            1u32,
            budget.clone(),
            no_caps.clone(),
            DAY,
            leaf.clone()
        ),
    ));
    // A negative per-payment cap.
    assert!(!can_create(
        env,
        (
            both.clone(),
            2u32,
            budget.clone(),
            Map::from_array(env, [(f.token.clone(), -1i128)]),
            DAY,
            leaf.clone()
        ),
    ));
    // And the control: a good family can be created.
    assert!(can_create(env, (both, 2u32, budget, no_caps, DAY, leaf)));
}

#[test]
fn changing_and_removing_the_per_payment_cap() {
    let f = Fam::with_cap(2, 2, 100, Some(30));
    assert!(!f.pay(&[0], 31), "over the cap");

    let set = |cap: Option<i128>| {
        f.invocation(
            "set_payment_cap",
            vec![wt::sc_address(&f.token), wt::to_scval(&f.env, cap)],
        )
    };
    f.approve(set(Some(50)), &[0]);
    assert!(
        f.client().try_set_payment_cap(&f.token, &Some(50)).is_err(),
        "one member can't raise the cap"
    );
    f.approve(set(Some(50)), &[0, 1]);
    f.client().set_payment_cap(&f.token, &Some(50));
    assert_eq!(f.client().budget(&f.token).unwrap().per_payment, Some(50));
    assert!(f.pay(&[0], 50));
    assert!(!f.pay(&[0], 51));

    f.approve(set(Some(-1)), &[0, 1]);
    assert_eq!(
        f.client().try_set_payment_cap(&f.token, &Some(-1)),
        Err(Ok(Error::InvalidAmount))
    );

    f.approve(set(None), &[0, 1]);
    f.client().set_payment_cap(&f.token, &None);
    assert_eq!(f.client().budget(&f.token).unwrap().per_payment, None);
    assert!(f.pay(&[0], 50), "only the daily budget is left: 50 of 100");
    assert!(!f.pay(&[0], 1));
}
