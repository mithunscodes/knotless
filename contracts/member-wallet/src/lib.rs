//! # Knotless member wallet
//!
//! A personal smart wallet unlocked by a passkey (WebAuthn, P-256) or an
//! ed25519 key, with room for up to [`MAX_SIGNERS`] of them so a member can
//! add a new device and retire a lost one.
//!
//! It is a **leaf wallet**: `__check_auth` verifies exactly one signature
//! and never asks any other address to authorize anything. That property is
//! what lets a Knotless family account vet this code and delegate to it: a
//! leaf can't authenticate back through the account that delegated to it, so
//! the zero-signature loop is impossible.
#![no_std]

mod webauthn;

#[cfg(any(test, feature = "testutils"))]
pub mod testutils;

#[cfg(test)]
mod test;

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    Bytes, BytesN, ContractExecutable, Env, Vec,
};

pub const MAX_SIGNERS: u32 = 10;

const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const BUMP_TO: u32 = 90 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The proof's key is not one of this wallet's signers.
    UnknownSigner = 1,
    /// The key is already a signer.
    AlreadySigner = 2,
    /// The wallet can't drop its last signer.
    LastSigner = 3,
    /// Too many signers.
    TooManySigners = 4,
    /// Client data is longer than 1024 bytes.
    ClientDataTooLong = 10,
    /// Client data is not a `webauthn.get` assertion.
    WrongType = 11,
    /// Client data's challenge is not this authorization's payload.
    WrongChallenge = 12,
    /// Authenticator data is shorter than 37 bytes.
    AuthenticatorDataTooShort = 13,
    /// The authenticator didn't report user presence.
    UserNotPresent = 14,
    /// The authenticator didn't report user verification.
    UserNotVerified = 15,
}

/// A key that can unlock the wallet.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Signer {
    /// A passkey: its SEC-1 uncompressed P-256 public key.
    Passkey(BytesN<65>),
    /// An ed25519 public key, for scripts and the command line.
    Ed25519(BytesN<32>),
}

/// A WebAuthn assertion, as the browser returns it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WebAuthnSignature {
    pub authenticator_data: Bytes,
    pub client_data_json: Bytes,
    /// Compact `r || s`, with `s` in low form.
    pub signature: BytesN<64>,
}

/// The wallet's signature: which key signed, and the signature.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Proof {
    Passkey(BytesN<65>, WebAuthnSignature),
    Ed25519(BytesN<32>, BytesN<64>),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerAdded {
    pub signer: Signer,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerRemoved {
    pub signer: Signer,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Upgraded {
    pub executable: ContractExecutable,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Signers,
}

#[contract]
pub struct MemberWallet;

#[contractimpl]
impl MemberWallet {
    pub fn __constructor(env: Env, signer: Signer) {
        let signers = Vec::from_array(&env, [signer]);
        set_signers(&env, &signers);
    }

    /// The keys that can unlock this wallet.
    pub fn signers(env: Env) -> Vec<Signer> {
        signers(&env)
    }

    /// Adds a key, e.g. a passkey on a new phone. Needs one of the current
    /// keys.
    pub fn add_signer(env: Env, signer: Signer) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let mut signers = signers(&env);
        if signers.contains(&signer) {
            return Err(Error::AlreadySigner);
        }
        if signers.len() >= MAX_SIGNERS {
            return Err(Error::TooManySigners);
        }
        signers.push_back(signer.clone());
        set_signers(&env, &signers);
        SignerAdded { signer }.publish(&env);
        Ok(())
    }

    /// Removes a key, e.g. the passkey on a lost phone. From then on it
    /// fails everywhere this wallet is used, including every family account
    /// that delegates to it. Needs one of the current keys.
    pub fn remove_signer(env: Env, signer: Signer) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let mut signers = signers(&env);
        let index = signers
            .first_index_of(&signer)
            .ok_or(Error::UnknownSigner)?;
        if signers.len() == 1 {
            return Err(Error::LastSigner);
        }
        signers.remove(index);
        set_signers(&env, &signers);
        SignerRemoved { signer }.publish(&env);
        Ok(())
    }

    /// Replaces this wallet's code, with a Wasm hash or a CAP-85 external
    /// reference. With a reference, whoever owns it can change this wallet's
    /// code later without any action from the wallet. Family accounts resolve
    /// a wallet's code at every authorization, so code they haven't vetted is
    /// refused however it got there.
    pub fn upgrade(env: Env, executable: ContractExecutable) {
        env.current_contract_address().require_auth();
        env.deployer().update_current_contract(executable.clone());
        Upgraded { executable }.publish(&env);
    }
}

#[contractimpl]
impl CustomAccountInterface for MemberWallet {
    type Signature = Proof;
    type Error = Error;

    /// Verifies one signature over the payload. Nothing else: no calls to
    /// other contracts and no `require_auth`, which keeps this a leaf.
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        proof: Proof,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let signers = signers(&env);
        match proof {
            Proof::Ed25519(public_key, signature) => {
                if !signers.contains(Signer::Ed25519(public_key.clone())) {
                    return Err(Error::UnknownSigner);
                }
                env.crypto().ed25519_verify(
                    &public_key,
                    &Bytes::from(signature_payload.to_bytes()),
                    &signature,
                );
            }
            Proof::Passkey(public_key, signature) => {
                if !signers.contains(Signer::Passkey(public_key.clone())) {
                    return Err(Error::UnknownSigner);
                }
                webauthn::verify(&env, &signature_payload, &public_key, &signature)?;
            }
        }
        env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
        Ok(())
    }
}

fn signers(env: &Env) -> Vec<Signer> {
    // Written by the constructor, so it is always present.
    env.storage().instance().get(&Key::Signers).unwrap()
}

fn set_signers(env: &Env, signers: &Vec<Signer>) {
    env.storage().instance().set(&Key::Signers, signers);
    env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}
