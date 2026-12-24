# Deployment Guide

This guide walks through deploying the Quorum governance contracts to Stellar testnet, mainnet, or a local network.

## Prerequisites

- **Rust** with `wasm32-unknown-unknown` target: `rustup target add wasm32-unknown-unknown`
- **Stellar CLI** (`stellar`): install via `cargo install --locked stellar-cli`
- **A funded Stellar account** with at least 100 XLM for contract deployment fees
- **`stellar` login** completed: `stellar network add --name testnet` (or configure mainnet)

## Quick Deploy

```bash
NETWORK=testnet SOURCE_ACCOUNT=G... bash scripts/deploy.sh
# optional overrides:
# GUARDIAN=G... EXECUTION_GRACE_PERIOD=17280 VOTING_PERIOD=17280 \
# TIMELOCK_PERIOD=34560 QUORUM_BPS=500 PROPOSAL_THRESHOLD=500000000000 \
# INITIAL_SUPPLY=100000000000000
# NETWORK=local uses the quickstart RPC and passphrase at localhost:8000.
```

The script will:
1. Build both contracts to WASM
2. Deploy the QUORUM token contract with constructor args (deploy + init in one transaction)
3. Deploy the governance contract with constructor args (deploy + init in one transaction)
4. Print the contract IDs for your `.env.local`

## What the Script Deploys

### 1. QUORUM Token Contract

A Soroban token with:
- **Name:** Quorum
- **Symbol:** QUORUM
- **Decimals:** 7 (matching Stellar's stroop precision)
- **Initial supply:** 100,000,000 QUORUM (100,000,000,000,000 in smallest units)

### 2. Governance Contract

Initialized with the following default parameters:

| Parameter | Default | Meaning |
|-----------|---------|---------|
| `guardian` | `SOURCE_ACCOUNT` (override with `GUARDIAN`) | Address that can veto queued proposals during the timelock |
| `quorum_bps` | 500 | 5% of circulating supply must vote for quorum |
| `voting_period` | 17,280 ledgers | ~24 hours (at ~5s/ledger) |
| `timelock_period` | 34,560 ledgers | ~48 hours |
| `execution_grace_period` | 17,280 ledgers | ~24 hours to execute after the timelock before the proposal expires (0 disables expiry) |
| `proposal_threshold` | 500,000,000,000 | 50,000 QUORUM minimum to create a proposal |

See [governance-parameters.md](./governance-parameters.md) for guidance on choosing these values.

## Constructor Parameters

Both contracts use `__constructor` (soroban-sdk 22+), so deployment and initialization happen atomically in a single transaction. There is no public `initialize` entry point.

The governance constructor takes eight arguments:

```
--admin <ADDRESS>          The deployer address (can pause and rotate admin)
--guardian <ADDRESS>       Can veto queued proposals during the timelock
--token <TOKEN_ID>         The QUORUM token contract address
--quorum_bps <U32>         Quorum threshold in basis points (e.g. 500 = 5%)
--voting_period <U32>      Voting window in ledgers (17,280 ≈ 1 day)
--timelock_period <U32>    Timelock delay in ledgers (34,560 ≈ 48 hours)
--execution_grace_period <U32> Ledgers after the timelock in which execute() must run (0 = no expiry)
--proposal_threshold <I128> Minimum token balance to create a proposal (in smallest units)
```

### Deploy Script Configuration

`scripts/deploy.sh` reads these variables; unset values use the defaults shown:

| Variable | Default | Purpose |
|----------|---------|---------|
| `NETWORK` | `testnet` | `testnet`, `mainnet`, `local`, or `standalone` |
| `SOURCE_ACCOUNT` | required | Deployer/signer key alias or address |
| `GUARDIAN` | `SOURCE_ACCOUNT` | Veto key; using the deployer emits a warning |
| `INITIAL_SUPPLY` | `100000000000000` | Initial token supply in stroops |
| `QUORUM_BPS` | `500` | Quorum threshold in basis points |
| `VOTING_PERIOD` | `17280` | Voting window in ledgers (~24 hours) |
| `TIMELOCK_PERIOD` | `34560` | Timelock in ledgers (~48 hours) |
| `EXECUTION_GRACE_PERIOD` | `17280` | Execution window after the timelock |
| `PROPOSAL_THRESHOLD` | `500000000000` | Proposal deposit in stroops |
| `RPC_URL` / `PASSPHRASE` | network defaults | Custom RPC endpoint and passphrase |
| `DEPLOY_OUTPUT` | unset | JSON file for the deployed contract IDs |

## Post-Deployment Verification

After deployment, verify the contracts are working:

```bash
# Check governance config
stellar contract invoke --id $GOV_ID --rpc-url $RPC_URL \
  --network-passphrase "$PASSPHRASE" -- get_config

# Check token supply
stellar contract invoke --id $TOKEN_ID --rpc-url $RPC_URL \
  --network-passphrase "$PASSPHRASE" -- total_supply

# Verify token balance of deployer
stellar contract invoke --id $TOKEN_ID --rpc-url $RPC_URL \
  --network-passphrase "$PASSPHRASE" -- balance --owner $SOURCE_ACCOUNT
```

## Seeding Demo Proposals

A freshly deployed contract has no proposals, which makes it hard to try the
frontend against real data. `scripts/seed-demo-proposals.mjs` fills a network
with demo proposals in every state the UI renders — Active, Queued, Failed and
Executed:

```bash
node scripts/seed-demo-proposals.mjs
```

The script deploys both contracts itself, funds three throwaway accounts and
drives four proposals to their final states. **Every run creates fresh data**:
new contracts, new accounts and new proposals, so the ids it prints differ on
every run and nothing is cleaned up afterwards. Point it at an existing
deployment with `QUORUM_GOVERNANCE_CONTRACT` instead of deploying new
contracts. See
[CONTRIBUTING.md](../CONTRIBUTING.md#demo-proposal-seed-script) for the full
list of environment variables and the local-network walkthrough.

## Contract Size and Rent

Soroban charges rent on the bytes of the deployed wasm, so artifact size is a
recurring cost, not just a build detail. CI fails if either artifact grows more
than 10% over the committed baseline in
[`contracts/wasm-size-baseline.txt`](../contracts/wasm-size-baseline.txt) and
records the measured sizes in the job summary and the `wasm-size-report`
artifact.

Current baseline (release build): `quorum_token.wasm` **20,483 bytes**,
`quorum_governance.wasm` **28,536 bytes**. Check locally with
`bash scripts/check-wasm-size.sh`; see
[CONTRIBUTING.md](../CONTRIBUTING.md#wasm-size-baseline) for updating it after
an intentional change.
## Contract Specs

The `Contract specs` workflow builds both contracts and generates their
interface spec (functions, types, errors, events) as JSON:
`quorum-token.spec.json` and `quorum-governance.spec.json`. Every run on a
contracts change uploads them as the `contract-specs` workflow artifact, and
publishing a GitHub release attaches them to that release.

To generate one locally:

```bash
cd contracts && cargo build --target wasm32-unknown-unknown --release
stellar contract info interface \
  --wasm target/wasm32-unknown-unknown/release/quorum_token.wasm \
  --output json-formatted > quorum-token.spec.json
```

The Stellar CLI version used in CI is pinned in the workflow, so the JSON shape
only changes when that pin is bumped in a reviewed change.

## Environment Variables

Add these to `frontend/.env.local` (see `frontend/.env.example` for every variable):

```bash
NEXT_PUBLIC_GOVERNANCE_CONTRACT_ID=<GOV_ID>
NEXT_PUBLIC_TOKEN_CONTRACT_ID=<TOKEN_ID>
NEXT_PUBLIC_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
NEXT_PUBLIC_USE_FIXTURE=0
```

## Troubleshooting

- **"Already initialized"**: This error no longer applies — contracts are initialized atomically at deploy time via `__constructor`. Deploy a new contract address if you need fresh state.
- **Insufficient balance**: Fund your account with XLM via the [Stellar Laboratory](https://laboratory.stellar.org/) faucet.
- **RPC errors**: Ensure your RPC URL matches the network (testnet vs mainnet).
