//! # Knotless family account
//!
//! A shared Stellar account that holds no key of its own. It approves only
//! through its members' own wallets, using CAP-71 native delegation
//! (Protocol 27): the authorization names which members approve
//! (`ADDRESS_WITH_DELEGATES` credentials), the account checks them against
//! its rules, and hands the authorization to each one with
//! `delegate_auth`, where the member's own wallet verifies its own signature.
//!
//! * **Small spends**: fewer than `threshold` members may approve transfers
//!   of a budgeted token, while the family's solo budget for that token lasts
//!   in the current window and no single payment is over the token's
//!   per-payment cap.
//! * **Everything else** (bigger spends, any other call, every rule change)
//!   needs `threshold` distinct members.
//! * **Loop guard**: every approving wallet is checked at every
//!   authorization. It must be a classic G account, or a contract whose
//!   current code is on the family's list of vetted leaf wallets. See
//!   [`guard`] and `docs/loop-hazard.md`.
//!
//! A member who changes keys (a new phone, or a lost one dropped from another
//! device) does it in their own wallet. Every family account that delegates
//! to that wallet keeps working unchanged.
#![no_std]

mod budget;
mod error;
mod events;
mod guard;
mod policy;
mod storage;

#[cfg(test)]
extern crate std;

#[cfg(test)]
mod test;

pub use error::Error;
pub use storage::{Config, Spent};

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl, contracttype,
    crypto::Hash,
    panic_with_error, Address, BytesN, ContractExecutable, Env, Map, Vec,
};
use storage::{MAX_BUDGETED_TOKENS, MAX_LEAF_CODES, MAX_MEMBERS};

/// One token's solo budget at a point in time.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BudgetView {
    /// Most that fewer than `threshold` members can move per window.
    pub limit: i128,
    /// Moved so far in the current window.
    pub spent: i128,
    /// Most that fewer than `threshold` members can move in one payment, or
    /// `None` if only the window budget applies.
    pub per_payment: Option<i128>,
    /// When the current window closes. Zero when no window is open.
    pub resets_at: u64,
}

#[contract]
pub struct FamilyAccount;

#[contractimpl]
impl FamilyAccount {
    /// Creates the family.
    ///
    /// * `members`: member wallets (G accounts or vetted leaf contract
    ///   wallets). Deploy contract wallets first, so their code can be
    ///   checked.
    /// * `threshold`: approvals needed beyond the solo budget.
    /// * `solo_limits`: solo budget per token contract, per window.
    /// * `payment_caps`: most one solo payment may move, per token contract.
    /// * `window_secs`: length of a budget window, e.g. 86400 for a day.
    /// * `leaf_codes`: Wasm hashes of vetted leaf wallets.
    pub fn __constructor(
        env: Env,
        members: Vec<Address>,
        threshold: u32,
        solo_limits: Map<Address, i128>,
        payment_caps: Map<Address, i128>,
        window_secs: u64,
        leaf_codes: Vec<BytesN<32>>,
    ) {
        if members.len() > MAX_MEMBERS
            || solo_limits.len() > MAX_BUDGETED_TOKENS
            || payment_caps.len() > MAX_BUDGETED_TOKENS
            || leaf_codes.len() > MAX_LEAF_CODES
        {
            panic_with_error!(&env, Error::LimitReached);
        }
        if window_secs == 0
            || solo_limits.values().iter().any(|l| l < 0)
            || payment_caps.values().iter().any(|c| c < 0)
        {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let mut cfg = Config {
            members: Vec::new(&env),
            threshold,
            solo_limits,
            payment_caps,
            window_secs,
            leaf_codes: Vec::new(&env),
        };
        for code in leaf_codes.iter() {
            if !cfg.leaf_codes.contains(&code) {
                cfg.leaf_codes.push_back(code);
            }
        }
        for member in members.iter() {
            if cfg.members.contains(&member) {
                panic_with_error!(&env, Error::AlreadyMember);
            }
            if let Err(e) = guard::check_wallet(&env, &cfg.leaf_codes, &member) {
                panic_with_error!(&env, e);
            }
            cfg.members.push_back(member);
        }
        if let Err(e) = save(&env, &cfg) {
            panic_with_error!(&env, e);
        }
    }

    // ----- Rule changes. Each needs `threshold` members. -----

    /// Adds a member wallet. It must pass the loop guard now.
    pub fn add_member(env: Env, member: Address) -> Result<(), Error> {
        let mut cfg = authorized(&env);
        if cfg.members.contains(&member) {
            return Err(Error::AlreadyMember);
        }
        if cfg.members.len() >= MAX_MEMBERS {
            return Err(Error::LimitReached);
        }
        guard::check_wallet(&env, &cfg.leaf_codes, &member)?;
        cfg.members.push_back(member.clone());
        save(&env, &cfg)?;
        events::MemberAdded { member }.publish(&env);
        Ok(())
    }

    /// Removes a member. Refused if the remaining members couldn't reach the
    /// threshold.
    pub fn remove_member(env: Env, member: Address) -> Result<(), Error> {
        let mut cfg = authorized(&env);
        let index = cfg
            .members
            .first_index_of(&member)
            .ok_or(Error::UnknownMember)?;
        cfg.members.remove(index);
        save(&env, &cfg)?;
        events::MemberRemoved { member }.publish(&env);
        Ok(())
    }

    /// Sets how many members must approve anything beyond the solo budget.
    pub fn set_threshold(env: Env, threshold: u32) -> Result<(), Error> {
        let mut cfg = authorized(&env);
        cfg.threshold = threshold;
        save(&env, &cfg)?;
        events::ThresholdChanged { threshold }.publish(&env);
        Ok(())
    }

    /// Sets a token's solo budget per window, or removes it with `None`, after
    /// which every transfer of that token needs `threshold` members.
    pub fn set_solo_limit(env: Env, token: Address, limit: Option<i128>) -> Result<(), Error> {
        let mut cfg = authorized(&env);
        match limit {
            Some(l) if l < 0 => return Err(Error::InvalidAmount),
            Some(l) => {
                if !cfg.solo_limits.contains_key(token.clone())
                    && cfg.solo_limits.len() >= MAX_BUDGETED_TOKENS
                {
                    return Err(Error::LimitReached);
                }
                cfg.solo_limits.set(token.clone(), l);
            }
            None => {
                cfg.solo_limits.remove(token.clone());
                let mut book = storage::spent_book(&env);
                book.remove(token.clone());
                storage::set_spent_book(&env, &book);
            }
        }
        save(&env, &cfg)?;
        events::SoloLimitChanged { token, limit }.publish(&env);
        Ok(())
    }

    /// Sets the most one solo payment of `token` may move, or removes the
    /// cap with `None`, after which only the solo budget limits it. Payments
    /// over the cap need `threshold` members.
    pub fn set_payment_cap(env: Env, token: Address, cap: Option<i128>) -> Result<(), Error> {
        let mut cfg = authorized(&env);
        match cap {
            Some(c) if c < 0 => return Err(Error::InvalidAmount),
            Some(c) => {
                if !cfg.payment_caps.contains_key(token.clone())
                    && cfg.payment_caps.len() >= MAX_BUDGETED_TOKENS
                {
                    return Err(Error::LimitReached);
                }
                cfg.payment_caps.set(token.clone(), c);
            }
            None => {
                cfg.payment_caps.remove(token.clone());
            }
        }
        save(&env, &cfg)?;
        events::PaymentCapChanged { token, cap }.publish(&env);
        Ok(())
    }

    /// Sets the length of a solo budget window. Takes effect from the next
    /// window.
    pub fn set_window(env: Env, window_secs: u64) -> Result<(), Error> {
        let mut cfg = authorized(&env);
        if window_secs == 0 {
            return Err(Error::InvalidAmount);
        }
        cfg.window_secs = window_secs;
        save(&env, &cfg)?;
        events::WindowChanged { window_secs }.publish(&env);
        Ok(())
    }

    /// Vets or un-vets a contract wallet's code. Un-vetting is refused if the
    /// members still able to approve couldn't reach the threshold.
    pub fn set_leaf_code(env: Env, wasm_hash: BytesN<32>, vetted: bool) -> Result<(), Error> {
        let mut cfg = authorized(&env);
        let index = cfg.leaf_codes.first_index_of(&wasm_hash);
        match (vetted, index) {
            (true, None) => {
                if cfg.leaf_codes.len() >= MAX_LEAF_CODES {
                    return Err(Error::LimitReached);
                }
                cfg.leaf_codes.push_back(wasm_hash.clone());
            }
            (false, Some(i)) => {
                cfg.leaf_codes.remove(i);
            }
            _ => {}
        }
        save(&env, &cfg)?;
        events::LeafCodeChanged { wasm_hash, vetted }.publish(&env);
        Ok(())
    }

    /// Replaces this account's own code with uploaded Wasm. Only a Wasm hash
    /// is accepted: pointing the account at a CAP-85 external reference would
    /// hand control of its code to the reference's owner.
    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        authorized(&env);
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(wasm_hash.clone()));
        events::Upgraded { wasm_hash }.publish(&env);
    }

    // ----- Reads -----

    /// The family's rules.
    pub fn config(env: Env) -> Config {
        storage::config(&env)
    }

    /// A token's solo budget right now, or `None` if it has none.
    pub fn budget(env: Env, token: Address) -> Option<BudgetView> {
        let cfg = storage::config(&env);
        let limit = cfg.solo_limits.get(token.clone())?;
        let now = env.ledger().timestamp();
        let prev = storage::spent_book(&env).get(token.clone());
        let window = budget::open_window(prev, now, cfg.window_secs);
        let open = prev.is_some_and(|p| p == window);
        Some(BudgetView {
            limit,
            spent: window.amount,
            per_payment: cfg.payment_caps.get(token),
            resets_at: if open {
                window.window_start.saturating_add(cfg.window_secs)
            } else {
                0
            },
        })
    }

    /// Whether a wallet would pass the loop guard, so apps can check a wallet
    /// before proposing it as a member.
    pub fn check_wallet(env: Env, wallet: Address) -> Result<(), Error> {
        let cfg = storage::config(&env);
        guard::check_wallet(&env, &cfg.leaf_codes, &wallet)
    }
}

#[contractimpl]
impl CustomAccountInterface for FamilyAccount {
    /// The account holds no key, so its own signature is always empty. The
    /// approvals are the delegated signers attached to the authorization.
    type Signature = ();
    type Error = Error;

    fn __check_auth(
        env: Env,
        _signature_payload: Hash<32>,
        _signature: (),
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let cfg = storage::config(&env);
        let approvers = env.custom_account().get_delegated_signers();
        if approvers.is_empty() {
            return Err(Error::NoApprovals);
        }
        // The host rejects duplicate delegates, so each approver is distinct.
        for approver in approvers.iter() {
            if !cfg.members.contains(&approver) {
                return Err(Error::NotAMember);
            }
            guard::check_wallet(&env, &cfg.leaf_codes, &approver)?;
        }

        let solo = approvers.len() < cfg.threshold;
        if solo {
            let spends = policy::solo_spends(&env, &cfg, &auth_contexts)?;
            let now = env.ledger().timestamp();
            let mut book = storage::spent_book(&env);
            for (token, amount) in spends.iter() {
                let limit = cfg
                    .solo_limits
                    .get(token.clone())
                    .ok_or(Error::NeedsMoreApprovals)?;
                // One authorization is one payment, however many transfers it
                // is split into.
                if cfg
                    .payment_caps
                    .get(token.clone())
                    .is_some_and(|cap| amount > cap)
                {
                    return Err(Error::OverPaymentCap);
                }
                let next =
                    budget::charge(book.get(token.clone()), now, cfg.window_secs, limit, amount)?;
                book.set(token, next);
            }
            storage::set_spent_book(&env, &book);
        }
        storage::bump(&env);

        events::Approved {
            approvers: approvers.clone(),
            solo,
        }
        .publish(&env);

        // Each member's own wallet now verifies its own signature over the
        // same payload. If any of them fails, the whole authorization fails.
        for approver in approvers.iter() {
            env.custom_account().delegate_auth(&approver);
        }
        Ok(())
    }
}

/// Requires `threshold` members (through `__check_auth`) and returns the
/// current rules.
fn authorized(env: &Env) -> Config {
    env.current_contract_address().require_auth();
    storage::config(env)
}

/// Validates and stores the rules. The threshold must be reachable by the
/// members whose wallets can approve right now, so no change can lock the
/// family out.
fn save(env: &Env, cfg: &Config) -> Result<(), Error> {
    if cfg.threshold == 0 || cfg.threshold > guard::approving_members(env, cfg) {
        return Err(Error::InvalidThreshold);
    }
    storage::set_config(env, cfg);
    storage::bump(env);
    Ok(())
}
