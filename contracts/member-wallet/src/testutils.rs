//! Test helpers: ed25519 and passkey keys that produce this wallet's proofs,
//! and builders for CAP-71 authorization entries. Not part of the contract.
extern crate std;

use std::{format, string::String, vec::Vec as StdVec};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::Signer as _;
use p256::ecdsa::signature::hazmat::PrehashSigner;
use sha2::{Digest, Sha256};
use soroban_sdk::{
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorizationWithAddress,
        InvokeContractArgs, Limits, ScAddress, ScSymbol, ScVal, SorobanAddressCredentials,
        SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
        SorobanDelegateSignature, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, TryFromVal, Val,
};

use crate::{Proof, Signer, WebAuthnSignature};

/// The relying party the test passkeys belong to.
pub const RP_ID: &str = "knotless.test";

fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

fn seed_bytes(seed: u64, domain: &str) -> [u8; 32] {
    sha256(format!("{domain}:{seed}").as_bytes())
}

/// Converts a contract value into XDR.
pub fn to_scval<T: IntoVal<Env, Val>>(env: &Env, value: T) -> ScVal {
    let val: Val = value.into_val(env);
    ScVal::try_from_val(env, &val).unwrap()
}

/// An ed25519 key that signs for a member wallet.
pub struct Ed25519Key(ed25519_dalek::SigningKey);

impl Ed25519Key {
    pub fn from_seed(seed: u64) -> Self {
        Self(ed25519_dalek::SigningKey::from_bytes(&seed_bytes(
            seed, "ed25519",
        )))
    }

    pub fn public_key(&self, env: &Env) -> BytesN<32> {
        BytesN::from_array(env, &self.0.verifying_key().to_bytes())
    }

    pub fn signer(&self, env: &Env) -> Signer {
        Signer::Ed25519(self.public_key(env))
    }

    pub fn sign(&self, env: &Env, payload: &[u8; 32]) -> Proof {
        let signature = self.0.sign(payload).to_bytes();
        Proof::Ed25519(self.public_key(env), BytesN::from_array(env, &signature))
    }
}

/// What a test assertion should look like. The default is a valid assertion.
#[derive(Clone, Debug)]
pub struct Assertion {
    pub client_data_type: &'static str,
    pub flags: u8,
    /// Sign a different challenge than the payload.
    pub challenge: Option<[u8; 32]>,
    /// Leave `s` in high form when it is high.
    pub keep_high_s: bool,
}

impl Default for Assertion {
    fn default() -> Self {
        Self {
            client_data_type: "webauthn.get",
            flags: 0x05, // user present, user verified
            challenge: None,
            keep_high_s: false,
        }
    }
}

/// A passkey (P-256) that signs WebAuthn assertions the way a browser does.
pub struct PasskeyKey(p256::ecdsa::SigningKey);

impl PasskeyKey {
    pub fn from_seed(seed: u64) -> Self {
        Self(p256::ecdsa::SigningKey::from_slice(&seed_bytes(seed, "p256")).unwrap())
    }

    pub fn public_key(&self, env: &Env) -> BytesN<65> {
        let point = self.0.verifying_key().to_encoded_point(false);
        BytesN::from_array(env, point.as_bytes().try_into().unwrap())
    }

    pub fn signer(&self, env: &Env) -> Signer {
        Signer::Passkey(self.public_key(env))
    }

    pub fn sign(&self, env: &Env, payload: &[u8; 32]) -> Proof {
        self.sign_with(env, payload, &Assertion::default())
    }

    /// Signs an assertion, returning the proof and whether `s` came out high
    /// before any normalization.
    pub fn sign_with(&self, env: &Env, payload: &[u8; 32], a: &Assertion) -> Proof {
        self.sign_detailed(env, payload, a).0
    }

    pub fn sign_detailed(&self, env: &Env, payload: &[u8; 32], a: &Assertion) -> (Proof, bool) {
        let challenge = URL_SAFE_NO_PAD.encode(a.challenge.unwrap_or(*payload));
        let client_data: String = format!(
            r#"{{"type":"{}","challenge":"{}","origin":"https://{}","crossOrigin":false}}"#,
            a.client_data_type, challenge, RP_ID
        );
        let mut auth_data = StdVec::from(sha256(RP_ID.as_bytes()));
        auth_data.push(a.flags);
        auth_data.extend_from_slice(&[0, 0, 0, 0]);

        let mut message = auth_data.clone();
        message.extend_from_slice(&sha256(client_data.as_bytes()));
        let digest = sha256(&message);
        let sig: p256::ecdsa::Signature = self.0.sign_prehash(&digest).unwrap();
        let normalized = sig.normalize_s();
        let was_high = normalized.is_some();
        let sig = match (normalized, a.keep_high_s) {
            (Some(low), false) => low,
            _ => sig,
        };
        let proof = Proof::Passkey(
            self.public_key(env),
            WebAuthnSignature {
                authenticator_data: Bytes::from_slice(env, &auth_data),
                client_data_json: Bytes::from_slice(env, client_data.as_bytes()),
                signature: BytesN::from_array(env, &sig.to_bytes().into()),
            },
        );
        (proof, was_high)
    }
}

/// `contract.fn_name(args)` as an authorized invocation with no
/// sub-invocations.
pub fn invocation(
    contract: &Address,
    fn_name: &str,
    args: StdVec<ScVal>,
) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: contract.into(),
            function_name: ScSymbol(fn_name.try_into().unwrap()),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: VecM::default(),
    }
}

/// The 32 bytes that address-bound credentials (CAP-71) sign: the account
/// and every delegate sign this same payload.
pub fn address_payload(
    env: &Env,
    address: &Address,
    nonce: i64,
    expiration_ledger: u32,
    invocation: &SorobanAuthorizedInvocation,
) -> [u8; 32] {
    let preimage = HashIdPreimage::SorobanAuthorizationWithAddress(
        HashIdPreimageSorobanAuthorizationWithAddress {
            network_id: XdrHash(env.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expiration_ledger,
            address: address.into(),
            invocation: invocation.clone(),
        },
    );
    sha256(&preimage.to_xdr(Limits::none()).unwrap())
}

/// An `ADDRESS_V2` entry: a wallet signing for itself.
pub fn self_entry(
    env: &Env,
    wallet: &Address,
    nonce: i64,
    expiration_ledger: u32,
    invocation: SorobanAuthorizedInvocation,
    sign: impl Fn(&[u8; 32]) -> Proof,
) -> SorobanAuthorizationEntry {
    let payload = address_payload(env, wallet, nonce, expiration_ledger, &invocation);
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
            address: wallet.into(),
            nonce,
            signature_expiration_ledger: expiration_ledger,
            signature: to_scval(env, sign(&payload)),
        }),
        root_invocation: invocation,
    }
}

/// Signs a delegate's node of a delegated entry.
pub type DelegateSigner<'a> = &'a dyn Fn(&[u8; 32]) -> ScVal;

/// An `ADDRESS_WITH_DELEGATES` entry: `account` holds no signature of its
/// own and is approved by `delegates`, each signing the shared payload.
/// Delegates are sorted by address, as the protocol requires.
pub fn delegated_entry(
    env: &Env,
    account: &Address,
    nonce: i64,
    expiration_ledger: u32,
    invocation: SorobanAuthorizedInvocation,
    delegates: &[(Address, DelegateSigner)],
) -> SorobanAuthorizationEntry {
    let payload = address_payload(env, account, nonce, expiration_ledger, &invocation);
    let mut nodes: StdVec<SorobanDelegateSignature> = delegates
        .iter()
        .map(|(address, sign)| SorobanDelegateSignature {
            address: address.into(),
            signature: sign(&payload),
            nested_delegates: VecM::default(),
        })
        .collect();
    nodes.sort_by(|a, b| a.address.cmp(&b.address));
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: account.into(),
                    nonce,
                    signature_expiration_ledger: expiration_ledger,
                    signature: ScVal::Void,
                },
                delegates: nodes.try_into().unwrap(),
            },
        ),
        root_invocation: invocation,
    }
}

/// Converts an address to XDR, for building invocation arguments.
pub fn sc_address(address: &Address) -> ScVal {
    let a: ScAddress = address.into();
    ScVal::Address(a)
}
