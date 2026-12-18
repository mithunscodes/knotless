use soroban_sdk::contracterror;

/// Why the family account refused.
///
/// When an authorization is refused, the transaction itself only reports the
/// host's `Error(Auth, InvalidAction)`. These codes show up in simulation
/// diagnostics, and as typed results from the admin functions.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The authorization carried no member approvals.
    NoApprovals = 1,
    /// An approval came from an address that is not a member.
    NotAMember = 2,
    /// A member wallet's current code is not a vetted leaf wallet, so it could
    /// authenticate back through this account: the zero-signature loop.
    LoopRisk = 3,
    /// Fewer than `threshold` members can't approve this: it is over the solo
    /// budget, or it isn't a transfer of a budgeted token.
    NeedsMoreApprovals = 4,
    /// The threshold must be at least 1, and no more than the members whose
    /// wallets can approve right now.
    InvalidThreshold = 5,
    /// The address is already a member.
    AlreadyMember = 6,
    /// The address is not a member.
    UnknownMember = 7,
    /// Too many members, budgeted tokens or vetted wallet codes.
    LimitReached = 8,
    /// Budgets can't be negative and the window can't be zero.
    InvalidAmount = 9,
    /// Fewer than `threshold` members can't approve this: one payment is over
    /// the per-payment cap, even if the solo budget could cover it.
    OverPaymentCap = 10,
}
