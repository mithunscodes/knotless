use soroban_sdk::{contractevent, Address, BytesN, Vec};

/// Members approved an authorization of the family account.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Approved {
    pub approvers: Vec<Address>,
    /// True when it was approved within the solo budget, false when
    /// `threshold` members approved it.
    pub solo: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemberAdded {
    #[topic]
    pub member: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemberRemoved {
    #[topic]
    pub member: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThresholdChanged {
    pub threshold: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SoloLimitChanged {
    #[topic]
    pub token: Address,
    pub limit: Option<i128>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentCapChanged {
    #[topic]
    pub token: Address,
    pub cap: Option<i128>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WindowChanged {
    pub window_secs: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeafCodeChanged {
    #[topic]
    pub wasm_hash: BytesN<32>,
    pub vetted: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Upgraded {
    pub wasm_hash: BytesN<32>,
}
