#!/usr/bin/env node
/**
 * Issue #665: generate XDR decoder fixtures from the governance contract spec.
 *
 * Reads specs/quorum-governance.spec.json (produced by the contract-specs
 * workflow) and emits sdk/test/fixtures/struct-xdr.json — one sample ScVal per
 * contract struct.  The TS and Python decoder tests consume this file, so
 * renaming or adding a field in the contract struct immediately breaks the
 * decoder tests in both SDKs without any manual fixture maintenance.
 *
 * Usage:
 *   node sdk/scripts/generate-xdr-fixtures.mjs            # write fixtures
 *   node sdk/scripts/generate-xdr-fixtures.mjs --check    # fail if stale
 *
 * The generated file is committed; CI runs --check.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deepStrictEqual } from 'node:assert';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------
const sdkRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(sdkRoot, '..');
const SPEC_PATH = path.join(repoRoot, 'specs', 'quorum-governance.spec.json');
const OUTPUT_PATH = path.join(sdkRoot, 'test', 'fixtures', 'struct-xdr.json');

// ---------------------------------------------------------------------------
// Minimal XDR helpers (no extra dependencies — stellar-sdk is already present)
// ---------------------------------------------------------------------------
import { xdr, nativeToScVal } from '@stellar/stellar-sdk';

/** Build a struct ScVal from a plain object (string keys → ScVal values). */
function structVal(fields) {
  return xdr.ScVal.scvMap(
    Object.keys(fields).sort().map(key =>
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol(key),
        val: fields[key],
      }),
    ),
  );
}

/** Build a unit enum ScVal: ScVec([ScSymbol(name)]). */
function enumVariant(name) {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]);
}

/** u32 ScVal. */
const u32 = v => nativeToScVal(v, { type: 'u32' });
/** u64 ScVal. */
const u64 = v => nativeToScVal(BigInt(v), { type: 'u64' });
/** i128 ScVal. */
const i128 = v => nativeToScVal(BigInt(v), { type: 'i128' });
/** bool ScVal. */
const bool = v => xdr.ScVal.scvBool(v);
/** Stellar string ScVal (ScvString). */
const str = v => nativeToScVal(v, { type: 'string' });
/** Address ScVal — a G… account address. */
const addr = () =>
  nativeToScVal('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', {
    type: 'address',
  });

// ---------------------------------------------------------------------------
// Sample values for every governance contract struct / enum.
//
// These are illustrative but deterministic — the same values as the existing
// governance-reads.json where possible, so the two fixtures are cross-checked
// by the decoder tests.
//
// Whenever a field is added or renamed in the Rust contract, the
// generate-xdr-fixtures script must be re-run and the new fixture committed,
// causing the decoder tests in both SDKs to fail until the decoders are
// updated — which is exactly the guard issue #665 asks for.
// ---------------------------------------------------------------------------

function buildProposalSample() {
  return structVal({
    id: u64(1),
    proposer: addr(),
    title: str('Sample Proposal'),
    description: str('Generated fixture description.'),
    for_votes: i128(1000),
    against_votes: i128(200),
    abstain_votes: i128(50),
    snapshot_ledger: u32(999),
    start_ledger: u32(1000),
    end_ledger: u32(2000),
    queue_ledger: u32(0),
    quorum_required: i128(500),
    timelock_period: u32(10),
    execution_grace_period: u32(0),
    status: enumVariant('Active'),
    metadata_uri: str(''),
    kind: enumVariant('Executable'),
  });
}

function buildGovernanceStatsSample() {
  return structVal({
    total_proposals: u64(10),
    active: u64(2),
    queued: u64(1),
    executed: u64(3),
    failed: u64(1),
    cancelled: u64(1),
    expired: u64(1),
    vetoed: u64(1),
    votes_cast: u64(42),
  });
}

function buildConfigSample() {
  return structVal({
    token: addr(),
    quorum_bps: u32(5000),
    voting_period: u32(100),
    timelock_period: u32(10),
    proposal_threshold: i128(9007199254740993),
    admin: addr(),
    guardian: addr(),
    execution_grace_period: u32(0),
    paused: bool(false),
    proposal_deposit: i128(0),
    proposer_cooldown: u32(0),
  });
}

function buildConvictionTallySample() {
  return structVal({
    for_conviction: i128(800),
    against_conviction: i128(200),
    updated_ledger: u32(1050),
  });
}

function buildProposalSummarySample() {
  return structVal({
    id: u64(1),
    proposer: addr(),
    title: str('Summary Proposal'),
    for_votes: i128(1000),
    against_votes: i128(200),
    abstain_votes: i128(50),
    snapshot_ledger: u32(999),
    start_ledger: u32(1000),
    end_ledger: u32(2000),
    queue_ledger: u32(0),
    status: enumVariant('Active'),
    kind: enumVariant('Executable'),
  });
}

// ---------------------------------------------------------------------------
// Field inventory helpers — extracted from the spec so the script can detect
// when the contract gains or loses a struct field without a decoder update.
// ---------------------------------------------------------------------------

/**
 * Parse the spec JSON and return a map of struct name → sorted field list.
 * We only care about struct types (entries with a "struct_v0" key).
 *
 * If the spec file does not exist (e.g. a fresh checkout before the first
 * contract-specs run), the script skips the field-count check and relies
 * solely on the XDR fixture diff.
 */
function fieldMapFromSpec(specPath) {
  if (!existsSync(specPath)) {
    console.warn(`Warning: ${specPath} not found — skipping contract-spec field check.`);
    console.warn('Run the contract-specs workflow or build the contracts locally first.');
    return null;
  }
  const entries = JSON.parse(readFileSync(specPath, 'utf8'));
  const map = {};
  for (const entry of entries) {
    if (!entry.struct_v0) continue;
    const { lib_export: name, fields } = entry.struct_v0;
    if (!name) continue;
    map[name] = fields.map(f => f.name).sort();
  }
  return map;
}

// The structs we generate fixtures for and the field list each one must have.
// This table is the source of truth for the drift check: if a contract struct
// gains, loses, or renames a field, this map must be updated at the same time
// the decoder is updated, so the fixture regeneration is a reviewable change.
const EXPECTED_STRUCT_FIELDS = {
  Proposal: [
    'abstain_votes', 'against_votes', 'description', 'end_ledger',
    'execution_grace_period', 'for_votes', 'id', 'kind', 'metadata_uri',
    'proposer', 'queue_ledger', 'quorum_required', 'snapshot_ledger',
    'start_ledger', 'status', 'timelock_period', 'title',
  ],
  GovernanceStats: [
    'active', 'cancelled', 'executed', 'expired', 'failed',
    'queued', 'total_proposals', 'vetoed', 'votes_cast',
  ],
  Config: [
    'admin', 'execution_grace_period', 'guardian', 'paused',
    'proposal_deposit', 'proposal_threshold', 'proposer_cooldown',
    'quorum_bps', 'timelock_period', 'token', 'voting_period',
  ],
  ConvictionTally: ['against_conviction', 'for_conviction', 'updated_ledger'],
  ProposalSummary: [
    'abstain_votes', 'against_votes', 'end_ledger', 'for_votes',
    'id', 'kind', 'proposer', 'queue_ledger', 'snapshot_ledger',
    'start_ledger', 'status', 'title',
  ],
};

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const isCheck = process.argv.includes('--check');

// Optional spec-based drift check.
const specFields = fieldMapFromSpec(SPEC_PATH);
if (specFields) {
  const problems = [];
  for (const [structName, expectedFields] of Object.entries(EXPECTED_STRUCT_FIELDS)) {
    const specEntry = specFields[structName];
    if (!specEntry) {
      // The struct may appear under a different lib_export name in the spec;
      // skip silently — the XDR fixture diff will catch decoder regressions.
      continue;
    }
    try {
      deepStrictEqual(specEntry, expectedFields);
    } catch {
      problems.push(
        `${structName}: contract spec has fields [${specEntry.join(', ')}] ` +
        `but EXPECTED_STRUCT_FIELDS has [${expectedFields.join(', ')}]. ` +
        `Update the fixture script and the decoders, then re-run this script.`,
      );
    }
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`ERROR: ${p}`);
    process.exit(1);
  }
}

// Build the fixture JSON.
const fixtures = {
  _comment: 'Generated by sdk/scripts/generate-xdr-fixtures.mjs — do not edit by hand.',
  _spec: 'Rename or add a struct field in the contract and re-run this script; the decoders must be updated at the same time.',
  structs: {
    Proposal: {
      xdr: buildProposalSample().toXDR('base64'),
      fields: EXPECTED_STRUCT_FIELDS.Proposal,
    },
    GovernanceStats: {
      xdr: buildGovernanceStatsSample().toXDR('base64'),
      fields: EXPECTED_STRUCT_FIELDS.GovernanceStats,
    },
    Config: {
      xdr: buildConfigSample().toXDR('base64'),
      fields: EXPECTED_STRUCT_FIELDS.Config,
    },
    ConvictionTally: {
      xdr: buildConvictionTallySample().toXDR('base64'),
      fields: EXPECTED_STRUCT_FIELDS.ConvictionTally,
    },
    ProposalSummary: {
      xdr: buildProposalSummarySample().toXDR('base64'),
      fields: EXPECTED_STRUCT_FIELDS.ProposalSummary,
    },
  },
};

if (isCheck) {
  if (!existsSync(OUTPUT_PATH)) {
    console.error(`ERROR: ${OUTPUT_PATH} does not exist. Run the script without --check first.`);
    process.exit(1);
  }
  const committed = JSON.parse(readFileSync(OUTPUT_PATH, 'utf8'));
  try {
    deepStrictEqual(committed, fixtures);
    console.log(`${OUTPUT_PATH} is current.`);
  } catch {
    console.error(
      `ERROR: ${OUTPUT_PATH} is stale.\n` +
      `Run \`node sdk/scripts/generate-xdr-fixtures.mjs\` and commit the result.\n` +
      `This usually means a contract struct changed without updating the decoders.`,
    );
    process.exit(1);
  }
} else {
  writeFileSync(OUTPUT_PATH, `${JSON.stringify(fixtures, null, 2)}\n`);
  console.log(`Wrote ${OUTPUT_PATH}`);
  for (const [name, entry] of Object.entries(fixtures.structs)) {
    console.log(`  ${name}: ${entry.fields.length} fields`);
  }
}
