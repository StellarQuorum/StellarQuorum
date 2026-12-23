// The crate is `#![no_std]`, so `std` is not in the extern prelude. The
// property tests below reach for `std::vec::Vec` on purpose: they run only on
// the host under `#[cfg(test)]`, where std is linked by the test harness.
extern crate std;

use super::*;
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::testutils::storage::Persistent as _;
use soroban_sdk::{IntoVal, TryFromVal, Val};

#[path = "test_delegation.rs"]
mod delegation;

const INITIAL_SUPPLY: i128 = 1_000_000;
/// Expiry far enough out that approvals stay live for tests that are not about
/// expiry.
const FAR_FUTURE: u32 = 1_000_000;

fn deploy(env: &Env) -> (Address, QuorumTokenClient<'_>) {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let token_id = env.register(QuorumToken, ());
    let token = QuorumTokenClient::new(env, &token_id);
    token.initialize(
        &admin,
        &String::from_str(env, "Quorum"),
        &String::from_str(env, "QUORUM"),
        &7,
        &INITIAL_SUPPLY,
    );
    (admin, token)
}

// ─── Initialization & metadata ───────────────────────────────────────────────

#[test]
fn token_error_overflow_code_is_stable() {
    assert_eq!(TokenError::Overflow as u32, 6);
}

#[test]
fn initialize_sets_metadata_supply_and_admin_balance() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    assert_eq!(token.name(), String::from_str(&env, "Quorum"));
    assert_eq!(token.symbol(), String::from_str(&env, "QUORUM"));
    assert_eq!(token.decimals(), 7);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
}

#[test]
fn initialize_accepts_zero_supply_for_later_minting() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token_id = env.register(QuorumToken, ());
    let token = QuorumTokenClient::new(&env, &token_id);

    token.initialize(
        &admin,
        &String::from_str(&env, "Quorum"),
        &String::from_str(&env, "QUORUM"),
        &18,
        &0,
    );

    assert_eq!(token.total_supply(), 0);
    assert_eq!(token.balance(&admin), 0);
}

#[test]
fn initialize_rejects_empty_and_oversized_metadata() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let make = |name: String, symbol: String| {
        let id = env.register(QuorumToken, ());
        QuorumTokenClient::new(&env, &id).try_initialize(&admin, &name, &symbol, &7, &0)
    };
    assert_eq!(make(String::from_str(&env, ""), String::from_str(&env, "Q")), Err(Ok(TokenError::EmptyName)));
    assert_eq!(make(String::from_str(&env, "Q"), String::from_str(&env, "")), Err(Ok(TokenError::EmptySymbol)));
    let long_name = String::from_bytes(&env, &[b'n'; 65]);
    let long_symbol = String::from_bytes(&env, &[b'S'; 13]);
    assert_eq!(make(long_name, String::from_str(&env, "Q")), Err(Ok(TokenError::NameTooLong)));
    assert_eq!(make(String::from_str(&env, "Q"), long_symbol), Err(Ok(TokenError::SymbolTooLong)));
}

#[test]
fn initialize_accepts_metadata_boundaries() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let id = env.register(QuorumToken, ());
    let token = QuorumTokenClient::new(&env, &id);
    token.initialize(&admin, &String::from_bytes(&env, &[b'n'; 64]), &String::from_bytes(&env, &[b'S'; 12]), &7, &0);
}

#[test]
fn initialize_rejects_negative_supply_and_decimals_above_eighteen() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let negative_id = env.register(QuorumToken, ());
    let negative = QuorumTokenClient::new(&env, &negative_id);

    assert_eq!(
        negative.try_initialize(
            &admin,
            &String::from_str(&env, "Quorum"),
            &String::from_str(&env, "QUORUM"),
            &7,
            &-1,
        ),
        Err(Ok(TokenError::InvalidSupply))
    );

    let decimals_id = env.register(QuorumToken, ());
    let decimals = QuorumTokenClient::new(&env, &decimals_id);
    assert_eq!(
        decimals.try_initialize(
            &admin,
            &String::from_str(&env, "Quorum"),
            &String::from_str(&env, "QUORUM"),
            &19,
            &0,
        ),
        Err(Ok(TokenError::InvalidDecimals))
    );
}

#[test]
fn initialize_cannot_run_twice() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    assert_eq!(
        token.try_initialize(
            &admin,
            &String::from_str(&env, "Impostor"),
            &String::from_str(&env, "FAKE"),
            &2,
            &999,
        ),
        Err(Ok(TokenError::AlreadyInitialized))
    );
    // Original metadata survives the rejected call.
    assert_eq!(token.symbol(), String::from_str(&env, "QUORUM"));
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
}

#[test]
fn balance_of_an_unknown_address_is_zero() {
    let env = Env::default();
    let (_, token) = deploy(&env);

    assert_eq!(token.balance(&Address::generate(&env)), 0);
}

#[test]
fn spendable_balance_matches_balance() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);
    token.transfer(&admin, &holder, &12_345);

    assert_eq!(token.spendable_balance(&holder), token.balance(&holder));
}

// ─── Transfer ────────────────────────────────────────────────────────────────

#[test]
fn transfer_moves_balance_between_accounts() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    token.transfer(&admin, &recipient, &250_000);

    assert_eq!(token.balance(&admin), INITIAL_SUPPLY - 250_000);
    assert_eq!(token.balance(&recipient), 250_000);
    // Moving tokens must not change how many exist.
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
}

#[test]
fn transfer_of_the_entire_balance_is_allowed() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    token.transfer(&admin, &recipient, &INITIAL_SUPPLY);

    assert_eq!(token.balance(&admin), 0);
    assert_eq!(token.balance(&recipient), INITIAL_SUPPLY);
}

#[test]
fn transfer_beyond_balance_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    assert_eq!(
        token.try_transfer(&admin, &recipient, &(INITIAL_SUPPLY + 1)),
        Err(Ok(TokenError::InsufficientBalance))
    );
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
    assert_eq!(token.balance(&recipient), 0);
}

#[test]
fn transfer_of_a_non_positive_amount_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    assert_eq!(
        token.try_transfer(&admin, &recipient, &0),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(
        token.try_transfer(&admin, &recipient, &-100),
        Err(Ok(TokenError::InvalidAmount))
    );
}

// ─── transfer_from ───────────────────────────────────────────────────────────

#[test]
fn transfer_from_spends_an_approved_allowance() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);
    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    token.transfer_from(&spender, &admin, &recipient, &20_000);

    assert_eq!(token.balance(&admin), INITIAL_SUPPLY - 20_000);
    assert_eq!(token.balance(&recipient), 20_000);
    // Allowance is reduced by exactly the amount spent.
    assert_eq!(token.allowance(&admin, &spender), 30_000);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
}

#[test]
fn transfer_from_can_spend_the_allowance_exactly() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);
    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    token.transfer_from(&spender, &admin, &recipient, &50_000);

    assert_eq!(token.allowance(&admin, &spender), 0);
    assert_eq!(token.balance(&recipient), 50_000);

    // Drained, so a further spend of even 1 is refused.
    assert_eq!(
        token.try_transfer_from(&spender, &admin, &recipient, &1),
        Err(Ok(TokenError::InsufficientAllowance))
    );
}

#[test]
fn transfer_from_beyond_the_allowance_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);
    token.approve(&admin, &spender, &10_000, &FAR_FUTURE);

    assert_eq!(
        token.try_transfer_from(&spender, &admin, &recipient, &10_001),
        Err(Ok(TokenError::InsufficientAllowance))
    );
    assert_eq!(token.allowance(&admin, &spender), 10_000);
    assert_eq!(token.balance(&recipient), 0);
}

#[test]
fn transfer_from_without_any_allowance_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let stranger = Address::generate(&env);

    assert_eq!(
        token.try_transfer_from(&stranger, &admin, &stranger, &1),
        Err(Ok(TokenError::InsufficientAllowance))
    );
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
}

#[test]
fn transfer_from_beyond_the_owner_balance_leaves_the_allowance_intact() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    // Approved for more than the owner actually holds.
    token.transfer(&admin, &owner, &5_000);
    token.approve(&owner, &spender, &50_000, &FAR_FUTURE);

    assert_eq!(
        token.try_transfer_from(&spender, &owner, &recipient, &6_000),
        Err(Ok(TokenError::InsufficientBalance))
    );
    // A failed spend must not burn allowance.
    assert_eq!(token.allowance(&owner, &spender), 50_000);
    assert_eq!(token.balance(&owner), 5_000);
}

#[test]
fn transfer_from_of_a_non_positive_amount_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    token.approve(&admin, &spender, &10_000, &FAR_FUTURE);

    assert_eq!(
        token.try_transfer_from(&spender, &admin, &spender, &0),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(
        token.try_transfer_from(&spender, &admin, &spender, &-5),
        Err(Ok(TokenError::InvalidAmount))
    );
}

#[test]
fn transfer_from_emits_a_transfer_event_naming_the_owner_not_the_spender() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);
    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    token.transfer_from(&spender, &admin, &recipient, &20_000);

    let (topics, data) = last_event(&env);
    assert_eq!(
        topics,
        (Symbol::new(&env, "transfer"), admin.clone(), recipient.clone()).into_val(&env)
    );
    assert_eq!(
        Transfer::try_from_val(&env, &data).unwrap(),
        Transfer { from: admin, to: recipient, amount: 20_000 }
    );
}

#[test]
fn transfer_from_checkpoints_balances_for_snapshot_voting() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);
    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    env.ledger().set_sequence_number(20);
    token.transfer_from(&spender, &admin, &recipient, &20_000);

    // An allowance spend must move voting power like any other transfer.
    assert_eq!(token.get_past_balance(&recipient, &19), 0);
    assert_eq!(token.get_past_balance(&recipient, &20), 20_000);
}

#[test]
fn transfer_from_without_spender_authorization_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);
    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    env.set_auths(&[]);

    assert!(token
        .try_transfer_from(&spender, &admin, &recipient, &1_000)
        .is_err());
    assert_eq!(token.balance(&recipient), 0);
}

// ─── Mint & burn ─────────────────────────────────────────────────────────────

#[test]
fn mint_raises_the_recipient_balance_and_total_supply() {
    let env = Env::default();
    let (_, token) = deploy(&env);
    let recipient = Address::generate(&env);

    token.mint(&recipient, &300_000);

    assert_eq!(token.balance(&recipient), 300_000);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY + 300_000);
}

#[test]
fn mint_enforces_the_maximum_supply() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    assert_eq!(token.max_supply(), 1_000_000_000);
    token.mint(&recipient, &(1_000_000_000 - INITIAL_SUPPLY));
    assert_eq!(token.total_supply(), 1_000_000_000);
    assert_eq!(
        token.try_mint(&admin, &1),
        Err(Ok(TokenError::SupplyCapExceeded))
    );
}

#[test]
fn mint_of_a_non_positive_amount_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    assert_eq!(token.try_mint(&admin, &0), Err(Ok(TokenError::InvalidAmount)));
    assert_eq!(
        token.try_mint(&admin, &-1),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
}

#[test]
fn burn_lowers_the_holder_balance_and_total_supply() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    token.burn(&admin, &400_000);

    assert_eq!(token.balance(&admin), INITIAL_SUPPLY - 400_000);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY - 400_000);
}

#[test]
fn burn_from_spends_allowance_and_emits_owner_burn_event() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    token.burn_from(&spender, &admin, &20_000);

    let (topics, data) = last_event(&env);

    assert_eq!(token.balance(&admin), INITIAL_SUPPLY - 20_000);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY - 20_000);
    assert_eq!(token.allowance(&admin, &spender), 30_000);

    assert_eq!(
        topics,
        (Symbol::new(&env, "burn"), admin.clone()).into_val(&env)
    );
    assert_eq!(
        Burn::try_from_val(&env, &data).unwrap(),
        Burn { from: admin, amount: 20_000, total_supply: INITIAL_SUPPLY - 20_000 }
    );
}

#[test]
fn burn_from_rejects_insufficient_allowance_without_changes() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    token.approve(&admin, &spender, &10_000, &FAR_FUTURE);

    assert_eq!(
        token.try_burn_from(&spender, &admin, &10_001),
        Err(Ok(TokenError::InsufficientAllowance))
    );
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
    assert_eq!(token.allowance(&admin, &spender), 10_000);
}

#[test]
fn burn_from_rejects_an_expired_allowance() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    token.approve(&admin, &spender, &50_000, &200);

    env.ledger().set_sequence_number(201);
    assert_eq!(
        token.try_burn_from(&spender, &admin, &1_000),
        Err(Ok(TokenError::InsufficientAllowance))
    );
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
}

#[test]
fn burn_beyond_balance_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);
    token.transfer(&admin, &holder, &1_000);

    assert_eq!(
        token.try_burn(&holder, &1_001),
        Err(Ok(TokenError::InsufficientBalance))
    );
    assert_eq!(token.balance(&holder), 1_000);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
}

#[test]
fn burn_of_the_entire_balance_is_allowed() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);
    token.transfer(&admin, &holder, &1_000);

    token.burn(&holder, &1_000);

    assert_eq!(token.balance(&holder), 0);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY - 1_000);
}

#[test]
fn mint_that_would_overflow_total_supply_returns_overflow() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    // One more than the headroom left above the current supply.
    assert_eq!(
        token.try_mint(&admin, &(i128::MAX - INITIAL_SUPPLY + 1)),
        Err(Ok(TokenError::Overflow))
    );
    // A rejected mint changes nothing.
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
}

#[test]
fn mint_up_to_the_exact_supply_ceiling_succeeds_and_the_next_unit_overflows() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    token.mint(&admin, &(i128::MAX - INITIAL_SUPPLY));
    assert_eq!(token.total_supply(), i128::MAX);

    assert_eq!(token.try_mint(&admin, &1), Err(Ok(TokenError::Overflow)));
    assert_eq!(token.total_supply(), i128::MAX);
}

#[test]
fn burning_the_entire_supply_leaves_zero() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    token.burn(&admin, &INITIAL_SUPPLY);

    assert_eq!(token.total_supply(), 0);
    assert_eq!(token.balance(&admin), 0);
}

#[test]
fn burn_cannot_take_total_supply_below_zero() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    // Normal operation keeps supply >= every balance, so corrupt the ledger
    // directly to prove the guard holds if that invariant is ever broken.
    env.as_contract(&token.address, || {
        env.storage()
            .instance()
            .set(&DataKey::TotalSupply, &(INITIAL_SUPPLY - 1));
    });

    assert_eq!(
        token.try_burn(&admin, &INITIAL_SUPPLY),
        Err(Ok(TokenError::Overflow))
    );
    // The refused burn did not touch the holder or the supply.
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY - 1);
}

// ─── Events ──────────────────────────────────────────────────────────────────
//
// The test env exposes only the most recent invocation's events, so each of
// these reads immediately after the emitting call.

fn last_event(env: &Env) -> (soroban_sdk::Vec<Val>, Val) {
    let (_, topics, data) = env
        .events()
        .all()
        .last()
        .expect("expected at least one event");
    (topics, data)
}

#[test]
fn initialize_emits_the_genesis_mint() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token_id = env.register(QuorumToken, ());
    QuorumTokenClient::new(&env, &token_id).initialize(
        &admin,
        &String::from_str(&env, "Quorum"),
        &String::from_str(&env, "QUORUM"),
        &7,
        &INITIAL_SUPPLY,
    );

    let (topics, data) = last_event(&env);
    assert_eq!(
        topics,
        (Symbol::new(&env, "mint"), admin.clone()).into_val(&env)
    );
    assert_eq!(
        Mint::try_from_val(&env, &data).unwrap(),
        Mint {
            to: admin,
            amount: INITIAL_SUPPLY,
            total_supply: INITIAL_SUPPLY,
        }
    );
}

#[test]
fn transfer_emits_a_transfer_event() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    token.transfer(&admin, &recipient, &250_000);

    let (topics, data) = last_event(&env);
    assert_eq!(
        topics,
        (Symbol::new(&env, "transfer"), admin.clone(), recipient.clone()).into_val(&env)
    );
    assert_eq!(
        Transfer::try_from_val(&env, &data).unwrap(),
        Transfer { from: admin, to: recipient, amount: 250_000 }
    );
}

#[test]
fn mint_emits_the_supply_after_the_mint() {
    let env = Env::default();
    let (_, token) = deploy(&env);
    let recipient = Address::generate(&env);

    token.mint(&recipient, &300_000);

    let (topics, data) = last_event(&env);
    assert_eq!(
        topics,
        (Symbol::new(&env, "mint"), recipient.clone()).into_val(&env)
    );
    assert_eq!(
        Mint::try_from_val(&env, &data).unwrap(),
        Mint {
            to: recipient,
            amount: 300_000,
            total_supply: INITIAL_SUPPLY + 300_000,
        }
    );
}

#[test]
fn burn_emits_the_supply_after_the_burn() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    token.burn(&admin, &400_000);

    let (topics, data) = last_event(&env);
    assert_eq!(
        topics,
        (Symbol::new(&env, "burn"), admin.clone()).into_val(&env)
    );
    assert_eq!(
        Burn::try_from_val(&env, &data).unwrap(),
        Burn {
            from: admin,
            amount: 400_000,
            total_supply: INITIAL_SUPPLY - 400_000,
        }
    );
}

#[test]
fn approve_emits_an_approve_event() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);

    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    let (topics, data) = last_event(&env);
    assert_eq!(
        topics,
        (Symbol::new(&env, "approve"), admin.clone(), spender.clone()).into_val(&env)
    );
    assert_eq!(
        Approve::try_from_val(&env, &data).unwrap(),
        Approve { owner: admin, spender, amount: 50_000, expiration_ledger: FAR_FUTURE }
    );
}

#[test]
fn transfer_admin_emits_both_sides_of_the_handover() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let new_admin = Address::generate(&env);

    token.transfer_admin(&new_admin);
    env.mock_all_auths();
    token.accept_admin();

    let (topics, data) = last_event(&env);
    assert_eq!(
        topics,
        (Symbol::new(&env, "admin_transferred"), admin.clone()).into_val(&env)
    );
    assert_eq!(
        AdminTransferred::try_from_val(&env, &data).unwrap(),
        AdminTransferred { previous_admin: admin, new_admin }
    );
}

#[test]
fn a_rejected_transfer_emits_nothing() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    // A successful transfer leaves exactly its own event behind...
    token.transfer(&admin, &recipient, &1_000);
    assert_eq!(env.events().all().len(), 1);

    // ...while a rejected one leaves the log empty, since a failed invocation
    // rolls back its events along with its state.
    assert!(token
        .try_transfer(&admin, &recipient, &(INITIAL_SUPPLY + 1))
        .is_err());
    assert!(env.events().all().is_empty());
}

// ─── Authorization ───────────────────────────────────────────────────────────
//
// `deploy` calls mock_all_auths(), which makes every require_auth() succeed.
// These tests clear the mock with set_auths(&[]) so the guards actually run.

#[test]
fn transfer_without_authorization_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    env.set_auths(&[]);

    assert!(token.try_transfer(&admin, &recipient, &1_000).is_err());
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
    assert_eq!(token.balance(&recipient), 0);
}

#[test]
fn mint_without_admin_authorization_is_rejected() {
    let env = Env::default();
    let (_, token) = deploy(&env);
    let attacker = Address::generate(&env);

    env.set_auths(&[]);

    // mint() takes no caller argument — it is gated purely by require_auth()
    // on the stored admin, so an unauthorized call cannot satisfy it.
    assert!(token.try_mint(&attacker, &1_000_000).is_err());
    assert_eq!(token.balance(&attacker), 0);
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
}

#[test]
fn burn_without_authorization_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);

    env.set_auths(&[]);

    assert!(token.try_burn(&admin, &1_000).is_err());
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
}

#[test]
fn transfer_admin_without_authorization_is_rejected() {
    let env = Env::default();
    let (_, token) = deploy(&env);
    let attacker = Address::generate(&env);

    env.set_auths(&[]);

    assert!(token.try_transfer_admin(&attacker).is_err());
}

// ─── Allowance ───────────────────────────────────────────────────────────────

#[test]
fn approve_records_an_allowance_per_owner_spender_pair() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let other_spender = Address::generate(&env);

    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    assert_eq!(token.allowance(&admin, &spender), 50_000);
    // Allowances are per pair, not per owner.
    assert_eq!(token.allowance(&admin, &other_spender), 0);
    assert_eq!(token.allowance(&spender, &admin), 0);
}

#[test]
fn approve_overwrites_a_previous_allowance() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);

    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);
    token.approve(&admin, &spender, &10_000, &FAR_FUTURE);

    assert_eq!(token.allowance(&admin, &spender), 10_000);
}

// ─── Allowance expiry ────────────────────────────────────────────────────────

#[test]
fn an_allowance_reads_as_zero_once_its_expiry_has_passed() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);

    token.approve(&admin, &spender, &50_000, &200);

    // Live right up to and including the expiry ledger.
    env.ledger().set_sequence_number(200);
    assert_eq!(token.allowance(&admin, &spender), 50_000);

    // Lapsed the ledger after.
    env.ledger().set_sequence_number(201);
    assert_eq!(token.allowance(&admin, &spender), 0);
}

#[test]
fn transfer_from_with_an_expired_allowance_is_rejected() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    token.approve(&admin, &spender, &50_000, &200);

    env.ledger().set_sequence_number(201);
    assert_eq!(
        token.try_transfer_from(&spender, &admin, &recipient, &1_000),
        Err(Ok(TokenError::InsufficientAllowance))
    );
    assert_eq!(token.balance(&recipient), 0);
    assert_eq!(token.balance(&admin), INITIAL_SUPPLY);
}

#[test]
fn an_allowance_is_spendable_right_up_to_its_expiry() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    token.approve(&admin, &spender, &50_000, &200);

    env.ledger().set_sequence_number(200);
    token.transfer_from(&spender, &admin, &recipient, &50_000);

    assert_eq!(token.balance(&recipient), 50_000);
}

#[test]
fn spending_part_of_an_allowance_does_not_extend_the_remainder() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    token.approve(&admin, &spender, &50_000, &200);

    env.ledger().set_sequence_number(150);
    token.transfer_from(&spender, &admin, &recipient, &20_000);
    assert_eq!(token.allowance(&admin, &spender), 30_000);

    // The remaining 30_000 still dies at the original expiry, not 50 ledgers
    // after the partial spend.
    env.ledger().set_sequence_number(201);
    assert_eq!(token.allowance(&admin, &spender), 0);
}

#[test]
fn an_approval_that_expires_in_the_past_is_rejected() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);

    assert_eq!(
        token.try_approve(&admin, &spender, &50_000, &99),
        Err(Ok(TokenError::InvalidExpiration))
    );
    // A zero expiry is in the past for any real ledger, so it is refused too.
    assert_eq!(
        token.try_approve(&admin, &spender, &50_000, &0),
        Err(Ok(TokenError::InvalidExpiration))
    );
    assert_eq!(token.allowance(&admin, &spender), 0);
}

#[test]
fn an_approval_expiring_on_the_current_ledger_is_accepted() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);

    // Valid for the remainder of this ledger only.
    token.approve(&admin, &spender, &50_000, &100);
    assert_eq!(token.allowance(&admin, &spender), 50_000);

    env.ledger().set_sequence_number(101);
    assert_eq!(token.allowance(&admin, &spender), 0);
}

#[test]
fn a_zero_amount_revokes_an_allowance_regardless_of_expiry() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    token.approve(&admin, &spender, &50_000, &FAR_FUTURE);

    // Revocation carries no live amount, so SEP-41's expiry rule does not
    // apply — an owner must always be able to cancel an approval.
    token.approve(&admin, &spender, &0, &0);

    assert_eq!(token.allowance(&admin, &spender), 0);
    assert_eq!(
        token.try_transfer_from(&spender, &admin, &spender, &1),
        Err(Ok(TokenError::InsufficientAllowance))
    );
}

#[test]
fn a_negative_approval_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);

    assert_eq!(
        token.try_approve(&admin, &spender, &-1, &FAR_FUTURE),
        Err(Ok(TokenError::InvalidAmount))
    );
}

// ─── Admin ───────────────────────────────────────────────────────────────────

#[test]
fn transfer_admin_hands_minting_rights_to_the_new_admin() {
    let env = Env::default();
    let (_admin, token) = deploy(&env);
    let new_admin = Address::generate(&env);

    token.transfer_admin(&new_admin);
    env.mock_all_auths();
    token.accept_admin();

    token.mint(&new_admin, &1_000);
    assert_eq!(token.balance(&new_admin), 1_000);
}

// ─── Checkpoints ─────────────────────────────────────────────────────────────

#[test]
fn initial_supply_is_checkpointed_to_the_admin() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);

    assert_eq!(token.get_past_balance(&admin, &10), INITIAL_SUPPLY);
}

#[test]
fn balance_before_first_checkpoint_reads_as_zero() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);

    // The admin held nothing before the token existed.
    assert_eq!(token.get_past_balance(&admin, &9), 0);

    // An address that never held tokens has no checkpoints at all.
    let stranger = Address::generate(&env);
    assert_eq!(token.get_past_balance(&stranger, &10), 0);
}

#[test]
fn transfers_checkpoint_both_sides_at_the_current_ledger() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    env.ledger().set_sequence_number(20);
    token.transfer(&admin, &recipient, &400_000);

    // Before the transfer
    assert_eq!(token.get_past_balance(&admin, &19), INITIAL_SUPPLY);
    assert_eq!(token.get_past_balance(&recipient, &19), 0);

    // After
    assert_eq!(token.get_past_balance(&admin, &20), 600_000);
    assert_eq!(token.get_past_balance(&recipient, &20), 400_000);
}

#[test]
fn past_balance_holds_steady_between_checkpoints() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    env.ledger().set_sequence_number(20);
    token.transfer(&admin, &recipient, &100_000);

    // No activity between 20 and 50, so the ledger-20 balance still stands.
    for ledger in [21u32, 35, 50] {
        assert_eq!(token.get_past_balance(&recipient, &ledger), 100_000);
    }
}

#[test]
fn multiple_transfers_in_one_ledger_collapse_to_closing_balance() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    env.ledger().set_sequence_number(20);
    token.transfer(&admin, &recipient, &100_000);
    token.transfer(&admin, &recipient, &50_000);
    token.transfer(&recipient, &admin, &25_000);

    assert_eq!(token.get_past_balance(&recipient, &20), 125_000);
    assert_eq!(token.balance(&recipient), 125_000);
}

/// The collapse in `set_balance` is only observable by looking at the stored
/// history: `get_past_balance` reads the last duplicate either way. Several
/// writes in one ledger must therefore leave exactly one entry, or the binary
/// search starts seeing ledger values that were never a closing balance.
#[test]
fn several_writes_in_one_ledger_store_a_single_checkpoint() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);

    env.ledger().set_sequence_number(20);
    token.transfer(&admin, &holder, &100_000);
    token.mint(&holder, &50_000);
    token.burn(&holder, &25_000);

    let checkpoints: Vec<Checkpoint> = env.as_contract(&token.address, || {
        env.storage()
            .persistent()
            .get(&DataKey::Checkpoints(holder.clone()))
            .unwrap()
    });
    assert_eq!(checkpoints.len(), 1);
    assert_eq!(checkpoints.get(0).unwrap().ledger, 20);
    assert_eq!(checkpoints.get(0).unwrap().balance, 125_000);

    // A write on the next ledger still appends a second entry.
    env.ledger().set_sequence_number(21);
    token.transfer(&admin, &holder, &1);

    let checkpoints: Vec<Checkpoint> = env.as_contract(&token.address, || {
        env.storage()
            .persistent()
            .get(&DataKey::Checkpoints(holder.clone()))
            .unwrap()
    });
    assert_eq!(checkpoints.len(), 2);
    assert_eq!(checkpoints.get(1).unwrap().ledger, 21);
    assert_eq!(checkpoints.get(1).unwrap().balance, 125_001);
}

#[test]
fn mint_and_burn_are_checkpointed() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);

    env.ledger().set_sequence_number(30);
    token.mint(&admin, &500_000);
    assert_eq!(token.get_past_balance(&admin, &30), 1_500_000);

    env.ledger().set_sequence_number(40);
    token.burn(&admin, &200_000);
    assert_eq!(token.get_past_balance(&admin, &40), 1_300_000);

    // History stays intact behind the latest entry.
    assert_eq!(token.get_past_balance(&admin, &30), 1_500_000);
    assert_eq!(token.get_past_balance(&admin, &10), INITIAL_SUPPLY);
}

#[test]
fn binary_search_resolves_the_correct_entry_across_many_checkpoints() {
    let env = Env::default();
    env.ledger().set_sequence_number(1);
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);

    // One transfer of 1_000 per ledger, at ledgers 10, 20 … 200.
    for step in 1..=20u32 {
        env.ledger().set_sequence_number(step * 10);
        token.transfer(&admin, &holder, &1_000);
    }

    // Each checkpoint, and each gap between them, resolves to the running total.
    for step in 1..=20u32 {
        let expected = i128::from(step) * 1_000;
        assert_eq!(token.get_past_balance(&holder, &(step * 10)), expected);
        assert_eq!(token.get_past_balance(&holder, &(step * 10 + 9)), expected);
    }

    assert_eq!(token.get_past_balance(&holder, &9), 0);
    assert_eq!(token.get_past_balance(&holder, &10_000), 20_000);
}

// ─── Supply checkpoints ──────────────────────────────────────────────────────

#[test]
fn initial_supply_is_checkpointed() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (_admin, token) = deploy(&env);

    assert_eq!(token.get_past_total_supply(&9), 0);
    assert_eq!(token.get_past_total_supply(&10), INITIAL_SUPPLY);
    assert_eq!(token.get_past_total_supply(&1_000), INITIAL_SUPPLY);
}

#[test]
fn mint_and_burn_checkpoint_total_supply() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);

    env.ledger().set_sequence_number(30);
    token.mint(&admin, &500_000);
    env.ledger().set_sequence_number(40);
    token.burn(&admin, &200_000);

    assert_eq!(token.get_past_total_supply(&29), INITIAL_SUPPLY);
    assert_eq!(token.get_past_total_supply(&30), 1_500_000);
    assert_eq!(token.get_past_total_supply(&39), 1_500_000);
    assert_eq!(token.get_past_total_supply(&40), 1_300_000);
    assert_eq!(token.get_past_total_supply(&40), token.total_supply());
}

#[test]
fn transfers_do_not_move_past_total_supply() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let recipient = Address::generate(&env);

    env.ledger().set_sequence_number(20);
    token.transfer(&admin, &recipient, &400_000);

    assert_eq!(token.get_past_total_supply(&20), INITIAL_SUPPLY);
}

#[test]
fn supply_changes_in_one_ledger_collapse_to_the_closing_supply() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);

    env.ledger().set_sequence_number(20);
    token.mint(&admin, &100_000);
    token.burn(&admin, &30_000);
    token.mint(&admin, &5_000);

    assert_eq!(token.get_past_total_supply(&20), 1_075_000);
    assert_eq!(token.get_past_total_supply(&19), INITIAL_SUPPLY);
}

#[test]
fn checkpoint_retention_reports_the_contract_window() {
    let env = Env::default();
    let (_admin, token) = deploy(&env);

    assert_eq!(token.checkpoint_retention(), 17_280 * 60);
}


#[test]
fn a_refused_mint_writes_no_supply_checkpoint() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);

    env.ledger().set_sequence_number(20);
    assert_eq!(
        token.try_mint(&admin, &i128::MAX),
        Err(Ok(TokenError::Overflow))
    );
    assert_eq!(token.get_past_total_supply(&20), INITIAL_SUPPLY);
}

#[test]
fn supply_history_is_kept_past_the_balance_retention_window() {
    let env = Env::default();
    env.ledger().set_sequence_number(1);
    let (admin, token) = deploy(&env);

    env.ledger().set_sequence_number(100);
    token.mint(&admin, &1);
    env.ledger().set_sequence_number(200);
    token.mint(&admin, &1);

    // Far enough on that balance checkpoints from ledgers 1–200 would prune,
    // but inside the TTL that the mints above extended instance storage to.
    let later = 200 + CHECKPOINT_RETENTION + 10;
    env.ledger().set_sequence_number(later);
    token.mint(&admin, &1);

    assert_eq!(token.get_past_total_supply(&1), INITIAL_SUPPLY);
    assert_eq!(token.get_past_total_supply(&100), INITIAL_SUPPLY + 1);
    assert_eq!(token.get_past_total_supply(&200), INITIAL_SUPPLY + 2);
    assert_eq!(token.get_past_total_supply(&later), INITIAL_SUPPLY + 3);
}

// ─── Property test: binary search vs. naive linear scan (#161) ───────────────

/// Minimal, dependency-free xorshift32 PRNG. Deterministic (fixed seed) so
/// CI failures are reproducible, but still exercises a wide spread of
/// checkpoint-history shapes without adding a `proptest`/`rand` dependency.
struct Xorshift32(u32);

impl Xorshift32 {
    fn next_u32(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }

    /// Random value in `0..bound`. `bound` must be > 0.
    fn next_below(&mut self, bound: u32) -> u32 {
        self.next_u32() % bound
    }
}

/// Naive O(n) scan mirroring the contract's contract: the balance in effect
/// at `ledger` is the most recent checkpoint at or before it, or 0 if none
/// qualifies (including an empty history).
fn naive_past_balance(history: &[(u32, i128)], ledger: u32) -> i128 {
    history
        .iter()
        .rev()
        .find(|(l, _)| *l <= ledger)
        .map(|(_, balance)| *balance)
        .unwrap_or(0)
}

#[test]
fn get_past_balance_matches_naive_scan_across_random_histories() {
    let mut rng = Xorshift32(0x9E3779B9);

    for _case in 0..50 {
        let env = Env::default();
        env.ledger().set_sequence_number(1);
        let (_admin, token) = deploy(&env);
        let holder = Address::generate(&env);

        // 0..=25 checkpoints per history, so empty and single-entry histories
        // are both represented across the 50 generated cases.
        let len = rng.next_below(26);
        let mut history: std::vec::Vec<(u32, i128)> = std::vec::Vec::new();
        let mut ledger = 1u32;
        let mut balance: i128 = 0;

        for _ in 0..len {
            ledger += 1 + rng.next_below(20);
            env.ledger().set_sequence_number(ledger);
            let delta = 1 + i128::from(rng.next_below(10_000));
            token.mint(&holder, &delta);
            balance += delta;
            history.push((ledger, balance));
        }

        // Query well before, exactly on, one below, one above every
        // checkpoint, plus random ledgers across the whole range — binary
        // search off-by-ones hide exactly at those boundaries.
        let mut queries: std::vec::Vec<u32> = std::vec![0, 1, ledger, ledger + 1000];
        for &(l, _) in history.iter() {
            queries.push(l);
            queries.push(l.saturating_sub(1));
            queries.push(l + 1);
        }
        for _ in 0..10 {
            queries.push(rng.next_below(ledger + 50));
        }

        for query in queries {
            let expected = naive_past_balance(&history, query);
            assert_eq!(
                token.get_past_balance(&holder, &query),
                expected,
                "history={:?} query={}",
                history,
                query,
            );
        }
    }
}

#[test]
fn get_past_balance_with_empty_history_is_always_zero() {
    let env = Env::default();
    env.ledger().set_sequence_number(1);
    let (_admin, token) = deploy(&env);
    let stranger = Address::generate(&env);

    for query in [0u32, 1, 10, 1_000_000] {
        assert_eq!(token.get_past_balance(&stranger, &query), 0);
    }
}

#[test]
fn get_past_balance_with_single_checkpoint() {
    let env = Env::default();
    env.ledger().set_sequence_number(1);
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);

    env.ledger().set_sequence_number(50);
    token.transfer(&admin, &holder, &777);

    assert_eq!(token.get_past_balance(&holder, &49), 0);
    assert_eq!(token.get_past_balance(&holder, &50), 777);
    assert_eq!(token.get_past_balance(&holder, &51), 777);
    assert_eq!(token.get_past_balance(&holder, &1_000), 777);
}

// ─── Storage lifetime ────────────────────────────────────────────────────────

/// Remaining TTL, in ledgers, of a persistent token entry.
fn entry_ttl(env: &Env, token_id: &Address, key: &DataKey) -> u32 {
    env.as_contract(token_id, || env.storage().persistent().get_ttl(key))
}

/// Number of checkpoints currently stored for `owner`.
fn checkpoint_count(env: &Env, token_id: &Address, owner: &Address) -> u32 {
    env.as_contract(token_id, || QuorumToken::checkpoints(env, owner).len())
}

#[test]
fn balances_checkpoints_and_allowances_start_past_the_ttl_threshold() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    token.approve(&admin, &spender, &100, &FAR_FUTURE);

    assert!(entry_ttl(&env, &token.address, &DataKey::Balance(admin.clone())) >= TTL_THRESHOLD);
    assert!(entry_ttl(&env, &token.address, &DataKey::Checkpoints(admin.clone())) >= TTL_THRESHOLD);
    assert!(entry_ttl(&env, &token.address, &DataKey::Allowance(admin, spender)) >= TTL_THRESHOLD);
}

#[test]
fn reading_an_aged_balance_and_checkpoints_extends_their_ttl() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);
    token.transfer(&admin, &holder, &5_000);

    // Let most of the entries' life burn off, then read them.
    env.ledger().set_sequence_number(10 + TTL_EXTEND_TO - 1_000);
    let balance_key = DataKey::Balance(holder.clone());
    let checkpoints_key = DataKey::Checkpoints(holder.clone());
    let balance_before = entry_ttl(&env, &token.address, &balance_key);
    let checkpoints_before = entry_ttl(&env, &token.address, &checkpoints_key);

    token.balance(&holder);
    token.get_past_balance(&holder, &10);

    assert!(balance_before < TTL_THRESHOLD, "entry should have aged below the threshold");
    assert!(checkpoints_before < TTL_THRESHOLD, "entry should have aged below the threshold");
    assert!(entry_ttl(&env, &token.address, &balance_key) >= TTL_THRESHOLD);
    assert!(entry_ttl(&env, &token.address, &checkpoints_key) >= TTL_THRESHOLD);
}

#[test]
fn an_inactive_holder_keeps_their_voting_power_across_a_long_voting_window() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);
    token.transfer(&admin, &holder, &5_000);

    // Well past the default entry lifetime and the 30-day voting period, with
    // nothing touching the holder's entries in between.
    env.ledger()
        .set_sequence_number(10 + LEDGERS_PER_DAY * 45);

    assert_eq!(token.get_past_balance(&holder, &10), 5_000);
    assert_eq!(token.balance(&holder), 5_000);
    // Instance storage carries the admin, metadata and supply.
    assert_eq!(token.total_supply(), INITIAL_SUPPLY);
    assert_eq!(token.symbol(), String::from_str(&env, "QUORUM"));
}

#[test]
fn a_live_allowance_outlives_a_long_idle_period() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    let (admin, token) = deploy(&env);
    let spender = Address::generate(&env);
    token.approve(&admin, &spender, &700, &(10 + LEDGERS_PER_DAY * 60));

    env.ledger()
        .set_sequence_number(10 + LEDGERS_PER_DAY * 45);

    assert_eq!(token.allowance(&admin, &spender), 700);
}

// ─── Checkpoint growth ───────────────────────────────────────────────────────

#[test]
fn checkpoints_inside_the_retention_window_are_all_kept() {
    let env = Env::default();
    env.ledger().set_sequence_number(1);
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);

    for step in 1..=5u32 {
        env.ledger().set_sequence_number(step * 10);
        token.transfer(&admin, &holder, &10);
    }

    assert_eq!(checkpoint_count(&env, &token.address, &holder), 5);
    assert_eq!(token.get_past_balance(&holder, &10), 10);
    assert_eq!(token.get_past_balance(&holder, &50), 50);
}

#[test]
fn checkpoints_older_than_the_retention_window_are_pruned_but_the_cutoff_balance_survives() {
    let env = Env::default();
    env.ledger().set_sequence_number(1);
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);

    // Six transfers of 10, roughly 17 days apart: balances 10, 20, ... 60.
    let step_ledgers = 300_000u32;
    let mut ledgers = std::vec::Vec::new();
    for step in 0..6u32 {
        let ledger = if step == 0 { 1 } else { step * step_ledgers };
        env.ledger().set_sequence_number(ledger);
        token.transfer(&admin, &holder, &10);
        ledgers.push(ledger);
    }
    let last = *ledgers.last().unwrap();
    let cutoff = last - CHECKPOINT_RETENTION;

    // Ledgers 1 and 300_000 fall before the cutoff; only the newer of the two
    // is kept, as the balance in effect at the cutoff.
    assert!(ledgers[0] < cutoff && ledgers[1] < cutoff && ledgers[2] >= cutoff);
    assert_eq!(checkpoint_count(&env, &token.address, &holder), 5);

    // The balance in effect at the cutoff, and everything after, still resolves.
    assert_eq!(token.get_past_balance(&holder, &cutoff), 20);
    assert_eq!(token.get_past_balance(&holder, &ledgers[3]), 40);
    assert_eq!(token.get_past_balance(&holder, &last), 60);
    assert_eq!(token.balance(&holder), 60);
}

#[test]
fn history_just_past_the_window_keeps_one_anchor_and_the_new_entry() {
    let env = Env::default();
    env.ledger().set_sequence_number(1);
    let (admin, token) = deploy(&env);
    let holder = Address::generate(&env);
    token.transfer(&admin, &holder, &10);

    // Just past the retention window (and still inside the entry TTL): the old
    // entry is the only stale one, so it is kept as the anchor, and the new
    // entry is current. Two remain rather than the history growing unbounded.
    let later = 1 + CHECKPOINT_RETENTION + 10;
    env.ledger().set_sequence_number(later);
    token.transfer(&admin, &holder, &10);

    assert_eq!(checkpoint_count(&env, &token.address, &holder), 2);
    assert_eq!(token.get_past_balance(&holder, &later), 20);
    assert_eq!(token.get_past_balance(&holder, &(later - 1)), 10);
}

#[test]
fn cancel_admin_transfer_stops_handover() {
    let env = Env::default();
    let (_admin, token) = deploy(&env);
    let new_admin = Address::generate(&env);

    token.transfer_admin(&new_admin);
    token.cancel_admin_transfer();
    assert!(token.try_accept_admin().is_err());
}

// ─── Stake lock and voting boost ─────────────────────────────────────────────

/// Funds a fresh holder at ledger 1, before any stake, and returns it.
fn funded_holder(env: &Env, admin: &Address, token: &QuorumTokenClient<'_>, amount: i128) -> Address {
    env.ledger().set_sequence_number(1);
    let holder = Address::generate(env);
    token.transfer(admin, &holder, &amount);
    holder
}

#[test]
fn stake_boost_preview_matches_the_first_post_stake_snapshot() {
    let env = Env::default();
    let (_admin, token) = deploy(&env);
    let amount = 365_000_i128;
    let duration = MAX_LOCK_LEDGERS;
    assert_eq!(token.preview_stake_boost(&amount, &duration), amount * i128::from(duration - 1) / i128::from(MAX_LOCK_LEDGERS));
    assert_eq!(
        token.try_preview_stake_boost(&amount, &(MIN_LOCK_LEDGERS - 1)),
        Err(Ok(TokenError::InvalidDuration)),
    );
}

#[test]
fn stake_locks_part_of_the_balance_without_changing_it() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = funded_holder(&env, &admin, &token, 1_000);

    env.ledger().set_sequence_number(10);
    token.stake(&holder, &600, &MIN_LOCK_LEDGERS);

    assert_eq!(token.balance(&holder), 1_000);
    assert_eq!(token.locked_balance(&holder), 600);
    assert_eq!(token.spendable_balance(&holder), 400);
    assert_eq!(token.get_past_balance(&holder, &10), 1_000);
}

#[test]
fn stake_rejects_a_bad_amount_or_duration_and_locks_nothing() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = funded_holder(&env, &admin, &token, 1_000);

    assert_eq!(
        token.try_stake(&holder, &0, &MIN_LOCK_LEDGERS),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(
        token.try_stake(&holder, &100, &(MIN_LOCK_LEDGERS - 1)),
        Err(Ok(TokenError::InvalidDuration))
    );
    assert_eq!(
        token.try_stake(&holder, &100, &(MAX_LOCK_LEDGERS + 1)),
        Err(Ok(TokenError::InvalidDuration))
    );
    assert_eq!(
        token.try_stake(&holder, &1_001, &MIN_LOCK_LEDGERS),
        Err(Ok(TokenError::InsufficientBalance))
    );
    assert_eq!(token.locked_balance(&holder), 0);
}

#[test]
fn a_second_stake_while_locked_is_rejected() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = funded_holder(&env, &admin, &token, 1_000);

    token.stake(&holder, &100, &MIN_LOCK_LEDGERS);
    assert_eq!(
        token.try_stake(&holder, &100, &MIN_LOCK_LEDGERS),
        Err(Ok(TokenError::AlreadyStaked))
    );
    assert_eq!(token.locked_balance(&holder), 100);
}

#[test]
fn locked_tokens_cannot_be_transferred_or_burned() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = funded_holder(&env, &admin, &token, 1_000);
    let other = Address::generate(&env);

    token.stake(&holder, &1_000, &MIN_LOCK_LEDGERS);

    assert_eq!(
        token.try_transfer(&holder, &other, &1),
        Err(Ok(TokenError::InsufficientBalance))
    );
    assert_eq!(
        token.try_burn(&holder, &1),
        Err(Ok(TokenError::InsufficientBalance))
    );
    assert_eq!(token.balance(&holder), 1_000);
}

#[test]
fn unstake_waits_for_the_unlock_ledger_and_then_frees_the_balance() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = funded_holder(&env, &admin, &token, 1_000);
    assert_eq!(token.try_unstake(&holder), Err(Ok(TokenError::NotStaked)));

    env.ledger().set_sequence_number(10);
    token.stake(&holder, &1_000, &MIN_LOCK_LEDGERS);
    let unlock_ledger = 10 + MIN_LOCK_LEDGERS;

    env.ledger().set_sequence_number(unlock_ledger - 1);
    assert_eq!(
        token.try_unstake(&holder),
        Err(Ok(TokenError::LockNotExpired))
    );

    env.ledger().set_sequence_number(unlock_ledger);
    token.unstake(&holder);
    assert_eq!(token.locked_balance(&holder), 0);
    assert_eq!(token.spendable_balance(&holder), 1_000);
    token.transfer(&holder, &admin, &1_000);
    assert_eq!(token.balance(&holder), 0);

    // A released holder can stake again.
    token.transfer(&admin, &holder, &500);
    token.stake(&holder, &500, &MIN_LOCK_LEDGERS);
    assert_eq!(token.locked_balance(&holder), 500);
}

#[test]
fn the_boost_decays_linearly_from_the_stake_to_zero_at_unlock() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = funded_holder(&env, &admin, &token, 1_000);

    let staked_at = 10;
    env.ledger().set_sequence_number(staked_at);
    token.stake(&holder, &1_000, &MAX_LOCK_LEDGERS);

    // A lock counts from the ledger after it was made, so the stake ledger
    // itself has no boost.
    assert_eq!(token.get_past_votes(&holder, &staked_at), 1_000);
    assert_eq!(token.get_past_votes(&holder, &(staked_at + 1)), 1_999);
    // Halfway through a full-term lock, half the amount remains as boost.
    assert_eq!(
        token.get_past_votes(&holder, &(staked_at + MAX_LOCK_LEDGERS / 2)),
        1_500
    );
    // The boost is gone at unlock, and the balance's own weight remains.
    let unlock_ledger = staked_at + MAX_LOCK_LEDGERS;
    assert_eq!(token.get_past_votes(&holder, &(unlock_ledger - 1)), 1_000);
    assert_eq!(token.get_past_votes(&holder, &unlock_ledger), 1_000);
}

#[test]
fn a_snapshot_before_the_stake_carries_no_boost() {
    let env = Env::default();
    let (admin, token) = deploy(&env);
    let holder = funded_holder(&env, &admin, &token, 1_000);

    env.ledger().set_sequence_number(50);
    token.stake(&holder, &1_000, &MAX_LOCK_LEDGERS);

    assert_eq!(token.get_past_votes(&holder, &49), 1_000);
    assert_eq!(token.get_past_votes(&holder, &50), 1_000);
    assert_eq!(token.get_past_votes(&holder, &51), 1_999);
}
