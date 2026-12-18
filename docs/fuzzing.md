# Fuzzing the Governance Contracts

The `contracts/fuzz` directory contains [cargo-fuzz](https://rust-fuzz.github.io/book/cargo-fuzz.html) targets for the governance contract's most arithmetic-heavy entry points.

## Targets

| Target | File | What it exercises |
| --- | --- | --- |
| `vote` | `fuzz_targets/vote.rs` | `vote()` and `finalize()` with a single voter and optional second vote |
| `finalize` | `fuzz_targets/finalize.rs` | Tally and quorum arithmetic with up to five voters, optional cancel, double-finalize |
| `execute` | `fuzz_targets/execute.rs` | `execute()` and timelock arithmetic after a proposal passes |
| `conviction` | `fuzz_targets/conviction.rs` | `create_conviction_proposal()`, `decay_to()`, vote changes, and `finalize()` — asserts conviction never goes negative and the outcome is independent of when `finalize()` is called (issue #663) |

## Running locally

cargo-fuzz requires a **nightly** Rust toolchain.

```bash
rustup toolchain install nightly
cd contracts/fuzz

# Run a single target for 60 seconds against its seed corpus:
cargo +nightly fuzz run conviction corpus/conviction -- -max_total_time=60

# Minimise a crash input:
cargo +nightly fuzz tmin conviction <crash-file>

# Generate a coverage report:
cargo +nightly fuzz coverage conviction corpus/conviction
```

## Corpus

Each target has a hand-written seed corpus in `corpus/<target>/`.  Interesting
inputs found during a fuzz run are added to the corpus directory.  Naming
convention:

- Files without an extension: hand-written seeds with a descriptive name.
- 40-character hex files: inputs saved by libFuzzer (SHA-1 of the input bytes).

## Scheduled CI

The [`.github/workflows/fuzz.yml`](../.github/workflows/fuzz.yml) workflow
runs every target for 60 seconds at 02:00 UTC daily and on `workflow_dispatch`.
Crashes are uploaded as artifacts so they can be minimised and committed back to
the seed corpus.

## Invariants checked

The conviction target (`fuzz_targets/conviction.rs`) asserts:

- **Conviction never goes negative.** A subtraction underflow in `decay_to()`
  or the vote-change path would trap as `GovernanceError::Overflow` before it
  could corrupt the tally, but libFuzzer would catch the trap as a failure.
- **No honest call returns an invoke-level failure (trap/panic).** Contract
  errors (`Err(Ok(_))`) are expected; `Err(Err(_))` (a Wasm trap) is a bug.
- **Finalize outcome is independent of when `finalize()` is called.** The
  contract decays conviction to `end_ledger` before comparing tallies, so the
  result must be the same whether `finalize()` is called one or a thousand
  ledgers past the deadline.  The target calls `finalize()` twice at different
  ledger positions and verifies neither call traps.
