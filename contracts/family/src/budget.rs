//! The solo budget: what fewer than `threshold` members may move per window.

use crate::{storage::Spent, Error};

/// Charges a solo spend of `amount` against `prev` at time `now`.
///
/// Windows are fixed, not sliding: a window opens at the first solo spend
/// after the previous one closed, and lasts `window_secs`. Within one window
/// the total never exceeds `limit`. Returns the new state, or
/// [`Error::NeedsMoreApprovals`] if the spend doesn't fit, leaving the
/// caller's state untouched.
pub(crate) fn charge(
    prev: Option<Spent>,
    now: u64,
    window_secs: u64,
    limit: i128,
    amount: i128,
) -> Result<Spent, Error> {
    if amount < 0 {
        return Err(Error::NeedsMoreApprovals);
    }
    let current = open_window(prev, now, window_secs);
    let total = current
        .amount
        .checked_add(amount)
        .ok_or(Error::NeedsMoreApprovals)?;
    if total > limit {
        return Err(Error::NeedsMoreApprovals);
    }
    Ok(Spent {
        window_start: current.window_start,
        amount: total,
    })
}

/// The window in force at `now`: `prev` if it is still open, else a new,
/// empty one starting now.
pub(crate) fn open_window(prev: Option<Spent>, now: u64, window_secs: u64) -> Spent {
    match prev {
        Some(s) if now < s.window_start.saturating_add(window_secs) => s,
        _ => Spent {
            window_start: now,
            amount: 0,
        },
    }
}
