mod cap85;
mod guard;
mod model;
mod rules;
mod spending;

use core::cell::Cell;
use std::{boxed::Box, vec, vec::Vec as StdVec};

use knotless_member_wallet::testutils::{self as wt, DelegateSigner, Ed25519Key};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    xdr::{ScVal, SorobanAuthorizedInvocation},
    Address, BytesN, Env, Executable, Map, Vec,
};

use crate::{FamilyAccount, FamilyAccountClient};

/// The member wallet as deployed: real Wasm, so every member wallet runs the
/// same code hash, as on chain. Build it first (`make build`).
mod member_wallet_wasm {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/knotless_member_wallet.wasm"
    );
}
pub(crate) const MEMBER_WALLET_WASM: &[u8] = member_wallet_wasm::WASM;

/// Deploys a member wallet unlocked by `key`.
pub(crate) fn member_wallet(env: &Env, key: &Ed25519Key) -> Address {
    env.register(MEMBER_WALLET_WASM, (key.signer(env),))
}

pub(crate) const START: u64 = 1_800_000_000;
pub(crate) const DAY: u64 = 86_400;
pub(crate) const FUNDS: i128 = 10_000;

/// A family of member wallets (ed25519 keys) holding one budgeted token,
/// plus one wallet that is not a member.
pub(crate) struct Fam {
    pub env: Env,
    pub family: Address,
    pub token: Address,
    /// `wallets[..n]` are members, `wallets[n]` is a stranger.
    pub wallets: StdVec<(Address, Ed25519Key)>,
    pub n: usize,
    pub leaf: BytesN<32>,
    pub shop: Address,
    nonce: Cell<i64>,
}

impl Fam {
    pub fn new(n: usize, threshold: u32, limit: i128) -> Self {
        Self::with_cap(n, threshold, limit, None)
    }

    /// Like [`Fam::new`], with a per-payment cap on solo payments.
    pub fn with_cap(n: usize, threshold: u32, limit: i128, cap: Option<i128>) -> Self {
        let env = Env::default();
        env.ledger().set_sequence_number(100);
        env.ledger().set_timestamp(START);
        let wallets: StdVec<_> = (0..=n)
            .map(|i| {
                let key = Ed25519Key::from_seed(i as u64 + 1);
                (member_wallet(&env, &key), key)
            })
            .collect();
        let leaf = code_of(&env, &wallets[0].0);
        let token = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        let family = env.register(
            FamilyAccount,
            (
                Vec::from_iter(&env, wallets[..n].iter().map(|(w, _)| w.clone())),
                threshold,
                Map::from_array(&env, [(token.clone(), limit)]),
                match cap {
                    Some(c) => Map::from_array(&env, [(token.clone(), c)]),
                    None => Map::new(&env),
                },
                DAY,
                Vec::from_array(&env, [leaf.clone()]),
            ),
        );
        env.mock_all_auths();
        StellarAssetClient::new(&env, &token).mint(&family, &FUNDS);
        env.set_auths(&[]);
        let shop = Address::generate(&env);
        Fam {
            env,
            family,
            token,
            wallets,
            n,
            leaf,
            shop,
            nonce: Cell::new(1),
        }
    }

    pub fn client(&self) -> FamilyAccountClient<'_> {
        FamilyAccountClient::new(&self.env, &self.family)
    }

    pub fn token_client(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.token)
    }

    pub fn stranger(&self) -> usize {
        self.n
    }

    fn next_nonce(&self) -> i64 {
        let n = self.nonce.get();
        self.nonce.set(n + 1);
        n
    }

    /// Attaches an authorization of `invocation` by the family, approved by
    /// `approvers` (indexes into `wallets`), each signing with its own key.
    pub fn approve(&self, invocation: SorobanAuthorizedInvocation, approvers: &[usize]) {
        let keys: StdVec<(usize, &Ed25519Key)> =
            approvers.iter().map(|&i| (i, &self.wallets[i].1)).collect();
        self.approve_signed_by(invocation, &keys);
    }

    /// Like [`Fam::approve`], but wallet `i` signs with `key`, which may be
    /// the wrong key.
    pub fn approve_signed_by(
        &self,
        invocation: SorobanAuthorizedInvocation,
        approvers: &[(usize, &Ed25519Key)],
    ) {
        let env = &self.env;
        type Sign<'a> = Box<dyn Fn(&[u8; 32]) -> ScVal + 'a>;
        let signers: StdVec<(Address, Sign)> = approvers
            .iter()
            .map(|&(i, key)| {
                let sign: Sign = Box::new(move |p: &[u8; 32]| wt::to_scval(env, key.sign(env, p)));
                (self.wallets[i].0.clone(), sign)
            })
            .collect();
        let delegates: StdVec<(Address, DelegateSigner)> = signers
            .iter()
            .map(|(a, f)| (a.clone(), f.as_ref() as DelegateSigner))
            .collect();
        let entry = wt::delegated_entry(
            env,
            &self.family,
            self.next_nonce(),
            env.ledger().sequence() + 100,
            invocation,
            &delegates,
        );
        env.set_auths(&[entry]);
    }

    pub fn transfer_invocation(&self, amount: i128) -> SorobanAuthorizedInvocation {
        wt::invocation(
            &self.token,
            "transfer",
            vec![
                wt::sc_address(&self.family),
                wt::sc_address(&self.shop),
                wt::to_scval(&self.env, amount),
            ],
        )
    }

    /// Pays `amount` to the shop, approved by `approvers`. Returns whether
    /// it went through.
    pub fn pay(&self, approvers: &[usize], amount: i128) -> bool {
        self.approve(self.transfer_invocation(amount), approvers);
        self.token_client()
            .try_transfer(&self.family, &self.shop, &amount)
            .is_ok()
    }

    pub fn balance(&self, who: &Address) -> i128 {
        self.token_client().balance(who)
    }

    pub fn advance(&self, secs: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + secs);
    }

    pub fn invocation(&self, fn_name: &str, args: StdVec<ScVal>) -> SorobanAuthorizedInvocation {
        wt::invocation(&self.family, fn_name, args)
    }
}

/// The Wasm hash a contract runs.
pub(crate) fn code_of(env: &Env, contract: &Address) -> BytesN<32> {
    let _ = env;
    match contract.executable() {
        Some(Executable::Wasm(hash)) => hash,
        other => panic!("not a Wasm contract: {other:?}"),
    }
}

/// Whether deploying a family with these arguments succeeds. The test host
/// panics when a constructor fails.
pub(crate) fn can_create<A>(env: &Env, args: A) -> bool
where
    A: soroban_sdk::ConstructorArgs,
{
    let env = env.clone();
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        env.register(FamilyAccount, args);
    }))
    .is_ok()
}
