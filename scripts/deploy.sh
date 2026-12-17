#!/usr/bin/env bash
# Deploy Quorum contracts to Stellar testnet, mainnet, or a local network
# Usage: NETWORK=testnet SOURCE_ACCOUNT=<key alias or G...> bash scripts/deploy.sh [--dry-run]
# Optional: DEPLOY_OUTPUT=path writes the deployed contract IDs to a JSON file.
set -euo pipefail

DRY_RUN=false
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=true
fi

NETWORK="${NETWORK:-testnet}"
SOURCE_ACCOUNT="${SOURCE_ACCOUNT:?Set SOURCE_ACCOUNT to your Stellar account}"

case "$NETWORK" in
  testnet)
    RPC_URL="${RPC_URL:-https://soroban-testnet.stellar.org}"
    PASSPHRASE="${PASSPHRASE:-Test SDF Network ; September 2015}"
    ;;
  mainnet)
    if [[ -z "${RPC_URL:-}" ]]; then
      echo "ERROR: NETWORK=mainnet requires RPC_URL to be explicitly set" >&2
      exit 1
    fi
    if [[ -z "${GUARDIAN:-}" ]]; then
      echo "ERROR: NETWORK=mainnet requires GUARDIAN to be explicitly set" >&2
      exit 1
    fi
    PASSPHRASE="${PASSPHRASE:-Public Global Stellar Network ; September 2015}"
    ;;
  local|standalone)
    RPC_URL="${RPC_URL:-http://localhost:8000/soroban/rpc}"
    PASSPHRASE="${PASSPHRASE:-Standalone Network ; February 2017}"
    ;;
  *)
    echo "ERROR: NETWORK must be local, standalone, testnet, or mainnet (got '$NETWORK')" >&2
    exit 1
    ;;
esac

INITIAL_SUPPLY="${INITIAL_SUPPLY:-100000000000000}"
if [[ -z "${GUARDIAN:-}" ]]; then
  GUARDIAN="$SOURCE_ACCOUNT"
fi
QUORUM_BPS="${QUORUM_BPS:-500}"
VOTING_PERIOD="${VOTING_PERIOD:-17280}"
TIMELOCK_PERIOD="${TIMELOCK_PERIOD:-34560}"
EXECUTION_GRACE_PERIOD="${EXECUTION_GRACE_PERIOD:-17280}"
PROPOSAL_THRESHOLD="${PROPOSAL_THRESHOLD:-500000000000}"

for value_name in INITIAL_SUPPLY QUORUM_BPS VOTING_PERIOD TIMELOCK_PERIOD EXECUTION_GRACE_PERIOD PROPOSAL_THRESHOLD; do
  value="${!value_name}"
  if [[ ! "$value" =~ ^[0-9]+$ ]]; then
    echo "ERROR: ${value_name} must be a non-negative integer (got '$value')" >&2
    exit 1
  fi
done

# Print deployment summary and require confirmation for mainnet
if [[ "$NETWORK" == "mainnet" ]]; then
  cat >&2 <<SUMMARY
========================================
Deploying to MAINNET
========================================
Network:      $NETWORK
RPC URL:      $RPC_URL
Source:       $SOURCE_ACCOUNT
Guardian:     $GUARDIAN
Token Admin:  $SOURCE_ACCOUNT (will be initialized; move to governance contract post-deployment)
Initial supply:          $INITIAL_SUPPLY
Quorum BPS:              $QUORUM_BPS
Voting period:           $VOTING_PERIOD
Timelock period:         $TIMELOCK_PERIOD
Execution grace period:  $EXECUTION_GRACE_PERIOD
Proposal threshold:      $PROPOSAL_THRESHOLD
========================================
SUMMARY

  if [[ "$DRY_RUN" != "true" ]]; then
    if [[ "${CONFIRM_MAINNET:-}" != "yes" ]]; then
      echo "To proceed, either:" >&2
      echo "  1. Type 'yes' to continue" >&2
      echo "  2. Set CONFIRM_MAINNET=yes and re-run" >&2
      read -p "Continue? (yes/no): " -r answer
      if [[ "$answer" != "yes" ]]; then
        echo "Deployment cancelled." >&2
        exit 0
      fi
    fi
  fi
fi

if [[ "$DRY_RUN" == "true" ]]; then
  echo "[DRY RUN] Would build contracts (skipped in dry-run mode)"
else
  echo "Building contracts..."
  (cd contracts && cargo build --target wasm32-unknown-unknown --release 2>&1)
fi

WASM_DIR="contracts/target/wasm32-unknown-unknown/release"

if [[ "$DRY_RUN" == "true" ]]; then
  echo "[DRY RUN] Would deploy QUORUM token"
  TOKEN_ID="SAMPLE_TOKEN_ID"
  echo "[DRY RUN] Would initialize token with:"
  echo "         --admin $SOURCE_ACCOUNT"
  echo "         --name Quorum --symbol QUORUM --decimals 7"
  echo "         --initial_supply $INITIAL_SUPPLY"

  echo "[DRY RUN] Would deploy Governance contract"
  GOV_ID="SAMPLE_GOV_ID"
  echo "[DRY RUN] Would initialize governance with:"
  echo "         --admin $SOURCE_ACCOUNT"
  echo "         --guardian $GUARDIAN"
  echo "         --token $TOKEN_ID"
  echo "         --quorum_bps $QUORUM_BPS"
  echo "         --voting_period $VOTING_PERIOD"
  echo "         --timelock_period $TIMELOCK_PERIOD"
  echo "         --execution_grace_period $EXECUTION_GRACE_PERIOD"
  echo "         --proposal_threshold $PROPOSAL_THRESHOLD"
else
  echo "Deploying QUORUM token..."
  TOKEN_ID=$(stellar contract deploy \
    --wasm "$WASM_DIR/quorum_token.wasm" \
    --source "$SOURCE_ACCOUNT" \
    --rpc-url "$RPC_URL" \
    --network-passphrase "$PASSPHRASE")
  echo "  Token: $TOKEN_ID"

  stellar contract invoke --id "$TOKEN_ID" --source "$SOURCE_ACCOUNT" \
    --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE" \
    -- initialize --admin "$SOURCE_ACCOUNT" \
    --name "Quorum" --symbol "QUORUM" --decimals 7 \
    --initial_supply "$INITIAL_SUPPLY"

  echo "Deploying Governance contract..."
  GOV_ID=$(stellar contract deploy \
    --wasm "$WASM_DIR/quorum_governance.wasm" \
    --source "$SOURCE_ACCOUNT" \
    --rpc-url "$RPC_URL" \
    --network-passphrase "$PASSPHRASE")
  echo "  Governance: $GOV_ID"

  stellar contract invoke --id "$GOV_ID" --source "$SOURCE_ACCOUNT" \
    --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE" \
    -- initialize --admin "$SOURCE_ACCOUNT" \
    --guardian "$GUARDIAN" \
    --token "$TOKEN_ID" --quorum_bps "$QUORUM_BPS" \
    --voting_period "$VOTING_PERIOD" --timelock_period "$TIMELOCK_PERIOD" \
    --execution_grace_period "$EXECUTION_GRACE_PERIOD" \
    --proposal_threshold "$PROPOSAL_THRESHOLD"
fi

if [[ "$DRY_RUN" == "true" ]]; then
  echo ""
  echo "[DRY RUN] Deployment summary:"
  echo "NEXT_PUBLIC_GOVERNANCE_CONTRACT_ID=$GOV_ID"
  echo "NEXT_PUBLIC_TOKEN_CONTRACT_ID=$TOKEN_ID"
else
  echo ""
  echo "Done. Add to your .env.local:"
  echo "NEXT_PUBLIC_GOVERNANCE_CONTRACT_ID=$GOV_ID"
  echo "NEXT_PUBLIC_TOKEN_CONTRACT_ID=$TOKEN_ID"
fi

# ---------------------------------------------------------------------------
# Upgrade an already-deployed governance contract
# ---------------------------------------------------------------------------
# To upgrade: build the new WASM, upload it, then submit an upgrade proposal.
#
# 1. Upload the new WASM and capture the hash:
#      NEW_HASH=$(stellar contract upload \
#        --wasm "$WASM_DIR/quorum_governance.wasm" \
#        --source "$SOURCE_ACCOUNT" \
#        --rpc-url "$RPC_URL" \
#        --network-passphrase "$PASSPHRASE")
#
# 2. Create a governance proposal with the action set to call `upgrade`:
#      stellar contract invoke --id "$GOV_ID" --source "$SOURCE_ACCOUNT" \
#        --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE" \
#        -- set_proposal_action \
#        --proposer "$SOURCE_ACCOUNT" --proposal_id <ID> \
#        --target "$GOV_ID" --function upgrade
#
# 3. After the proposal passes and the timelock expires, execute it:
#      stellar contract invoke --id "$GOV_ID" --source "$SOURCE_ACCOUNT" \
#        --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE" \
#        -- execute --executor "$SOURCE_ACCOUNT" --proposal_id <ID>
#
# The governance contract will call upgrade() on itself, replacing the WASM.
# Note: in production the admin should be the governance contract's own address
# so no single key can bypass the governance vote to trigger an upgrade.

if [[ -n "${DEPLOY_OUTPUT:-}" ]] && [[ "$DRY_RUN" != "true" ]]; then
  cat > "$DEPLOY_OUTPUT" <<JSON
{
  "network": "$NETWORK",
  "commit": "$(git rev-parse HEAD 2>/dev/null || echo unknown)",
  "token_contract": "$TOKEN_ID",
  "governance_contract": "$GOV_ID"
}
JSON
  echo "Wrote deployment record to $DEPLOY_OUTPUT"
fi
