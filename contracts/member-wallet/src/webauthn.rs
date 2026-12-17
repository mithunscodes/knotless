//! WebAuthn (passkey) assertion checks.
//!
//! The authenticator signs `authenticator_data || sha256(client_data_json)`
//! with the passkey's P-256 key. We check that the signed client data is a
//! `webauthn.get` assertion whose challenge is the Soroban signature payload,
//! that the user was present and verified, and the signature itself.

use soroban_sdk::{crypto::Hash, Bytes, BytesN, Env};

use crate::{Error, WebAuthnSignature};

/// Longest client data we accept. Browsers send about 150 to 250 bytes.
pub(crate) const MAX_CLIENT_DATA: usize = 1024;
/// rpIdHash (32 bytes), flags (1), signCount (4).
const MIN_AUTHENTICATOR_DATA: u32 = 37;
const FLAG_USER_PRESENT: u8 = 0x01;
const FLAG_USER_VERIFIED: u8 = 0x04;

const TYPE_GET: &[u8] = br#""type":"webauthn.get""#;
const CHALLENGE_KEY: &[u8] = br#""challenge":""#;
/// Base64url, no padding, of a 32-byte payload.
const CHALLENGE_LEN: usize = 43;

pub(crate) fn verify(
    env: &Env,
    payload: &Hash<32>,
    public_key: &BytesN<65>,
    sig: &WebAuthnSignature,
) -> Result<(), Error> {
    let len = sig.client_data_json.len() as usize;
    if len > MAX_CLIENT_DATA {
        return Err(Error::ClientDataTooLong);
    }
    let mut buf = [0u8; MAX_CLIENT_DATA];
    let client_data = &mut buf[..len];
    sig.client_data_json.copy_into_slice(client_data);

    if !contains(client_data, TYPE_GET) {
        return Err(Error::WrongType);
    }
    let mut expected = [0u8; CHALLENGE_KEY.len() + CHALLENGE_LEN + 1];
    expected[..CHALLENGE_KEY.len()].copy_from_slice(CHALLENGE_KEY);
    base64url_32(
        &payload.to_bytes().to_array(),
        &mut expected[CHALLENGE_KEY.len()..CHALLENGE_KEY.len() + CHALLENGE_LEN],
    );
    expected[CHALLENGE_KEY.len() + CHALLENGE_LEN] = b'"';
    if !contains(client_data, &expected) {
        return Err(Error::WrongChallenge);
    }

    if sig.authenticator_data.len() < MIN_AUTHENTICATOR_DATA {
        return Err(Error::AuthenticatorDataTooShort);
    }
    let flags = sig.authenticator_data.get_unchecked(32);
    if flags & FLAG_USER_PRESENT == 0 {
        return Err(Error::UserNotPresent);
    }
    if flags & FLAG_USER_VERIFIED == 0 {
        return Err(Error::UserNotVerified);
    }

    let mut message = sig.authenticator_data.clone();
    message.append(&Bytes::from(
        env.crypto().sha256(&sig.client_data_json).to_bytes(),
    ));
    let digest = env.crypto().sha256(&message);
    // Panics, failing the authorization, unless the signature is valid and
    // its `s` is in low form.
    env.crypto()
        .secp256r1_verify(public_key, &digest, &sig.signature);
    Ok(())
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    needle.len() <= haystack.len() && haystack.windows(needle.len()).any(|w| w == needle)
}

/// Base64url without padding, for exactly 32 bytes (43 characters).
pub(crate) fn base64url_32(input: &[u8; 32], out: &mut [u8]) {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut o = 0;
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        let chars = chunk.len() + 1;
        for k in 0..chars {
            out[o] = ALPHABET[((n >> (18 - 6 * k)) & 63) as usize];
            o += 1;
        }
    }
}
