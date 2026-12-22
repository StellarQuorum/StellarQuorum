# @quorum/sdk

TypeScript SDK for the Quorum governance protocol on Stellar/Soroban: read
proposals and config through `QuorumClient`, build transactions, sign them
with Freighter, and decode the events both contracts emit.

```bash
npm install @quorum/sdk   # Node.js 20 or newer
```

## Configure and make your first call

```typescript
import { QuorumClient, TESTNET } from '@quorum/sdk';

const client = new QuorumClient({
  ...TESTNET,
  governanceContractId: 'CC...', // deployed governance contract
  tokenContractId: 'CC...',      // deployed QUORUM token contract
});

const proposal = await client.getProposal(1n);
console.log(proposal?.title, proposal?.status);
```

`TESTNET` supplies Stellar testnet's RPC URL and network passphrase.
`tokenContractId` is optional when only governance methods are used.

#### Mainnet

SDF does not run a public mainnet RPC, so `MAINNET` carries only the network
passphrase. Choose a Soroban RPC provider (see the
[Stellar RPC providers list](https://developers.stellar.org/docs/data/apis/rpc/providers))
or run your own [Stellar RPC](https://developers.stellar.org/docs/data/apis/rpc),
and pass its URL:

```typescript
import { QuorumClient, MAINNET } from '@quorum/sdk';

const client = new QuorumClient({
  ...MAINNET,
  rpcUrl: 'https://your-provider.example/soroban',
  governanceContractId: 'CC...',
});
```

A client created without `rpcUrl` throws straight away instead of failing on
every call.

Both module systems are supported — `import` resolves the ESM build,
`require()` the CommonJS build, and TypeScript picks up the matching types.

### Signing with Freighter

The wallet helper lives behind an optional entry point so Node consumers never
load it. It requires the peer dependency:

```bash
npm install @stellar/freighter-api
```

```typescript
import { signWithFreighter, FreighterError, FreighterErrorCode } from '@quorum/sdk/freighter';

const xdr = await client.buildFinalize(sourceAddress, proposalId);
const { signedXdr } = await signWithFreighter(xdr, { networkPassphrase });
```

Every failure is a `FreighterError` with a `code` — `NOT_INSTALLED`,
`LOCKED`, `ACCESS_DENIED`, `SIGNING_REJECTED` or `WALLET_ERROR`.

### Troubleshooting

Common contract error codes (`Error(Contract, #N)`), wallet failures, and RPC issues are documented in the [Troubleshooting Guide](../docs/troubleshooting.md).

### Previewing fees before signing

`estimateFees` re-simulates a built transaction and returns the fee it will pay
at current network pricing, in stroops (1 XLM = 10,000,000 stroops):

```typescript
const xdr = await client.buildFinalize(sourceAddress, proposalId);
const fee = await client.estimateFees(xdr);
showUser(`Network fee: ${Number(fee.totalFee) / 10_000_000} XLM`);

const { signedXdr } = await signWithFreighter(xdr, { networkPassphrase });
```

`totalFee` is `inclusionFee + resourceFee`. The result is an estimate: pricing
can change between the preview and submission.

### Inclusion fee and validity window

Built transactions pay a 100 stroop inclusion fee and expire 30 seconds after
they are built. During surge pricing raise the fee, and give users who review
slowly in their wallet a longer window. Set both for the client, or per call
with an options object where the method takes `source`:

```typescript
const client = new QuorumClient({ ...TESTNET, governanceContractId, inclusionFee: 1000, timeoutSeconds: 300 });

const xdr = await client.buildVote(voter, 7n, 1, { inclusionFee: 5000, timeoutSeconds: 600 });
const finalize = await client.buildFinalize(sourceAddress, proposalId, { inclusionFee: 5000 });
```

`estimateFees` reports the inclusion fee the built transaction declares, so it
reflects these settings.

### Submitting

`submitAndWait(signedXdr)` submits once and polls until the network confirms.
If the RPC answers `TRY_AGAIN_LATER` (the transaction was not accepted, often
during surge pricing), it resubmits with backoff up to `submitRetryAttempts`
times (default 3) and then throws `TransactionRetryLaterError`. A `DUPLICATE`
answer means the transaction was already accepted, so it keeps polling.

### Delegation history

`getDelegationEvents(address)` reads `delegated` events from the governance
contract and, when `tokenContractId` is set, from the token, so direct
`token.delegate()` calls are included. It pages through the RPC cursor, and a
call through the governance facade is counted once. `getDelegationHistory`
returns the same events with the `startLedger` and `endLedger` searched, so a
UI can say how far back history goes.

### Waiting for a status change

`waitForProposalStatus` polls until a proposal reaches a status, for example
after finalizing it. It rejects with `ProposalStatusTimeoutError` when the
status is not reached within `timeoutMs` (default 60 seconds):

```typescript
import { ProposalStatusTimeoutError } from '@quorum/sdk';

await client.submitAndWait(signedFinalizeXdr);
try {
  const queued = await client.waitForProposalStatus(proposalId, 'Queued', { timeoutMs: 120_000 });
} catch (error) {
  if (error instanceof ProposalStatusTimeoutError) console.log(error.lastStatus);
}
```

Both waits accept `signal` to stop early, e.g. when the component that
started them unmounts. They reject with the signal's reason (an `AbortError`)
and make no further RPC calls:

```typescript
const controller = new AbortController();
const wait = client.waitForProposalStatus(proposalId, 'Queued', { signal: controller.signal });
// later, on unmount:
controller.abort();
```

### Events

```typescript
import { decodeEvent, decodeEvents } from '@quorum/sdk';

for (const event of decodeEvents(rpcEvents)) {
  if (event.type === 'vote_cast') console.log(event.proposalId, event.votingPower);
}
```

Covers `proposal_created`, `vote_cast`, `proposal_finalized`,
`proposal_queued`, `proposal_executed`, `action_executed`, `proposal_cancelled`, `proposal_expired`, `transfer`,
`mint`, `burn`, `approve` and `admin_transferred`. Unknown topics decode to
`null` instead of throwing.

### Creating and listing proposals

```typescript
const standardXdr = await client.buildCreateProposal(proposer, 'Upgrade fee', 'Lower fee to 10 bps');

// Co-sponsored proposals require signatures from the proposer and every cosponsor:
const cosponsoredXdr = await client.buildCreateCosponsoredProposal(
  proposer,
  [cosponsorAddress],
  'Ecosystem grant',
  'Fund SDK tooling',
);

const convictionXdr = await client.buildCreateConvictionProposal(
  proposer,
  'Streaming grant',
  'Conviction-weighted proposal',
);

// After signing, submit and get the new proposal id back in one step:
const { signedXdr } = await signWithFreighter(standardXdr, { networkPassphrase });
const { id, txHash } = await client.createProposalAndWait(signedXdr);

// Or decode the return value of any confirmed transaction yourself:
import { decodeReturnValue } from '@quorum/sdk';
const response = await client.submitAndWait(signedXdr);
const proposalId = decodeReturnValue<bigint>(response);

const active = await client.getProposalsByStatus('Active', { limit: 10 });
const cosponsors = await client.getCosponsors(7n);
const conviction = await client.getConviction(7n);
```

## Python read-only bindings

Python services can install the governance query package from source. See
[the Python SDK README](python/README.md) for installation, typed result
shapes, and examples of `get_proposal`, `get_all_proposals`, `get_config`,
and `get_vote`. Write transaction building is outside its scope.

## Method status

The following `QuorumClient` methods are implemented:

- Governance reads: `getProposal`, `getProposalCount`, `getProposals`,
  `getAllProposals`, `getProposalsByStatus`, `getConfig`, `hasVoted`,
  `getVote`, `getLatestLedger`, `getVotingPower`, `getDelegate`, `getDeposit`
  and `getProposerCooldownEnd`
- Token reads: `getBalance`, `getTokenDecimals`, `balance`, `getPastBalance`,
  `allowance`, `totalSupply` and `maxSupply`
- Transaction flow: `buildCreateProposal`, `buildVote`, `buildFinalize`, 
  `buildExecute`, `buildCancel`, `buildDelegate`, `buildUndelegate`,
  `buildTransfer`, `buildApprove`, `buildTransferFrom`, `submitAndWait`,
  `createProposalAndWait`, `waitForProposalStatus` and `estimateFees`
- Admin transaction builders: `buildPause`, `buildUnpause`, `buildSetGuardian`,
  `buildSetProposalDeposit`, `buildSetProposerCooldown`, `buildAllowTarget`,
  `buildDisallowTarget`, `buildTransferAdmin`, `buildAcceptAdmin`,
  `buildCancelAdminTransfer` and `buildUpgrade`

Upgrading from an earlier release? `buildFinalize` and `buildExecute` changed
signature in 0.2.0. See [MIGRATIONS.md](MIGRATIONS.md).

`getVotingPower` reads the token's delegated weight at the proposal snapshot
through `get_past_votes`. `buildDelegate` and `buildUndelegate` build unsigned
governance transactions; the holder must authorize even if a different source
account pays the fee. Self-delegation clears an existing assignment.

### Admin operations

Admin-only methods require the admin's authorization. Each builds and returns
unsigned XDR for the caller to sign with Freighter:

```typescript
const pauseXdr = await client.buildPause(adminAddress);
const setGuardianXdr = await client.buildSetGuardian(adminAddress, newGuardianAddress);
const allowXdr = await client.buildAllowTarget(adminAddress, targetAddress);
const upgradeXdr = await client.buildUpgrade(adminAddress, wasmHash);
```

Available admin builders:
- `buildPause(admin)` and `buildUnpause(admin)` — pause/resume contract operations
- `buildSetGuardian(admin, newGuardian)` — change the veto authority
- `buildSetProposalDeposit(admin, amount)` — update proposal deposit amount
- `buildSetProposerCooldown(admin, ledgers)` — update proposal cooldown period
- `buildAllowTarget(admin, target)` and `buildDisallowTarget(admin, target)` — manage action allowlist
- `buildTransferAdmin(admin, newAdmin)` — initiate admin transfer
- `buildAcceptAdmin(pendingAdmin)` — accept a pending admin transfer
- `buildCancelAdminTransfer(admin)` — cancel a pending transfer
- `buildUpgrade(admin, wasmHash)` — replace the governance contract WASM

### Proposal actions and co-sponsors

The SDK reads the executable calls and co-sponsor addresses stored on a
proposal. Action arguments are returned in contract order as decoded Soroban
values; `isTargetAllowed()` reports whether each target is still permitted.

```typescript
const [actions, cosponsors] = await Promise.all([
  client.getProposalActions(proposalId),
  client.getCosponsors(proposalId),
]);
const allowed = await Promise.all(actions.map(action => client.isTargetAllowed(action.targetContractId)));
```

### Stake reads and boost preview

`getStake(holder)` returns the active amount and its start and unlock ledgers,
or `null` when the holder has no lock. `previewStakeBoost()` uses the token
contract view and accounts for the one-ledger delay before a new stake affects
a snapshot. `buildStake()` and `buildUnstake()` return unsigned XDR as usual.

## Contract errors

`GovernanceError` and `TokenError` mirror the Rust `#[contracterror]` enums;
`parseGovernanceError(error)` maps `Error(Contract, #N)` to a code.

## Optional batch simulations

Set `batchSimulation: true` in `QuorumClientConfig` to coalesce concurrent
proposal reads into JSON-RPC batch HTTP requests. `getProposals()` and
`getAllProposals()` use this path, with the same ordered `Proposal[]` return
value. `simulationBatchSize` is 1..100 (default 50). Caching still applies;
only cache misses are simulated. A singleton uses an individual request.

Batching is opt-in because provider policies differ. The reference Stellar RPC
[configures a jrpc2 HTTP bridge](https://github.com/stellar/stellar-rpc/blob/main/cmd/stellar-rpc/internal/jsonrpc.go),
whose [HTTP handler accepts batch requests](https://pkg.go.dev/github.com/creachadair/jrpc2/jhttp).
The JS Stellar SDK does not expose a batch simulation method, so this SDK
sends an array of `simulateTransaction` requests using native `fetch`.
This combines HTTP requests, not operations inside a transaction: each
simulation still contains exactly one contract invocation.

Providers rejecting batches (HTTP rejection, non-array/invalid responses,
missing/duplicate response IDs, or unsupported JSON-RPC envelopes) are retried
with individual reads. That client stops probing thereafter. Batch responses
are matched by ID, not array order. Contract errors retain individual-read
semantics; timeouts, authentication errors, and exhausted transient retries
surface to the caller. Only read simulations are batched.

After `npm run build`, run `node bench/batch-simulate.bench.mjs` from `sdk/`
to exercise both paths over a local mock HTTP provider. A 50-proposal page
uses 51 HTTP requests individually and 2 with batching (count + batch),
with identical decoded values. The benchmark measures HTTP request counts;
its local elapsed times do not predict public-provider latency.

## Optional read cache

Caching is disabled by default and is local to each client. Enable it with
`cache: { enabled: true, ttlMs: 5_000, methodTtlMs: { getConfig: 60_000 } }`
in `QuorumClientConfig`. TTLs are milliseconds, start after a successful RPC,
and can be set to zero to disable a method. Entries are keyed by method and
arguments; `maxEntries` bounds memory (default 1000). Errors are never cached,
and returned objects can be modified without changing the cached value.

Every single read accepts a final options argument:

```typescript
await client.getProposal(7n, { bypassCache: true }); // fresh, leaves cache alone
await client.getConfig({ invalidateCache: true }); // evict, fetch, and cache
client.invalidateCache('getProposal', 7n);         // evict this proposal
client.invalidateCache('getVote');                // evict every vote
client.invalidateCache();                         // evict everything
```

Proposal-list options also accept `bypassCache` and `invalidateCache`, applied
to the count and every proposal in the window. `hasVoted` shares `getVote`'s
cache. After submitting a write, invalidate the affected reads or bypass the
cache when immediate freshness matters; no write automatically clears it.

## Contributor notes

Run `npm ci`, `npm run build`, and `npm run test:browser` in `sdk/` to
check browser compatibility. CI bundles the emitted ESM entry with esbuild's
browser target, rejects Node built-in imports (including `node:` imports),
and loads the bundle without Node globals such as `Buffer` or `process`.
Dependencies are bundled too, using their browser exports; do not externalize
them or add Node polyfills to hide a failing shared SDK code path.

## Releasing

See [docs/publishing.md](https://github.com/StellarQuorum/StellarQuorum/blob/main/docs/publishing.md)
for the versioning policy and release checklist.

## License

MIT

## Restoring Archived Entries

Soroban ledger entries that remain untouched past their TTL are archived. When a read or transaction builder encounters archived entries during simulation, the SDK throws a `RestoreRequiredError` carrying the RPC `restorePreamble`.

Use `buildRestore(source, err.restorePreamble)` to build a signable `RestoreFootprint` transaction, sign and submit it, and then retry the original call:

```ts
import { RestoreRequiredError } from '@stellarquorum/sdk';

try {
  const xdr = await client.buildVote(voter, proposalId, 1);
} catch (err) {
  if (err instanceof RestoreRequiredError) {
    const restoreXdr = await client.buildRestore(voter, err.restorePreamble);
    // Sign and submit restoreXdr with the user's wallet, then retry buildVote.
  }
}
```
