//! Day-1 kill test for Knotless.
//!
//! Question: can an OpenZeppelin smart account (stellar-accounts 0.8.0) that
//! lists a native CAP-71 delegator as a `Signer::Delegated` be made to
//! authorize the delegator with ZERO signatures, and does a loop guard that
//! inspects each delegate's code via `Address::executable()` stop it?
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Address, BytesN, Env, Executable, Map, String, Val, Vec,
};
use stellar_accounts::smart_account::{
    add_context_rule, do_check_auth, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, Signer, SmartAccount,
    SmartAccountError,
};

#[cfg(any(test, feature = "oz"))]
pub use oz::*;
#[cfg(any(test, feature = "oz"))]
mod oz {
use super::*;
/// "A": a stock OpenZeppelin smart account. Its only rule: anything is
/// allowed when `Delegated(member)` approves.
#[contract]
pub struct OzAccount;

#[contractimpl]
impl OzAccount {
    pub fn __constructor(e: Env, member: Address) {
        let signers = Vec::from_array(&e, [Signer::Delegated(member)]);
        add_context_rule(
            &e,
            &ContextRuleType::Default,
            &String::from_str(&e, "member"),
            None,
            &signers,
            &Map::new(&e),
        );
    }
}

#[contractimpl]
impl CustomAccountInterface for OzAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;
    fn __check_auth(
        e: Env,
        payload: Hash<32>,
        sigs: AuthPayload,
        ctx: Vec<Context>,
    ) -> Result<(), SmartAccountError> {
        do_check_auth(&e, &payload, &sigs, &ctx)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for OzAccount {}
}

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DelegatorError {
    NoDelegates = 1,
    UnknownDelegate = 2,
    LoopRisk = 3,
}

#[contracttype]
enum Key {
    Allowed(Address),
    Guard,
    SafeCode(BytesN<32>),
}

#[cfg(any(test, feature = "member"))]
pub use member::*;
#[cfg(any(test, feature = "member"))]
mod member {
use super::*;
/// "B": a native CAP-71 account (the shape of SDF's ModularAccount example).
/// It verifies nothing itself; it forwards auth to whichever allowed
/// delegates the auth entry names, via `delegate_auth`.
///
/// With `guard = true` it is the Knotless loop guard: a delegate is only
/// accepted if `Address::executable()` resolves to code on an allowlist of
/// leaf signers known not to authenticate back through their invoker.
#[contract]
pub struct NativeDelegator;

#[contractimpl]
impl NativeDelegator {
    pub fn __constructor(e: Env, guard: bool) {
        e.storage().instance().set(&Key::Guard, &guard);
    }
    pub fn allow(e: Env, delegate: Address) {
        e.storage().instance().set(&Key::Allowed(delegate), &());
    }
    pub fn allow_code(e: Env, wasm_hash: BytesN<32>) {
        e.storage().instance().set(&Key::SafeCode(wasm_hash), &());
    }
}

#[contractimpl]
impl CustomAccountInterface for NativeDelegator {
    type Signature = ();
    type Error = DelegatorError;
    fn __check_auth(
        e: Env,
        _payload: Hash<32>,
        _sig: (),
        _ctx: Vec<Context>,
    ) -> Result<(), DelegatorError> {
        let delegates = e.custom_account().get_delegated_signers();
        if delegates.is_empty() {
            return Err(DelegatorError::NoDelegates);
        }
        let guard: bool = e.storage().instance().get(&Key::Guard).unwrap_or(false);
        for d in delegates.iter() {
            if !e.storage().instance().has(&Key::Allowed(d.clone())) {
                return Err(DelegatorError::UnknownDelegate);
            }
            if guard {
                let safe = match d.executable() {
                    Some(Executable::Wasm(h)) => e.storage().instance().has(&Key::SafeCode(h)),
                    // Classic G accounts (plain ed25519 keys) cannot call back.
                    Some(Executable::Account) => true,
                    _ => false,
                };
                if !safe {
                    return Err(DelegatorError::LoopRisk);
                }
            }
        }
        for d in delegates.iter() {
            e.custom_account().delegate_auth(&d);
        }
        Ok(())
    }
}

}

/// Stand-in for a token: moving value out of `from` needs `from`'s auth.
#[cfg(test)]
#[contract]
pub struct Vault;

#[cfg(test)]
#[contractimpl]
impl Vault {
    pub fn withdraw(from: Address, amount: i128) -> i128 {
        from.require_auth();
        amount
    }
}

#[cfg(test)]
mod test;
