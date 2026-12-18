//! Model-based property test: random families, random approver sets
//! (strangers included), random amounts and clock jumps, checked against a
//! plain reference model of the rules, per-payment cap included.

use proptest::prelude::*;
use std::vec::Vec as StdVec;

use super::{Fam, DAY};

#[derive(Default)]
struct Model {
    window: Option<(u64, i128)>,
    paid: i128,
}

impl Model {
    #[allow(clippy::too_many_arguments)]
    fn pay(
        &mut self,
        now: u64,
        members: usize,
        threshold: u32,
        limit: i128,
        cap: Option<i128>,
        approvers: &[usize],
        amount: i128,
    ) -> bool {
        if approvers.is_empty() || approvers.iter().any(|&i| i >= members) {
            return false;
        }
        if approvers.len() as u32 >= threshold {
            self.paid += amount;
            return true;
        }
        if cap.is_some_and(|c| amount > c) {
            return false;
        }
        let (start, spent) = match self.window {
            Some((start, spent)) if now < start + DAY => (start, spent),
            _ => (now, 0),
        };
        if spent + amount > limit {
            return false;
        }
        self.window = Some((start, spent + amount));
        self.paid += amount;
        true
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn the_contract_matches_the_model(
        members in 1usize..=4,
        threshold_seed in 0u32..4,
        limit in 0i128..=200,
        cap in prop::option::of(0i128..=200),
        ops in prop::collection::vec((0u8..32, 0i128..=300, 0u64..=2 * DAY), 1..=6),
    ) {
        let threshold = 1 + threshold_seed % members as u32;
        let f = Fam::with_cap(members, threshold, limit, cap);
        let mut model = Model::default();
        for (mask, amount, dt) in ops {
            f.advance(dt);
            // Bit `members` is the stranger.
            let approvers: StdVec<usize> = (0..=members).filter(|i| mask & (1 << i) != 0).collect();
            let now = f.env.ledger().timestamp();
            let expected = model.pay(now, members, threshold, limit, cap, &approvers, amount);
            prop_assert_eq!(f.pay(&approvers, amount), expected, "approvers {:?}, amount {}", approvers, amount);
        }
        prop_assert_eq!(f.balance(&f.shop), model.paid);
    }
}
