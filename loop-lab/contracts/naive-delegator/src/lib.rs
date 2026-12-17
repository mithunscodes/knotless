//! A delegating account with no loop guard, in the shape of the
//! `ModularAccount` example in soroban-sdk's `custom_account` docs: it
//! checks that each delegate the authorization names is a registered signer,
//! then hands the authorization to each one with `delegate_auth`. Nothing
//! checks what a delegate's code does with it.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Address, Env, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NoDelegates = 1,
    UnknownDelegate = 2,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Signer(Address),
}

#[contract]
pub struct NaiveDelegator;

#[contractimpl]
impl NaiveDelegator {
    pub fn __constructor(env: Env, signers: Vec<Address>) {
        for signer in signers.iter() {
            env.storage().instance().set(&Key::Signer(signer), &());
        }
    }

    /// Registers another signer. Test and demo setup only: no auth, so the
    /// Loop Lab can wire the loop after both accounts exist.
    pub fn add_signer_unchecked(env: Env, signer: Address) {
        env.storage().instance().set(&Key::Signer(signer), &());
    }
}

#[contractimpl]
impl CustomAccountInterface for NaiveDelegator {
    type Signature = ();
    type Error = Error;

    fn __check_auth(
        env: Env,
        _signature_payload: Hash<32>,
        _signature: (),
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let delegates = env.custom_account().get_delegated_signers();
        if delegates.is_empty() {
            return Err(Error::NoDelegates);
        }
        for delegate in delegates.iter() {
            if !env.storage().instance().has(&Key::Signer(delegate.clone())) {
                return Err(Error::UnknownDelegate);
            }
        }
        for delegate in delegates.iter() {
            env.custom_account().delegate_auth(&delegate);
        }
        Ok(())
    }
}
