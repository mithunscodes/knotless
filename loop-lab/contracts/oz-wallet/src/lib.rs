//! A stock OpenZeppelin smart account. Nothing here changes OpenZeppelin's
//! logic: `__check_auth` is `do_check_auth`, and the constructor adds one
//! default context rule with the given signers.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    Address, BytesN, Env, Map, String, Val, Vec,
};
use stellar_accounts::smart_account::{
    add_context_rule, do_check_auth, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType,
    Signer, SmartAccount, SmartAccountError,
};

#[contract]
pub struct OzWallet;

#[contractimpl]
impl OzWallet {
    pub fn __constructor(e: Env, signers: Vec<Signer>) {
        add_context_rule(
            &e,
            &ContextRuleType::Default,
            &String::from_str(&e, "default"),
            None,
            &signers,
            &Map::<Address, Val>::new(&e),
        );
    }
}

#[contractimpl]
impl CustomAccountInterface for OzWallet {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), SmartAccountError> {
        do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for OzWallet {}

#[cfg(test)]
mod test;
