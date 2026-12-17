//! # DELIBERATELY UNSAFE: the loop wallet
//!
//! A wallet that authenticates its one signer with
//! `signer.require_auth_for_args(..)`, the way OpenZeppelin's
//! `Signer::Delegated` does. That is harmless on its own. It becomes a
//! zero-signature loop when the signer is an account that delegates back to
//! this wallet with CAP-71 `delegate_auth`: the host sees the signer as this
//! wallet's invoker and approves it without any signature, so each account
//! vouches for the other.
//!
//! The Knotless tests and the Loop Lab use it to show the hazard and the
//! guard that stops it. Never hold funds with it.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Address, Env, IntoVal, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NoSigner = 1,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Signer,
}

#[contract]
pub struct LoopWallet;

#[contractimpl]
impl LoopWallet {
    pub fn __constructor(env: Env, signer: Address) {
        env.storage().instance().set(&Key::Signer, &signer);
    }
}

#[contractimpl]
impl CustomAccountInterface for LoopWallet {
    type Signature = ();
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        _signature: (),
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let signer: Address = env
            .storage()
            .instance()
            .get(&Key::Signer)
            .ok_or(Error::NoSigner)?;
        signer.require_auth_for_args((signature_payload.to_bytes(),).into_val(&env));
        Ok(())
    }
}
