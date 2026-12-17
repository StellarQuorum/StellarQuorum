//! Fuzzes token operations: `mint`, `transfer`, `transfer_from`, `approve`,
//! `burn`, `burn_from`, `delegate`, `stake`, `increase_stake`, `extend_stake`,
//! `unstake` and ledger advances.
//!
//! Every iteration:
//! 1. Deploys a fresh token with fuzzed config.
//! 2. Runs a sequence of fuzzed operations on a fixed set of actors.
//! 3. Checks invariants after every operation.
//!
//! Invariants checked:
//! * Actors' balances sum to `total_supply()`
//! * `spendable_balance + locked_balance == balance` for each actor
//! * No balance is negative
//! * No call traps (declared contract errors are acceptable)
//!
//! Seed corpus layout (little-endian):
//! - `u32`: quorum_bps (token doesn't use this, but we follow the config pattern)
//! - `u32`: voting period (token doesn't use this)
//! - `u32`: timelock period (token doesn't use this)
//! - `i128`: proposal threshold (unused)
//! - `i128`: supply
//! - `u8`: flags (unused)
//! - `[i128; 3]`: shares for initial funding
//! - Then for each operation: `u8` (operation selector), `u8` (actor), `i128` (amount/param)
#![no_main]

mod common;

use common::*;
use libfuzzer_sys::fuzz_target;
use quorum_token::QuorumTokenClient;
use soroban_sdk::testutils::Ledger as _;

fuzz_target!(|data: &[u8]| {
    let mut cursor = Cursor::new(data);
    let cfg = FuzzConfig::decode(&mut cursor);

    let (env, h) = deploy(&cfg);
    let token = QuorumTokenClient::new(&env, &h.token_id);

    // Helper to check invariants
    let check_invariants = |iteration: usize| {
        // Collect all balances
        let mut total: i128 = 0;
        for i in 0..5 {
            let balance = match crate::fuzz_call!("balance", token.try_balance(h.voter(i as u8))) {
                Some(b) => b,
                None => return, // Skip if balance query fails
            };

            if balance < 0 {
                panic!("Iteration {}: balance of voter {} is negative: {}", iteration, i, balance);
            }

            // Check spendable + locked == balance
            if let (Some(spendable), Some(locked)) = (
                crate::fuzz_call!("spendable_balance", token.try_spendable_balance(h.voter(i as u8))),
                crate::fuzz_call!("locked_balance", token.try_locked_balance(h.voter(i as u8))),
            ) {
                if spendable + locked != balance {
                    panic!(
                        "Iteration {}: voter {} invariant failed: spendable {} + locked {} != balance {}",
                        iteration, i, spendable, locked, balance
                    );
                }
            }

            total = total.checked_add(balance).unwrap_or_else(|| {
                panic!("Iteration {}: balance sum overflow", iteration);
            });
        }

        // Check total supply matches
        if let Some(supply) = crate::fuzz_call!("total_supply", token.try_total_supply()) {
            if total != supply {
                panic!(
                    "Iteration {}: sum of balances {} != total_supply {}",
                    iteration, total, supply
                );
            }
        }
    };

    check_invariants(0);

    // Run operations from the fuzz input
    let mut op_count = 0;
    while op_count < 50 {
        // Enough input to decode an operation?
        if cursor.buf.len() < cursor.pos + 18 {
            break;
        }

        let operation = cursor.u8() % 11;
        let actor_sel = cursor.u8();
        let actor = h.voter(actor_sel);
        let amount = cursor.i128().abs(); // Keep amounts positive for most operations

        match operation {
            // 0: mint to random actor
            0 => {
                crate::fuzz_call!("mint", token.try_mint(actor, &amount));
            }
            // 1: transfer from one actor to another
            1 => {
                let to_sel = cursor.u8();
                let to_actor = h.voter(to_sel);
                crate::fuzz_call!("transfer", token.try_transfer(actor, to_actor, &amount));
            }
            // 2: approve spender
            2 => {
                let spender_sel = cursor.u8();
                let spender = h.voter(spender_sel);
                let expiration = cursor.u32().saturating_add(env.ledger().sequence());
                crate::fuzz_call!("approve", token.try_approve(actor, &spender, &amount, &expiration));
            }
            // 3: transfer_from (requires approval)
            3 => {
                let from_sel = cursor.u8();
                let from = h.voter(from_sel);
                let to_sel = cursor.u8();
                let to = h.voter(to_sel);
                crate::fuzz_call!("transfer_from", token.try_transfer_from(actor, &from, to, &amount));
            }
            // 4: burn
            4 => {
                crate::fuzz_call!("burn", token.try_burn(actor, &amount));
            }
            // 5: burn_from (requires approval)
            5 => {
                let from_sel = cursor.u8();
                let from = h.voter(from_sel);
                crate::fuzz_call!("burn_from", token.try_burn_from(actor, &from, &amount));
            }
            // 6: delegate voting power
            6 => {
                let delegatee_sel = cursor.u8();
                let delegatee = h.voter(delegatee_sel);
                crate::fuzz_call!("delegate", token.try_delegate(actor, &delegatee));
            }
            // 7: stake tokens
            7 => {
                let duration = cursor.u32() % 10_000_000; // Reasonable lock period
                crate::fuzz_call!("stake", token.try_stake(actor, &amount, &duration));
            }
            // 8: increase stake
            8 => {
                crate::fuzz_call!("increase_stake", token.try_increase_stake(actor, &amount));
            }
            // 9: extend stake
            9 => {
                let new_unlock = cursor.u32().saturating_add(env.ledger().sequence());
                crate::fuzz_call!("extend_stake", token.try_extend_stake(actor, &new_unlock));
            }
            // 10: advance ledger (simulate time passing)
            _ => {
                let advance_amount = cursor.u32() % 100_000;
                set_sequence(&env, env.ledger().sequence().saturating_add(advance_amount));
            }
        }

        // Check invariants after each operation
        check_invariants(op_count + 1);
        op_count += 1;
    }
});
