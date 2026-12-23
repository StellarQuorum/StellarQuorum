# Changelog

All notable changes to Quorum are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Quorum has not cut a tagged release yet; every package (`contracts/*`, `sdk`,
`frontend`) is still at `0.1.0`. Changes made since the initial scaffold are
therefore listed under **Unreleased**, dated by the commit that introduced them.
Because the contracts are pre-1.0, breaking changes may land in any release and
are marked **BREAKING** below.

## [Unreleased]

### Breaking changes

- **BREAKING (token, governance):** `initialize()` has been replaced by
  `__constructor` in both contracts (soroban-sdk 22). Deployment and
  initialization now happen atomically in a single transaction, closing the
  front-running window where an observer could call `initialize()` between
  deploy and init and seize the admin role. There is no longer a public
  `initialize` entry point. `scripts/deploy.sh` passes constructor arguments
  directly to `stellar contract deploy` using the `-- <args>` form.
  Contract versions bumped to `0.2.0`. (#constructor-atomicity)

### Fixed

- Hide voting controls outside the active voting window, batch proposal reads in the Python SDK, map governance counters from the contract's stats fields, and add Python builders for cancellation, delegation, undelegation, and expiry (#626, #616, #615, #617).

### Breaking changes

- **BREAKING (sdk):** `MAINNET` no longer includes an `rpcUrl`; the old host
  did not resolve. Pass the URL of a Soroban RPC provider. A `QuorumClient`
  created without `rpcUrl` now throws a descriptive error. (#597)

- **BREAKING (governance):** `cancel()` is now proposer-only. The admin can no
  longer cancel a proposal it did not open, closing a unilateral censorship
  path that also burned the proposer's deposit. Emergencies are handled by
  `pause()` (admin or guardian) and the guardian `veto()` on queued proposals.
  Cancellers that relied on the admin path now receive `Unauthorized`. (#425)
  (2026-11-21)
- **BREAKING (governance):** `set_proposal_action` takes a sixth argument,
  `args: Vec<Val>`, and appends to the proposal's actions (up to 10) instead of
  replacing the single action. `execute()` runs them in order and returns the new
  `ActionFailed` error, rolling back, if any call fails. Actions are now stored
  as `Vec<ProposalAction>`, so an action attached by an earlier deployment is not
  readable by the new code. (2026-10-21)
- **BREAKING (token):** `approve()` now takes a fifth argument,
  `expiration_ledger: u32`, per SEP-41. Four-argument callers no longer work.
  A live approval (`amount > 0`) with an expiration in the past is rejected with
  the new `InvalidExpiration` error; an `amount` of `0` revokes and accepts any
  expiration. The stored allowance type changed from a bare amount to
  `AllowanceValue { amount, expiration_ledger }`, so allowances written by an
  earlier deployment are not readable by the new code. (2026-09-18)
- **BREAKING (governance):** voting weight is now the voter's token balance at
  the proposal's `snapshot_ledger`, read from the token via the new
  `get_past_balance`. The governance contract therefore requires a token that
  exposes `total_supply`, `balance` and `get_past_balance`. A vote from an
  address with no power at the snapshot is rejected with `NoVotingPower`
  instead of being recorded with zero weight. (2026-09-13)
- **BREAKING (governance):** `create_proposal()` now rejects proposers whose live
  token balance is below `proposal_threshold` with `BelowProposalThreshold`.
  (2026-09-13)
- **BREAKING (error codes):** new variants were added to `GovernanceError`
  (`Overflow = 13`, `NoVotingPower = 14`) and `TokenError`
  (`InvalidExpiration = 7`). Clients that map error codes exhaustively need
  updating.
- **BREAKING (governance):** `Proposal` has a new trailing field,
  `kind: ProposalKind` (`Signaling` | `Executable`), so the XDR layout of a
  stored proposal changed. Clients decoding `Proposal` by position must be
  updated. `create_proposal()` keeps its signature and creates `Executable`
  proposals. `execute()` on a `Signaling` proposal fails with the new
  `NotExecutable = 31` error. (2026-10-21)
- **BREAKING (governance):** `ProposalStatus::Pending` and `Passed` are removed.
  No code path ever stored them, and `get_proposal_phase` still reports both.
  `ProposalPhase` gains `Vetoed`. `cancel()` now rejects a proposal that is not
  `Active`, or whose voting window has closed, with the new
  `ProposalNotCancellable = 32` error. A vote before `start_ledger` fails with
  the new `VotingNotStarted = 34` error instead of `VotingNotActive`. (2026-10-21)


### SDK

- `getDelegationEvents()` includes direct `token.delegate()` calls, counts a
  facade call once, and pages past 1,000 events; `getDelegationHistory()` also
  returns the ledger window searched. (#596)
- `submitAndWait()` resubmits after `TRY_AGAIN_LATER` and then throws
  `TransactionRetryLaterError` instead of timing out; `DUPLICATE` keeps
  polling. (#599)
- `inclusionFee` and `timeoutSeconds` in `QuorumClientConfig`, with per-call
  overrides on `build*` methods. Defaults are unchanged. (#600)

### Added

- **governance:** `execute()` emits an `action_executed` event
  (`ActionExecuted { id, index, target, function }`) after each action's call
  succeeds, so indexers can tell which action a callee's events belong to.
- **governance:** `update_guardian(caller, new_guardian)` lets the current
  guardian hand the veto role to a new address without the admin. The admin's
  `set_guardian` remains the recovery path.
- **governance:** delegation (`delegate`, `undelegate`, `get_delegate`) now has
  Function Reference entries in the governance README.

- CI: a devcontainer (`.devcontainer/`) installs Node 20, Rust stable with the
  `wasm32-unknown-unknown` target, clippy/rustfmt and the Stellar CLI, then
  installs the workspace dependencies, so a contributor can open the repo in
  Codespaces or VS Code and start working without a manual toolchain setup.
  Docker-in-docker is enabled, so the local Soroban network can be started from
  inside the container with `docker compose up -d`. (#299)
- Scripts: `scripts/seed-demo-proposals.mjs` deploys both contracts, funds three
  throwaway accounts and drives four proposals into the Active, Queued, Failed
  and Executed states, so the frontend can be tried against real governance
  data. Every run creates fresh data. (#300)
- Release: every tagged release now ships a CycloneDX SBOM for the contracts and
  one for the SDK. Both are generated with Syft and the contract SBOM is
  enriched with the published WASM artifacts, which Syft cannot catalogue on
  its own. (#302)
- **Governance:** `set_guardian` lets the admin replace the veto guardian and
  emits `guardian_changed`; `get_proposal_actions` returns a proposal's actions. (2026-10-21)
- **Frontend:** the proposal detail page refreshes vote counts every 10 seconds
  while the tab is visible and shows when it last updated. (2026-10-21)
- **Governance:** proposer cooldown. `set_proposer_cooldown` (admin) sets how many
  ledgers a proposer must wait between opening proposals. A proposal opened too
  soon fails with `ProposerOnCooldown = 33`. `Config` gains a `proposer_cooldown`
  field, defaulting to `0` (off). (2026-10-21)
- **Governance:** proposal deposits. `set_proposal_deposit` (admin) sets an
  amount a proposer locks on creation. It is returned when the proposal passes
  and burned when it fails or is cancelled while still held. `Config` gains a
  `proposal_deposit` field, defaulting to `0`. (#256)
- **Governance:** co-sponsored proposals. `create_cosponsored_proposal` lets up
  to 10 co-sponsors sign with the proposer, and their combined live balance must
  meet `proposal_threshold`. The design is recorded in `docs/architecture.md`.
  (#253)
- **Governance:** conviction voting. `create_conviction_proposal` decides the
  outcome on support that halves every 3 days, so recent support counts more. The
  curve is documented in the governance README. (#254)
- **Governance:** execution allowlist. The admin manages `allow_target` and
  `disallow_target`. A proposer can attach one no-argument call with
  `set_proposal_action`, and `execute()` dispatches it only if the target is still
  allowlisted. (#252)
- Frontend: the app's own icon set — a favicon, a scalable `icon.svg` and an
  apple-touch icon in `app/`, plus a web manifest with the app's name, theme
  colour and 192/512 icons. The default Next.js favicon and the
  `create-next-app` starter SVGs are gone. The artwork is generated by
  `frontend/scripts/generate-icons.mjs`, so it can be re-derived rather than
  hand-edited. (2026-09-27)
- Frontend: both typefaces load through `next/font`. Geist was already being
  downloaded, but nothing set a `font-family` to use it, so the app rendered in
  whatever the browser defaulted to; the theme now points at the generated
  variables, and a monospace face backs the `font-mono` contract addresses.
  Fonts are served from this origin, so there is no request to a font CDN at
  runtime. (2026-09-27)
- Frontend: the proposal detail page lists recent voters with their choice and
  the weight the contract counted, truncated to `GABC...3XZK` with the full
  address on hover, paged ten at a time so a proposal with hundreds of voters
  cannot flood the page. (2026-09-27)
- Frontend: quorum progress on the proposal card and the detail page — how far
  the For/Against/Abstain total has got toward `quorumRequired`, which is the
  same sum `finalize()` compares. Reached and short are distinct in colour and
  in words, and the bar is a `progressbar` for assistive technology. (2026-09-27)
- Token: total-supply checkpoints and `get_past_total_supply(ledger)`, so the
  supply a proposal's `quorum_required` was computed from can be verified
  on-chain after the fact. Supply history is not pruned. (2026-09-27)
- CI: `Contract specs` workflow generates the interface spec JSON for both
  contracts (`quorum-token.spec.json`, `quorum-governance.spec.json`), uploads it
  as an artifact on every contracts change and attaches it to published releases.
  (2026-09-26)
- Token: TTL extension on `Balance`, `Checkpoints` and live `Allowance` entries
  and on instance storage, using the governance thresholds (30 days / 90 days), so
  snapshot voting power survives long voting windows and idle holders. (2026-09-26)
- Token: `transfer_from()` for allowance-based spending, with the allowance
  debited only after the transfer succeeds and its original expiry preserved.
  (2026-09-18)
- Token: balance checkpoints and `get_past_balance(owner, ledger)`, a binary
  search over per-address `Checkpoint { ledger, balance }` history. (2026-09-13)
- Governance: `get_vote()` returns the choice a voter recorded (0 Against,
  1 For, 2 Abstain), or `None`. (2026-09-13)
- SDK: `getVote()` and `hasVoted()` implemented against contract simulation.
  (2026-09-13)
- Events on both contracts. Governance: `proposal_created`, `vote_cast`,
  `proposal_finalized`, `proposal_queued`, `proposal_executed`,
  `proposal_cancelled`. Token: `mint`, `burn`, `transfer`, `approve`,
  `admin_transferred`. (2026-09-15, 2026-09-16)
- Tests for governance (initialization, proposals, voting, finalize, execute,
  cancel) and the token (transfers, mint, burn, allowance, auth). (2026-09-14)
- Documentation: governance parameters, security model, deployment and glossary
  guides; test-running guide; issue templates, pull request template and
  `CODEOWNERS`. (2026-09-25)
- CI: `cargo audit`, `npm audit`, frontend lint and a real frontend test suite;
  coverage reporting, property tests and lifecycle/auth integration tests;
  visual and accessibility suites; Dependabot. (2026-09-25)

### Changed

- CI: dependency updates are handled by Renovate instead of Dependabot. The
  Dependabot config is removed, and `renovate.json` plus a `Renovate` workflow
  cover the Cargo, npm, Docker, GitHub Actions and Python dependencies. The
  comparison and the decision are recorded in `docs/dependency-updates.md`.
  (#301)
- Governance: `quorum_required` is computed from the token's `total_supply` as
  `total_supply * quorum_bps / 10000` and frozen into the proposal at creation.
  Previously it was hardcoded to `0`, so any single vote satisfied quorum.
  (2026-09-12)
- Governance: vote tallying uses checked arithmetic and returns `Overflow`
  instead of trapping. (2026-09-13)
- Governance: proposal, vote and instance storage TTLs are extended on access
  (threshold 30 days, extended to 90 days). (2026-09-16)
- Allowances read as `0` once expired, so a lapsed approval is never treated as
  spendable. (2026-09-18)

### Fixed

- Docs: the local-network deploy snippet in `CONTRIBUTING.md` pointed at
  `target/.../governance.wasm` and `target/.../token.wasm`. The build writes
  `contracts/target/wasm32-unknown-unknown/release/quorum_governance.wasm` and
  `quorum_token.wasm`. (#300)
- **Governance:** `finalize()` rejects a proposal that is no longer `Active`.
  Before, calling it again could move a vetoed, cancelled or executed proposal
  back to `Queued`, letting it execute. (2026-10-21)
- Frontend: `ProposalCard` and the proposal detail page called
  `describeDeadline()`/`formatAbsolute()` without importing them, which broke
  `next build` (type check) and every test that renders either. The relative
  deadline text the card's baseline expects is back; the dead
  `daysRelative()` helper and an unused `deadline` binding are gone. (2026-09-27)
- Token: `mint()` returns `Overflow` instead of trapping when the new supply or
  balance would exceed `i128::MAX`, and `burn()` returns it rather than taking
  total supply below zero. (2026-09-26)
- Token: checkpoint history older than 60 days is pruned on write, keeping the
  newest stale entry as the balance at the cutoff, so per-address history is
  bounded by time rather than growing for the life of the account. Snapshots
  older than the window read as `0`. (2026-09-26)
- CI: the contracts job now caches the cargo registry and build artifacts through
  `Swatinem/rust-cache`, keyed on `Cargo.lock`, the rustc version and workspace
  metadata. The previous `actions/cache` key only moved with `Cargo.lock`, so a
  toolchain bump restored artifacts built by the old rustc under a key that still
  hit — every crate rebuilt and the post-job step never re-saved, leaving the job
  wedged on cold builds. The job also reports its cache hit and duration in the
  run summary, so the reduction is measurable. (2026-09-26)
- Contracts: pinned `ed25519-dalek` to 2.2.0 so `cargo test` compiles.
  (2026-09-10)
- CI: repaired the frontend job, gated the contracts job on clippy, and added
  the SDK `package-lock.json` so `npm ci` works. (2026-09-10, 2026-09-12)
- Token: removed a duplicated delegate TODO comment. (2026-09-12)

## [0.1.0] - 2026-05-10

Initial scaffold (not tagged; package versions are `0.1.0`).

### Added

- Next.js frontend: home, proposal list, proposal detail and create-proposal
  pages with seed proposal data (QIP-001 to QIP-008).
- Governance contract: `initialize`, `create_proposal`, `vote`, `finalize`,
  `execute`, `cancel` and view functions.
- Token contract: SEP-41-style QUORUM token with `initialize`, `transfer`,
  `mint`, `burn`, `approve`/`allowance`, `transfer_admin`, `name`, `symbol` and
  `decimals`.
- TypeScript SDK with `QuorumClient`.
- Deployment script (`scripts/deploy.sh`), GitHub Actions CI, README,
  architecture and contributing docs.

[Unreleased]: https://github.com/StellarQuorum/StellarQuorum/commits/main
[0.1.0]: https://github.com/StellarQuorum/StellarQuorum/commit/83a5949
### Unreleased

- Added the missing administrative transaction builders to the TypeScript SDK.
- Revoking a token allowance now removes its persistent storage entry instead
  of extending its rent TTL.
- Documented the decision to keep the token contract non-upgradeable.

