//! The loop guard.
//!
//! Under CAP-71, a delegator hands its authorization to a delegate's
//! `__check_auth`. If that delegate authenticates any of its own signers with
//! `require_auth` on the delegator (as OpenZeppelin's `Signer::Delegated`
//! does), the host sees the delegator as the delegate's invoker and approves
//! it without a signature. The two accounts then vouch for each other and a
//! transfer goes through with zero signatures. OpenZeppelin documents that
//! this can't be detected from inside the delegate. It can from here: we
//! know who we delegate to, and we can read their code.

use soroban_sdk::{Address, BytesN, Env, Executable, Vec};

use crate::{storage::Config, Error};

/// Accepts a member wallet only if it can't authenticate back through this
/// account:
///
/// * a classic G account, verified natively by its ed25519 keys, or
/// * a contract whose current code is on the family's vetted leaf list.
///   `Address::executable` resolves CAP-85 external references, so the hash
///   checked is the code that will actually run.
///
/// Runs at every authorization, not only when a member joins, because a
/// wallet's code can change after it joins.
pub(crate) fn check_wallet(
    env: &Env,
    leaf_codes: &Vec<BytesN<32>>,
    wallet: &Address,
) -> Result<(), Error> {
    if *wallet == env.current_contract_address() {
        return Err(Error::LoopRisk);
    }
    match wallet.executable() {
        Some(Executable::Account) => Ok(()),
        Some(Executable::Wasm(hash)) if leaf_codes.contains(&hash) => Ok(()),
        _ => Err(Error::LoopRisk),
    }
}

/// Members whose wallets could approve right now.
pub(crate) fn approving_members(env: &Env, cfg: &Config) -> u32 {
    cfg.members
        .iter()
        .filter(|m| check_wallet(env, &cfg.leaf_codes, m).is_ok())
        .count() as u32
}
