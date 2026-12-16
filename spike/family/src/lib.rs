//! Knotless family account (kill-test cut).
//!
//! A shared account that holds no key of its own. It authorizes purely by
//! CAP-71 native delegation to its members' own wallets. Spends up to
//! `solo_limit` need one member; larger spends need two. A loop guard
//! refuses any delegate whose code could authenticate back through this
//! account (only plain G accounts and allow-listed leaf Wasm are accepted).
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, Address, BytesN, Env, Executable, TryFromVal, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NoDelegates = 1,
    NotAMember = 2,
    LoopRisk = 3,
    NeedsSecondMember = 4,
}

#[contracttype]
enum Key {
    Member(Address),
    SoloLimit,
    SafeCode(BytesN<32>),
}

#[contract]
pub struct Family;

#[contractimpl]
impl Family {
    pub fn __constructor(e: Env, members: Vec<Address>, solo_limit: i128) {
        for m in members.iter() {
            e.storage().instance().set(&Key::Member(m), &());
        }
        e.storage().instance().set(&Key::SoloLimit, &solo_limit);
    }

    pub fn is_member(e: Env, who: Address) -> bool {
        e.storage().instance().has(&Key::Member(who))
    }
}

fn largest_transfer(ctx: &Vec<Context>) -> i128 {
    let mut max = 0i128;
    for c in ctx.iter() {
        if let Context::Contract(cc) = c {
            if cc.fn_name == symbol_short!("transfer") {
                let a = cc
                    .args
                    .get(2)
                    .and_then(|v| i128::try_from_val(cc.args.env(), &v).ok())
                    .unwrap_or(i128::MAX);
                if a > max {
                    max = a;
                }
            } else {
                // Any non-transfer call is treated as "big".
                max = i128::MAX;
            }
        } else {
            max = i128::MAX;
        }
    }
    max
}

#[contractimpl]
impl CustomAccountInterface for Family {
    type Signature = ();
    type Error = Error;

    fn __check_auth(e: Env, _p: Hash<32>, _s: (), ctx: Vec<Context>) -> Result<(), Error> {
        let delegates = e.custom_account().get_delegated_signers();
        if delegates.is_empty() {
            return Err(Error::NoDelegates);
        }
        for d in delegates.iter() {
            if !e.storage().instance().has(&Key::Member(d.clone())) {
                return Err(Error::NotAMember);
            }
            // Loop guard, checked at every authorization (code can change).
            let safe = match d.executable() {
                Some(Executable::Account) => true,
                Some(Executable::Wasm(h)) => e.storage().instance().has(&Key::SafeCode(h)),
                _ => false,
            };
            if !safe {
                return Err(Error::LoopRisk);
            }
        }
        let limit: i128 = e.storage().instance().get(&Key::SoloLimit).unwrap();
        if largest_transfer(&ctx) > limit && delegates.len() < 2 {
            return Err(Error::NeedsSecondMember);
        }
        for d in delegates.iter() {
            e.custom_account().delegate_auth(&d);
        }
        Ok(())
    }
}
