use soroban_sdk::{contracttype, Address, BytesN, Env, Map, Vec};

pub(crate) const MAX_MEMBERS: u32 = 10;
pub(crate) const MAX_BUDGETED_TOKENS: u32 = 8;
pub(crate) const MAX_LEAF_CODES: u32 = 16;

const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const BUMP_TO: u32 = 90 * DAY_IN_LEDGERS;

/// The family's rules.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Member wallets: classic G accounts, or contract wallets whose code is
    /// in `leaf_codes`.
    pub members: Vec<Address>,
    /// Distinct member approvals needed for anything beyond the solo budget,
    /// including every change to these rules.
    pub threshold: u32,
    /// Solo budget per token contract, per window.
    pub solo_limits: Map<Address, i128>,
    /// Most fewer than `threshold` members may move in one payment, per
    /// token contract. A token with no cap here is limited only by its solo
    /// budget.
    pub payment_caps: Map<Address, i128>,
    /// Length of a solo budget window, in seconds.
    pub window_secs: u64,
    /// Wasm hashes of contract wallets vetted as leaf wallets: wallets whose
    /// `__check_auth` only verifies signatures and never asks another
    /// address to authorize anything.
    pub leaf_codes: Vec<BytesN<32>>,
}

/// Solo spending of one token in the current window.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Spent {
    pub window_start: u64,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Spent,
}

pub(crate) fn config(env: &Env) -> Config {
    // Written by the constructor, so it is always present.
    env.storage().instance().get(&Key::Config).unwrap()
}

pub(crate) fn set_config(env: &Env, cfg: &Config) {
    env.storage().instance().set(&Key::Config, cfg);
}

pub(crate) fn spent_book(env: &Env) -> Map<Address, Spent> {
    env.storage()
        .instance()
        .get(&Key::Spent)
        .unwrap_or_else(|| Map::new(env))
}

pub(crate) fn set_spent_book(env: &Env, book: &Map<Address, Spent>) {
    env.storage().instance().set(&Key::Spent, book);
}

pub(crate) fn bump(env: &Env) {
    env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}
