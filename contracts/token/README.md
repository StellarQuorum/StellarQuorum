# QUORUM Token Contract

## SEP-41 events and metadata

Transfer, mint, burn, and approval events follow SEP-41: participant addresses
are event topics and the token amount is the event data. Approval expiry remains
available through the contract's allowance state. Token metadata must be
non-empty, with names limited to 64 UTF-8 bytes and symbols to 12 bytes.
SEP-41 compatible governance token for the Quorum protocol.

## Functions
- `initialize` — set name, symbol, decimals, initial supply
- `transfer` — transfer tokens between accounts
- `mint` — admin-only token minting, capped at the 1,000,000,000 QUORUM maximum supply
- `max_supply` — maximum total supply (1,000,000,000 QUORUM)
- `burn` — holder-authorized token burning
- `approve` — set an allowance for a spender, valid until `expiration_ledger`
- `transfer_from` — spender moves tokens on behalf of an owner, against an allowance
- `allowance` — remaining allowance, or 0 once the approval has lapsed
- `get_past_balance` — raw token balance as of a past ledger, excluding delegation
- `delegate(delegator, delegatee)` — assign voting power without moving tokens
- `get_delegates(account)` — current representative, defaulting to the account itself
- `get_past_votes(account, ledger)` — historical effective voting power including delegation
- `get_past_total_supply` — total supply as of a past ledger, for auditing a
  proposal's `quorum_required`
- `mint` returns `SupplyCapExceeded` if the new total supply would exceed the
  1,000,000,000 QUORUM maximum. It returns `Overflow` if the new total supply
  or balance would exceed `i128::MAX`, and `burn` returns `Overflow` rather
  than take total supply below zero. Neither traps, and a refused call changes
  nothing.

`burn_from` lets an approved spender burn against the owner's allowance and
emits a burn event naming that owner. `spendable_balance` is `balance` less any
amount locked by `stake`; transfers and burns can only spend the spendable part.

## Staking and voting boost

- `stake(owner, amount, duration)` locks part of the owner's balance for
  `duration` ledgers, between 7 and 365 days. The balance does not change. One
  active lock per owner.
- `unstake(owner)` releases the lock once its unlock ledger has passed.
- `locked_balance(owner)` returns the amount currently locked.
- `get_past_votes` adds a boost to the owner's own weight: the locked amount
  times the ledgers remaining, divided by 365 days. It decays linearly to zero
  at unlock, and a lock counts only from the ledger after it was made. The boost
  is not moved by delegation. See [docs/staking-vote-escrow.md](../../docs/staking-vote-escrow.md).

## Delegation and snapshots

Holders vote for themselves by default, preserving existing voting behavior.
`delegate` requires the holder's authorization. Delegating to another address
moves the holder's own weight to that representative; self-delegation clears
the assignment. The all-zero account
`GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF` also clears it.
Repeated calls to the current representative have no effect. Each change emits
`delegated` with the delegator and actual representative in its topics and payload.

Delegation is not transitive: a representative who delegates their own balance
keeps any weight entrusted to them by other holders. Transfers, allowance spends,
mints, and both burn paths update the affected representatives' vote checkpoints.
Balances and allowances do not move when delegating.

`get_past_votes` reads the closing weight at or before the requested ledger.
Re-delegating or clearing later does not rewrite earlier snapshots. Vote history
uses the same 60-day retention window, cutoff anchor, and 90-day storage lifetime
as balance history. For existing deployments, balance history supplies historical
self-voting power until vote history is first materialized. Governance waits for
the proposal's snapshot ledger to close before accepting votes.

Initialization accepts decimal precision from 0 through 18 and rejects a
negative initial supply. A zero initial supply is valid for tokens minted later.

## Allowance expiry

`approve(owner, spender, amount, expiration_ledger)` stores the expiry
alongside the amount. An allowance is spendable up to and including
`expiration_ledger` and reads as 0 from the ledger after.

Per SEP-41, a live approval (`amount > 0`) is rejected with
`InvalidExpiration` if it would expire in the past — which makes
`expiration_ledger: 0` invalid for any real ledger. A zero `amount` is a
revocation and is accepted with any expiry, so an owner can always cancel an
approval.

Spending part of an allowance keeps the original expiry: a partial spend must
not extend the life of the remainder.

## Storage lifetime

`Balance`, `Checkpoints` and live `Allowance` entries are extended to 90 days
whenever they are written or read while below 30 days remaining, mirroring the
governance contract. Instance storage (admin, metadata, total supply) is extended
on balance writes and on `total_supply` / `get_past_balance`.

The thresholds are chosen against the longest voting window: a snapshot is read
from `Checkpoints` while its proposal is open, and an entry that expired in that
time would make `get_past_balance` return `0` and drop the holder's vote weight.
30 days is above the longest voting period the create form offers.

## Supply history

`initialize`, `mint` and `burn` record a `Checkpoint { ledger, balance }` of the
total supply under `SupplyCheckpoints`, collapsed to one entry per ledger like
balance checkpoints. `get_past_total_supply(ledger)` returns the supply at the
close of that ledger, or `0` before `initialize`.

Governance freezes `quorum_required = total_supply * quorum_bps / 10_000` when a
proposal is created, with `snapshot_ledger` set to that ledger. To audit it,
recompute the formula from `get_past_total_supply(snapshot_ledger)`. The figure
is the *closing* supply of that ledger, so a mint or burn later in the same
ledger as the proposal's creation makes the two differ; the token's `mint` /
`burn` events give the intra-ledger order if that ever needs resolving.

Unlike balance checkpoints, supply history is not pruned: auditing a closed
proposal needs it after the retention window, and supply only changes on admin
mints and holder burns, so it grows slowly. It shares the per-entry size limit
described below.

## Checkpoint growth

Every balance change writes a `Checkpoint { ledger, balance }`, and all of an
address's checkpoints live in one `Vec` under one persistent key. That has two
consequences, both linear in the number of checkpoints `n`:

- `get_past_balance` reads and decodes the whole vector. The binary search is
  `O(log n)`, but the read is `O(n)` bytes, so the cost of every vote that
  address casts grows with its history.
- `set_balance` rewrites the whole vector on every balance change (`O(n)`
  write), and the entry's storage rent grows with its size.

Checkpoints collapse to one per ledger, so an address adds at most one entry per
ledger in which its balance changes.

**Strategy implemented: time-window pruning.** On every write, entries older than
`CHECKPOINT_RETENTION` (60 days of ledgers) are dropped, except the newest of
them, which is kept as the balance in effect at the cutoff. Any snapshot inside
the window still resolves correctly. A snapshot older than the window reads as
`0`, which is safe while the window exceeds the longest voting period. If
governance is configured with a longer `voting_period`, raise the constant. The limit this puts on governance parameters is described in [Choosing Governance Parameters](../../docs/governance-parameters.md#voting_period--voting-window).

**Strategy deferred: paging the vector across keys.** Pruning bounds history by
time, not by count. An address that changes balance in most ledgers can still
hold up to a window's worth of entries, and a single ledger entry has a
network-enforced size limit. Paging removes that limit but changes the storage
layout, needs a migration for existing holders and rewrites the lookup in
`get_past_balance`, which is out of proportion for this fix. It is the next step
if an account ever approaches the per-entry limit.

**Measurements.** The issue asks for read cost at 100, 1,000 and 10,000
checkpoints. Those were not run: the numbers above are from reading the code, not
from profiling. Add them (for example with `env.cost_estimate().budget()` in a
test) before relying on a specific figure.
