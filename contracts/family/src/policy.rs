//! What fewer than `threshold` members may approve.

use soroban_sdk::{auth::Context, symbol_short, Address, Env, Map, TryFromVal, Vec};

use crate::{storage::Config, Error};

/// Totals, per token, of a below-threshold authorization.
///
/// Only one kind of call qualifies: `transfer(from, to, amount)` on a token
/// that has a solo budget, with `from` being this account. Any other context
/// in the authorization (another function, another contract, a contract
/// deployment, or a call made deeper in the tree) needs `threshold` members.
pub(crate) fn solo_spends(
    env: &Env,
    cfg: &Config,
    contexts: &Vec<Context>,
) -> Result<Map<Address, i128>, Error> {
    let me = env.current_contract_address();
    let transfer = symbol_short!("transfer");
    let mut totals: Map<Address, i128> = Map::new(env);
    for context in contexts.iter() {
        let Context::Contract(call) = context else {
            return Err(Error::NeedsMoreApprovals);
        };
        if call.fn_name != transfer
            || call.args.len() != 3
            || !cfg.solo_limits.contains_key(call.contract.clone())
        {
            return Err(Error::NeedsMoreApprovals);
        }
        let from = Address::try_from_val(env, &call.args.get_unchecked(0))
            .map_err(|_| Error::NeedsMoreApprovals)?;
        let amount = i128::try_from_val(env, &call.args.get_unchecked(2))
            .map_err(|_| Error::NeedsMoreApprovals)?;
        if from != me || amount < 0 {
            return Err(Error::NeedsMoreApprovals);
        }
        let total = totals
            .get(call.contract.clone())
            .unwrap_or(0)
            .checked_add(amount)
            .ok_or(Error::NeedsMoreApprovals)?;
        totals.set(call.contract, total);
    }
    Ok(totals)
}
