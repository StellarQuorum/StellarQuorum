import { rpc, Contract, Operation, Transaction, TransactionBuilder, BASE_FEE, nativeToScVal, scValToNative, Address, Account, xdr } from '@stellar/stellar-sdk';
import type { Proposal, ProposalAction, StakeInfo, ConvictionTally, GovernanceConfig, ContractVersions, QuorumClientConfig, VoteSupport, GetProposalsOptions, ProposalStatus, ProposalPhase, TransactionConfirmationOptions, WaitForStatusOptions, FeeEstimate, ReadMethod, ReadOptions, GovernanceStats } from './types.js';
import { ReadCache } from './cache.js';
import { SimulationBatcher, postSimulationBatch } from './batch.js';
import { GovernanceContractError, GOVERNANCE_ERROR_MESSAGES, GovernanceError, governanceErrorFromCode, parseGovernanceError, RpcTimeoutError, TokenContractError, TOKEN_ERROR_MESSAGES, TokenError, TransactionFailedError, contractErrorCode, tokenErrorFromCode } from './errors.js';
import { decodeEvent } from './events.js';
import type { DelegatedEvent, ProposalVetoedEvent, TargetAllowlistUpdatedEvent } from './events.js';
import { getMethodsToInvalidate } from './cache-invalidation.js';

import { Injectable, Logger } from '@nestjs/common';

export type SourceChangeType = 'corrected' | 'removed' | 'backfilled';

export interface SourceEventChange {
  type: SourceChangeType;
  scopeIds: string[];      // opaque ids/time buckets of affected aggregates, NOT event content
}

interface Entry<T> { value: T; computedAt: number; version: number }

export const MAX_STALE_MS = Number(process.env.TRACTION_MAX_STALE_MS ?? 5 * 60_000);

@Injectable()
export class TractionCacheService {
  private readonly logger = new Logger(TractionCacheService.name);
  private readonly store = new Map<string, Entry<unknown>>();   // swap for Redis if you use it
  private readonly versions = new Map<string, number>();

  private versionOf(scopeId: string): number {
    return this.versions.get(scopeId) ?? 0;
  }

  private key(scopeId: string) {
    return `traction:${scopeId}`;
  }

  async getOrCompute<T>(scopeId: string, compute: () => Promise<T>, now = Date.now()): Promise<T> {
    const version = this.versionOf(scopeId);
    const hit = this.store.get(this.key(scopeId)) as Entry<T> | undefined;
    if (hit && hit.version === version && now - hit.computedAt <= MAX_STALE_MS) {
      return hit.value;
    }
    const value = await compute();
    // Only store if no invalidation happened while computing
    if (this.versionOf(scopeId) === version) {
      this.store.set(this.key(scopeId), { value, computedAt: now, version });
    }
    return value;
  }

  /** Call whenever source events are corrected, removed, or backfilled. */
  invalidate(change: SourceEventChange): void {
    for (const id of new Set(change.scopeIds)) {
      this.versions.set(id, this.versionOf(id) + 1);
      this.store.delete(this.key(id));
    }
    // Diagnostics: type and count only, no ids tied to content, no payloads
    this.logger.log(`traction invalidation type=${change.type} scopes=${new Set(change.scopeIds).size}`);
  }
}

/**
 * Source account used for read-only simulation.
 *
 * Simulating a contract call still requires a source account to build the
 * transaction, but a simulation is never signed or submitted, so the all-zero
 * ed25519 account works and means reads need no funded account.
 */
const READ_ONLY_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/**
 * Whether a plain-HTTP RPC URL may be used.
 *
 * The stellar-sdk refuses insecure URLs unless `allowHttp` is set; allow
 * them only for loopback hosts (local nodes, the test mock RPC) so every
 * remote endpoint keeps the SDK's HTTPS requirement.
 */
function allowsInsecureRpc(rpcUrl: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(rpcUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    /^127(\.\d{1,3}){3}$/.test(hostname)
  );
}

/**
 * Default page size for paginated proposal listing (issue #118).
 *
 * Matches the recommendation in `docs/proposal-list-performance.md`: 50 cards
 * is one screenful, ~200 KiB per page at 4 KiB/proposal stays under public
 * RPC response caps, with diminishing returns above 50.
 */
export const DEFAULT_PAGE_SIZE = 50;
const MAX_PROPOSALS_PER_CALL = 100;
const MAX_STATUS_SCAN_PAGES = 20;
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_READ_RETRY_ATTEMPTS = 2;
export const DEFAULT_RETRY_BASE_DELAY_MS = 100;
export const DEFAULT_RETRY_JITTER_MS = 50;
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_CONFIRMATION_TIMEOUT_MS = 60_000;
export const DEFAULT_TIMEOUT_SECONDS = 30;
export const DEFAULT_SUBMIT_RETRY_ATTEMPTS = 3;
/** Most `getEvents` pages read by one delegation history call. */
export const MAX_DELEGATION_EVENT_PAGES = 50;

/** SDK 0.2.x is built against the 0.1.x governance and token ABIs. */
export const SUPPORTED_CONTRACT_VERSION_RANGE = '>=0.1.0 <0.2.0';

function isSupportedContractVersion(version: string): boolean {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/u.exec(version);
  if (!match) return false;
  const [, major, minor] = match;
  return Number(major) === 0 && Number(minor) === 1;
}

// ─── Typed governance errors (issue #115) ────────────────────────────────────
// The contract surfaces failures as `GovernanceError` codes; a simulation
// failure string looks like `... Error(Contract, #12) ...`. These map the
// timelock / status paths to typed errors so callers can branch on them
// instead of parsing strings.

export class ProposalNotFoundError extends Error {
  readonly code = GovernanceError.ProposalNotFound;

  constructor(proposalId?: bigint | string, message?: string) {
    super(message ?? `Proposal not found${proposalId !== undefined ? `: ${String(proposalId)}` : ''}`);
    this.name = 'ProposalNotFoundError';
  }
}

export class VotingNotActiveError extends Error {
  readonly code = GovernanceError.VotingNotActive;

  constructor(message = 'Voting window is still open; proposal cannot be finalized yet') {
    super(message);
    this.name = 'VotingNotActiveError';
  }
}

export class ProposalNotPassedError extends Error {
  readonly code = GovernanceError.ProposalNotPassed;

  constructor(message = 'Proposal is not queued and cannot be executed') {
    super(message);
    this.name = 'ProposalNotPassedError';
  }
}

export class TimelockNotExpiredError extends Error {
  readonly code = GovernanceError.TimelockNotExpired;

  constructor(message = 'Timelock has not expired; proposal cannot be executed yet') {
    super(message);
    this.name = 'TimelockNotExpiredError';
  }
}

export class UnauthorizedError extends Error {
  readonly code = GovernanceError.Unauthorized;

  constructor(message = 'Caller is not authorized for this action') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

/**
 * `waitForProposalStatus` stopped polling before the proposal reached the
 * target status (issue #274). `lastStatus` is the status seen on the final poll.
 */
export class ProposalStatusTimeoutError extends Error {
  readonly proposalId: bigint;
  readonly targetStatus: ProposalStatus;
  readonly lastStatus: ProposalStatus;

  constructor(proposalId: bigint, targetStatus: ProposalStatus, lastStatus: ProposalStatus, timeoutMs: number) {
    super(`Proposal ${String(proposalId)} did not reach ${targetStatus} within ${timeoutMs}ms (last status: ${lastStatus})`);
    this.name = 'ProposalStatusTimeoutError';
    this.proposalId = proposalId;
    this.targetStatus = targetStatus;
    this.lastStatus = lastStatus;
  }
}

function simulationErrorMessage(raw: unknown): string {
  if (raw instanceof Error) return raw.message;
  if (typeof raw === 'object' && raw !== null && 'error' in raw) {
    const value = (raw as { error?: unknown }).error;
    if (typeof value === 'string') return value;
  }
  return String(raw);
}

function contractAddressFromXdr(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return Address.fromScAddress(xdr.ScAddress.fromXDR(value, 'base64')).toString();
  } catch {
    return undefined;
  }
}

function contractAddressFromEvent(event: unknown): string | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const anyEvent = event as { contractId?: unknown; contract?: unknown };
  const contractId = anyEvent.contractId;
  if (typeof contractId === 'string') return contractId;
  if (contractId && typeof (contractId as { toString?: unknown }).toString === 'function') {
    const asString = (contractId as { toString: () => string }).toString();
    if (asString.startsWith('C')) return asString;
  }
  if (contractId && typeof (contractId as { address?: unknown }).address === 'function') {
    try {
      return ((contractId as { address: () => string }).address());
    } catch {
      // ignore
    }
  }
  const parsed = contractAddressFromXdr(contractId);
  if (parsed) return parsed;
  if (typeof anyEvent.contract === 'string') return anyEvent.contract;
  return undefined;
}

function simulationContractAddress(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const candidate = raw as { error?: unknown; events?: unknown; result?: { events?: unknown } };
  const events = Array.isArray(candidate.events)
    ? candidate.events
    : Array.isArray(candidate.result?.events)
      ? candidate.result?.events
      : [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const addr = contractAddressFromEvent(events[i]);
    if (addr) return addr;
  }
  return undefined;
}

export function mapSimulationError(
  method: string,
  raw: unknown,
  context?: { governanceContractId?: string; tokenContractId?: string; calledContractId?: string },
): Error {
  const message = simulationErrorMessage(raw);
  const code = contractErrorCode(message);
  const source = simulationContractAddress(raw);
  const governanceId = context?.governanceContractId;
  const tokenId = context?.tokenContractId;
  const calledId = context?.calledContractId;

  const governanceCode = code !== undefined ? governanceErrorFromCode(code) : undefined;
  const tokenCode = code !== undefined ? tokenErrorFromCode(code) : undefined;

  const fromToken = source !== undefined && tokenId !== undefined && source === tokenId;
  const fromGovernance = source !== undefined && governanceId !== undefined && source === governanceId;
  const calledToken = calledId !== undefined && tokenId !== undefined && calledId === tokenId;
  const calledGovernance = calledId !== undefined && governanceId !== undefined && calledId === governanceId;

  if (fromToken && tokenCode !== undefined) {
    return new TokenContractError(tokenCode, `Simulation of ${method} failed: ${TOKEN_ERROR_MESSAGES[tokenCode]} (${message})`);
  }
  if (fromGovernance && governanceCode !== undefined) {
    return mapGovernanceCodeToError(method, governanceCode, message);
  }
  if (fromToken && tokenCode === undefined) {
    return new Error(`Simulation of ${method} failed: ${message}`);
  }
  if (fromGovernance && governanceCode === undefined) {
    return new Error(`Simulation of ${method} failed: ${message}`);
  }
  if (tokenCode !== undefined && governanceCode === undefined) {
    return new TokenContractError(tokenCode, `Simulation of ${method} failed: ${TOKEN_ERROR_MESSAGES[tokenCode]} (${message})`);
  }
  if (governanceCode !== undefined && tokenCode === undefined) {
    return mapGovernanceCodeToError(method, governanceCode, message);
  }
  if (tokenCode !== undefined && governanceCode !== undefined) {
    if (calledToken && !calledGovernance) {
      return new TokenContractError(tokenCode, `Simulation of ${method} failed: ${TOKEN_ERROR_MESSAGES[tokenCode]} (${message})`);
    }
    if (calledGovernance && !calledToken) {
      // Ambiguous numeric code surfaced through a governance call with no
      // source-contract evidence (e.g. token failure during cross-contract
      // invocation). Do not misreport it as a governance error.
      return new Error(`Simulation of ${method} failed: ${message}`);
    }
    if (governanceId && tokenId && governanceId === tokenId) {
      return mapGovernanceCodeToError(method, governanceCode, message);
    }
    return new Error(`Simulation of ${method} failed: ${message}`);
  }
  return new Error(`Simulation of ${method} failed: ${message}`);
}

function mapGovernanceCodeToError(method: string, governanceCode: GovernanceError, message: string): Error {
  const detail = `Simulation of ${method} failed: ${GOVERNANCE_ERROR_MESSAGES[governanceCode]} (${message})`;
  switch (governanceCode) {
    case GovernanceError.ProposalNotFound: return new ProposalNotFoundError(undefined, detail);
    case GovernanceError.VotingNotActive: return new VotingNotActiveError(detail);
    case GovernanceError.ProposalNotPassed: return new ProposalNotPassedError(detail);
    case GovernanceError.TimelockNotExpired: return new TimelockNotExpiredError(detail);
    case GovernanceError.Unauthorized: return new UnauthorizedError(detail);
    default: return new GovernanceContractError(governanceCode, detail);
  }
}

export function mapGovernanceSimulationError(method: string, raw: unknown): Error {
  return mapSimulationError(method, raw);
}

export class QuorumClient {
  private server: rpc.Server;
  private governance: Contract;
  private token: Contract | null;
  private config: QuorumClientConfig;
  private readonly cache: ReadCache;
  private readonly batcher?: SimulationBatcher;
  private getProposalsSupported: boolean | undefined;

  constructor(config: QuorumClientConfig) {
    if (!config.rpcUrl) {
      throw new Error(
        'QuorumClient needs an rpcUrl. TESTNET includes one; for mainnet, choose a Soroban RPC provider and pass its URL as rpcUrl (SDF does not run a public mainnet RPC).',
      );
    }
    this.config = config;
    this.cache = new ReadCache(config.cache);
    if (config.batchSimulation) {
      this.batcher = new SimulationBatcher(
        transactions => this.read('batch simulate', () => postSimulationBatch(
          config.rpcUrl, transactions, config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        )),
        config.simulationBatchSize ?? DEFAULT_PAGE_SIZE,
      );
    }
    this.server = new rpc.Server(config.rpcUrl, {
      allowHttp: allowsInsecureRpc(config.rpcUrl),
      timeout: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    });
    this.governance = new Contract(config.governanceContractId);
    // tokenContractId is required by the config type but older callers
    // (e.g. bench RPC mode) only pass a governance id — stay usable and fail
    // with a clear message only when a token method is actually used.
    this.token = config.tokenContractId ? new Contract(config.tokenContractId) : null;
  }

  // ─── Read ────────────────────────────────────────────────────────────────

  /** Evict all reads, one method, or one method + arguments. */
  invalidateCache(method?: ReadMethod, ...args: unknown[]): void {
    this.cache.invalidate(method, args.length ? args : undefined);
  }

  /** A proposal by id, or `null` if the contract reports ProposalNotFound. */
  async getProposal(id: bigint, options?: ReadOptions): Promise<Proposal | null> {
    return this.cache.read('getProposal', [id], options, async () => {
      try {
        const raw = await this.simulate<RawProposal>('get_proposal', nativeToScVal(id, { type: 'u64' }));
        return decodeProposal(raw);
      } catch (error) {
        if (parseGovernanceError(error) === GovernanceError.ProposalNotFound) return null;
        throw error;
      }
    });
  }

  /**
   * Returns the on-chain veto event for a vetoed proposal, including its
   * guardian and required reason. The event is searched only over that
   * proposal's timelock window, using Soroban RPC's event filters.
   */
  async getProposalVeto(id: bigint): Promise<ProposalVetoedEvent | null> {
    const raw = await this.simulate<{ guardian: string; reason: string } | null>(
      'get_veto',
      nativeToScVal(id, { type: 'u64' }),
    );
    if (raw?.guardian && raw.reason !== undefined) {
      return { type: 'proposal_vetoed', id, guardian: raw.guardian, reason: raw.reason };
    }
    return this.getProposalVetoEvent(id);
  }

  async getProposalVetoEvent(id: bigint): Promise<ProposalVetoedEvent | null> {
    const proposal = await this.getProposal(id);
    if (!proposal || proposal.status !== 'Vetoed' || proposal.queueLedger === 0) return null;

    const startLedger = Math.max(1, proposal.queueLedger - proposal.timelockPeriod);
    const endLedger = proposal.queueLedger - 1;
    if (startLedger > endLedger) return null;

    const topic = nativeToScVal('proposal_vetoed', { type: 'symbol' }).toXDR('base64');
    const proposalTopic = nativeToScVal(id, { type: 'u64' }).toXDR('base64');
    const response = await this.read('getProposalVetoEvent', () => this.server.getEvents({
      startLedger,
      endLedger,
      limit: 100,
      filters: [{
        type: 'contract',
        contractIds: [this.config.governanceContractId],
        topics: [[topic, proposalTopic]],
      }],
    }));

    for (const event of response.events) {
      const decoded = decodeEvent(event);
      if (decoded?.type === 'proposal_vetoed' && decoded.id === id) return decoded;
    }
    return null;
  }

  /** Recent on-chain delegation changes for an address (Soroban's retained event window). */
  async getDelegationEvents(address: string): Promise<Array<DelegatedEvent & { ledger: number }>> {
    return (await this.getDelegationHistory(address)).events;
  }

  /**
   * Delegation changes for an address, with the ledger window searched (#596).
   *
   * Reads `delegated` events from the governance contract and from the token,
   * since holders may call `token.delegate()` directly. A call through the
   * governance facade emits from both, so the pair is counted once. Pages
   * through the RPC cursor until the window ends.
   */
  async getDelegationHistory(address: string): Promise<DelegationHistory<DelegatedEvent & { ledger: number }>> {
    const latestLedger = await this.getLatestLedger();
    const startLedger = Math.max(1, latestLedger - 120_960);
    const topic = nativeToScVal('delegated', { type: 'symbol' }).toXDR('base64');
    const delegatorTopic = new Address(address).toScVal().toXDR('base64');
    const contractIds = [this.config.governanceContractId];
    if (this.config.tokenContractId) contractIds.push(this.config.tokenContractId);
    const filters: rpc.Api.EventFilter[] = [{ type: 'contract', contractIds, topics: [[topic, delegatorTopic]] }];
    const limit = 1000;

    const events: Array<DelegatedEvent & { ledger: number }> = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_DELEGATION_EVENT_PAGES; page++) {
      const request: rpc.Server.GetEventsRequest = cursor
        ? { cursor, limit, filters }
        : { startLedger, endLedger: latestLedger, limit, filters };
      const response = await this.read('getDelegationEvents', () => this.server.getEvents(request));
      for (const event of response.events) {
        if (Number(event.ledger) > latestLedger) continue;
        const decoded = decodeEvent(event);
        if (decoded?.type !== 'delegated' || decoded.delegator !== address) continue;
        const key = `${event.txHash ?? event.id}:${decoded.delegator}:${decoded.delegatee}`;
        if (seen.has(key)) continue;
        seen.add(key);
        events.push({ ...decoded, ledger: Number(event.ledger) });
      }
      const last = response.events[response.events.length - 1];
      if (response.events.length < limit || !response.cursor || (last && Number(last.ledger) >= latestLedger)) break;
      cursor = response.cursor;
    }
    return { events: events.sort((a, b) => b.ledger - a.ledger), startLedger, endLedger: latestLedger };
  }

  /** Recent target allowlist updates retained by RPC. */
  async getTargetAllowlistEvents(): Promise<TargetAllowlistUpdatedEvent[]> {
    const latest = await this.getLatestLedger();
    const topic = nativeToScVal('target_allowlist_updated', { type: 'symbol' }).toXDR('base64');
    const response = await this.read('getTargetAllowlistEvents', () => this.server.getEvents({
      startLedger: Math.max(1, latest - 120_960), endLedger: latest, limit: 1000,
      filters: [{ type: 'contract', contractIds: [this.config.governanceContractId], topics: [[topic]] }],
    }));
    return response.events.map(decodeEvent).filter((event): event is TargetAllowlistUpdatedEvent => event?.type === 'target_allowlist_updated');
  }

  async getProposalCount(options?: ReadOptions): Promise<bigint> {
    return this.cache.read('getProposalCount', [], options, async () =>
      BigInt(await this.simulate<bigint | number>('get_proposal_count')));
  }

  async getDeposit(proposalId: bigint, options?: ReadOptions): Promise<bigint | null> {
    return this.cache.read('getDeposit', [proposalId], options, async () => {
      const raw = await this.simulate<bigint | number | null>('get_deposit',
        nativeToScVal(proposalId, { type: 'u64' }));
      return raw == null ? null : BigInt(raw);
    });
  }

  async getProposerCooldownEnd(proposer: string, options?: ReadOptions): Promise<number> {
    return this.cache.read('getProposerCooldownEnd', [proposer], options, async () =>
      Number(await this.simulate<number | bigint>('get_proposer_cooldown_end',
        new Address(proposer).toScVal())));
  }

  /** Actions executed by a proposal, in on-chain order. */
  async getProposalActions(id: bigint, options?: ReadOptions): Promise<ProposalAction[]> {
    return this.cache.read('getProposalActions', [id], options, async () => {
      const raw = await this.simulate<Array<{ target: string; function: string; args: unknown[] }>>(
        'get_proposal_actions', nativeToScVal(id, { type: 'u64' }),
      );
      return raw.map(action => ({
        targetContractId: action.target,
        functionName: action.function,
        args: action.args,
      }));
    });
  }

  /** Whether a proposal action target is currently permitted by governance. */
  async isTargetAllowed(target: string, options?: ReadOptions): Promise<boolean> {
    return this.cache.read('isTargetAllowed', [target], options, async () =>
      this.simulate<boolean>('is_target_allowed', new Address(target).toScVal()),
    );
  }

  async getLatestLedger(options?: ReadOptions): Promise<number> {
    return this.cache.read('getLatestLedger', [], options, async () =>
      (await this.read('getLatestLedger', () => this.server.getLatestLedger())).sequence);
  }

  async getVotingPower(voter: string, snapshotLedger: number, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('getVotingPower', [voter, snapshotLedger], options, async () => {
      const token = await this.tokenContract(options);
      return BigInt(await this.simulateOn<bigint | number>(token, 'get_past_votes', new Address(voter).toScVal(), nativeToScVal(snapshotLedger, { type: 'u32' })));
    });
  }

  /** Current representative, including delegations made directly on the token. */
  async getDelegate(holder: string, options?: ReadOptions): Promise<string> {
    return this.cache.read('getDelegate', [holder], options, () =>
      this.simulate<string>('get_delegate', new Address(holder).toScVal()),
    );
  }

  /** Effective delegated voting power at a historical ledger. */
  async getPastVotes(holder: string, ledger: number, options?: ReadOptions): Promise<bigint> {
    if (!Number.isInteger(ledger) || ledger < 0 || ledger > 0xffff_ffff) {
      throw new RangeError('ledger must be a non-negative u32');
    }
    return this.cache.read('getPastVotes', [holder, ledger], options, async () =>
      BigInt(await this.simulate<bigint | number>(
        'get_past_votes', new Address(holder).toScVal(), nativeToScVal(ledger, { type: 'u32' }),
      )),
    );
  }

  async getBalance(voter: string, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('getBalance', [voter], options, async () => {
      const token = await this.tokenContract(options);
      return BigInt(await this.simulateOn<bigint | number>(token, 'balance', new Address(voter).toScVal()));
    });
  }

  async getTokenDecimals(options?: ReadOptions): Promise<number> {
    return this.cache.read('getTokenDecimals', [], options, async () => {
      const token = await this.tokenContract(options);
      return this.simulateOn<number>(token, 'decimals');
    });
  }

  /** Ledgers of checkpoint history retained by the token for snapshot reads. */
  async getCheckpointRetention(options?: ReadOptions): Promise<number> {
    return this.cache.read('getCheckpointRetention', [], options, async () => {
      const token = await this.tokenContract(options);
      return this.simulateOn<number>(token, 'checkpoint_retention');
    });
  }

  async getConfig(options?: ReadOptions): Promise<GovernanceConfig> {
    return this.cache.read('getConfig', [], options, async () => {
      const raw = await this.simulate<RawConfig>('get_config');
      return {
        token: raw.token,
        quorumBps: raw.quorum_bps,
        votingPeriod: raw.voting_period,
        timelockPeriod: raw.timelock_period,
        proposalThreshold: raw.proposal_threshold,
        admin: raw.admin,
        guardian: raw.guardian ?? '',
        executionGracePeriod: raw.execution_grace_period ?? 0,
        paused: raw.paused ?? false,
        proposalDeposit: raw.proposal_deposit ?? BigInt(0),
        proposerCooldown: raw.proposer_cooldown ?? 0,
      };
    });
  }

  /**
   * Reads both deployed contract versions and warns when either falls outside
   * the ABI range supported by this SDK release. Call during application
   * startup so a contract/SDK mismatch is visible before users submit a call.
   */
  async getContractVersions(): Promise<ContractVersions> {
    const [governance, config] = await Promise.all([
      this.simulate<string>('version'),
      this.getConfig({ bypassCache: true }),
    ]);
    const token = await this.simulateOn<string>(new Contract(config.token), 'version');
    const versions = { governance, token };
    for (const [contract, version] of Object.entries(versions)) {
      if (!isSupportedContractVersion(version)) {
        console.warn(
          `Quorum SDK supports contract versions ${SUPPORTED_CONTRACT_VERSION_RANGE}; ` +
          `${contract} contract reports ${version}. Upgrade the SDK or deploy a supported contract version.`,
        );
      }
    }
    return versions;
  }

  async hasVoted(proposalId: bigint, voter: string, options?: ReadOptions): Promise<boolean> {
    // has_voted and get_vote read the same storage entry, so one round trip
    // answers both questions.
    return (await this.getVote(proposalId, voter, options)) !== null;
  }

  /**
   * The choice a voter recorded on a proposal, or `null` if they have not
   * voted.
   *
   * @param proposalId Proposal to look up.
   * @param voter Stellar address of the voter.
   * @returns `0` Against, `1` For, `2` Abstain, or `null`.
   */
  async getVote(proposalId: bigint, voter: string, options?: ReadOptions): Promise<VoteSupport | null> {
    return this.cache.read('getVote', [proposalId, voter], options, async () => {
      const support = await this.simulate<number | null | undefined>(
        'get_vote',
        nativeToScVal(proposalId, { type: 'u64' }),
        new Address(voter).toScVal(),
      );
      // The contract returns Option<u32>; None decodes to null/undefined.
      return support === null || support === undefined ? null : (support as VoteSupport);
    });
  }

  /**
   * Returns the voting weight counted for `voter` on `proposalId`, or `null`
   * if `voter` has not voted on the proposal (issue #603).
   */
  async getVoteWeight(proposalId: bigint, voter: string, options?: ReadOptions): Promise<bigint | null> {
    return this.cache.read('getVoteWeight', [proposalId, voter], options, async () => {
      const weight = await this.simulate<bigint | null | undefined>(
        'get_vote_weight',
        nativeToScVal(proposalId, { type: 'u64' }),
        new Address(voter).toScVal(),
      );
      return weight === null || weight === undefined ? null : BigInt(weight);
    });
  }

  /**
   * Fetches a page of lightweight proposal summaries (omitting 10 KB
   * descriptions) from `get_proposal_summaries(start, limit)` (issue #603).
   */
  async getProposalSummaries(
    params: { offset: number; limit: number },
    options?: ReadOptions,
  ): Promise<ProposalSummary[]> {
    return this.cache.read(
      'getProposalSummaries',
      [params.offset, params.limit],
      options,
      async () => {
        const raw = await this.simulate<RawProposalSummary[]>(
          'get_proposal_summaries',
          nativeToScVal(BigInt(params.offset), { type: 'u64' }),
          nativeToScVal(params.limit, { type: 'u32' }),
        );
        return (raw ?? []).map(decodeProposalSummary);
      },
    );
  }

  /**
   * Lists proposals matching `status` (issue #462).
   *
   * When `options.limit` is provided, pages through proposals until `limit`
   * matching proposals are found or all proposals are exhausted (capped at
   * `MAX_STATUS_SCAN_PAGES` pages).
   */
  async getProposalsByStatus(status: Proposal['status'], options?: GetProposalsOptions): Promise<Proposal[]> {
    const limit = options?.limit;
    if (limit === undefined) {
      const all = await this.getAllProposals(options);
      return all.filter(p => p.status === status);
    }
    if (!Number.isInteger(limit) || limit < 0) {
      throw new Error(`Invalid limit ${String(limit)}: must be a non-negative integer`);
    }
    if (limit === 0) return [];

    let cursorOffset = options?.offset ?? 0;
    const matches: Proposal[] = [];
    for (let pageIndex = 0; pageIndex < MAX_STATUS_SCAN_PAGES; pageIndex += 1) {
      const page = await this.fetchProposalWindow(cursorOffset, MAX_PROPOSALS_PER_CALL, options);
      for (const proposal of page) {
        if (proposal.status === status) {
          matches.push(proposal);
          if (matches.length >= limit) {
            return matches.slice(0, limit);
          }
        }
      }
      if (page.length < MAX_PROPOSALS_PER_CALL) break;
      cursorOffset += page.length;
    }
    return matches;
  }

  /**
   * Paginated proposal listing (issue #118).
   *
   * Fetches only the requested window instead of the whole list. Defaults to
   * the first `DEFAULT_PAGE_SIZE` proposals.
   *
   * Uses the contract's single-call `get_proposals(start, limit)` view (up to
   * 100 proposals per call), so a page costs `ceil(limit / 100)` simulations.
   * Only against an older deployment without that view does it fall back to
   * `getProposalCount()` plus one `getProposal()` per id in the window.
   *
   * @param options.limit max proposals to return (default {@link DEFAULT_PAGE_SIZE}).
   * @param options.offset number of oldest proposals to skip (default 0).
   */
  async getProposals(options?: GetProposalsOptions): Promise<Proposal[]> {
    const limit = options?.limit ?? DEFAULT_PAGE_SIZE;
    const offset = options?.offset ?? 0;
    return this.fetchProposalWindow(offset, limit, options);
  }

  /**
   * All proposals, or a single window when `limit`/`offset` are given
   * (issue #118).
   *
   * Without options this keeps the historical behaviour (fetch everything).
   * Pass `{ limit, offset }` to fetch one page: proposal ids are 1-based, so
   * `offset: 0, limit: 50` returns ids 1..50.
   */
  async getAllProposals(options?: GetProposalsOptions): Promise<Proposal[]> {
    return this.fetchProposalWindow(options?.offset ?? 0, options?.limit, options);
  }

  private async fetchProposalWindow(offset: number, limit: number | undefined, options?: ReadOptions): Promise<Proposal[]> {
    if (!Number.isInteger(offset) || offset < 0) {
      throw new Error(`Invalid offset ${String(offset)}: must be a non-negative integer`);
    }
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
      throw new Error(`Invalid limit ${String(limit)}: must be a non-negative integer`);
    }
    if (limit === 0) {
      return [];
    }

    // Issue #450: prefer the contract's single-call `get_proposals(start, limit)`
    // view (1-based start, max 100 per call), falling back to per-id reads only
    // for older deployments without `get_proposals`.
    if (this.getProposalsSupported !== false) {
      try {
        const results: Proposal[] = [];
        let nextStart = offset + 1;
        while (limit === undefined || results.length < limit) {
          const remaining = limit === undefined ? MAX_PROPOSALS_PER_CALL : limit - results.length;
          const chunkLimit = Math.min(MAX_PROPOSALS_PER_CALL, remaining);
          const raw = await this.simulate<RawProposal[]>(
            'get_proposals',
            nativeToScVal(BigInt(nextStart), { type: 'u64' }),
            nativeToScVal(chunkLimit, { type: 'u32' }),
          );
          const decoded = raw.map(decodeProposal);
            this.getProposalsSupported = true;
          results.push(...decoded);
          if (decoded.length < chunkLimit) break;
          nextStart += chunkLimit;
        }
        return results;
      } catch (error) {
        if (isMissingFunctionError(error)) {
          this.getProposalsSupported = false;
        } else {
          throw error;
        }
      }
    }

    const count = await this.getProposalCount(options);
    const total = Number(count);
    if (offset >= total) {
      return [];
    }
    const end = limit === undefined ? total : Math.min(total, offset + limit);
    const ids: bigint[] = [];
    // Proposal ids are 1-based; offset 0 → id 1.
    for (let id = offset + 1; id <= end; id += 1) {
      ids.push(BigInt(id));
    }
    const proposals = await Promise.all(ids.map(id => this.getProposal(id, options)));
    return proposals.filter(Boolean) as Proposal[];
  }

  /**
   * Every proposal created by `proposer`, oldest first.
   *
   * Proposals missing from storage are skipped on-chain.
   *
   * @param proposer Stellar address of the proposer.
   */
  async getProposalsByProposer(proposer: string, options?: GetProposalsOptions): Promise<Proposal[]> {
    const offset = options?.offset ?? 0;
    const limit = options?.limit ?? 100;
    return this.cache.read('getProposalsByProposer', [proposer, offset, limit], options, async () => {
      const raw = await this.simulate<RawProposal[]>('get_proposals_by_proposer',
        new Address(proposer).toScVal(),
        offset === 0 ? xdr.ScVal.scvVoid() : nativeToScVal(offset, { type: 'u64' }),
        limit === 100 ? xdr.ScVal.scvVoid() : nativeToScVal(limit, { type: 'u32' }),
      );
      return raw.map(decodeProposal);
    });
  }

  /**
   * Returns the co-sponsor addresses for `proposalId` (issue #451).
   *
   * @param proposalId Proposal id.
   * @example
   * const cosponsors = await client.getCosponsors(7n);
   */
  async getCosponsors(proposalId: bigint, options?: ReadOptions): Promise<string[]> {
    return this.cache.read('getCosponsors', [proposalId], options, async () => {
      const raw = await this.simulate<string[]>('get_cosponsors', nativeToScVal(proposalId, { type: 'u64' }));
      return raw ?? [];
    });
  }

  /**
   * Returns the decayed conviction tally for `proposalId`, or `null` for a
   * standard (non-conviction) proposal (issue #451).
   *
   * @param proposalId Proposal id.
   * @example
   * const conviction = await client.getConviction(7n);
   * if (conviction) console.log(conviction.forConviction, conviction.againstConviction);
   */
  async getConviction(proposalId: bigint, options?: ReadOptions): Promise<ConvictionTally | null> {
    return this.cache.read('getConviction', [proposalId], options, async () => {
      const raw = await this.simulate<RawConvictionTally | null | undefined>(
        'get_conviction',
        nativeToScVal(proposalId, { type: 'u64' }),
      );
      return raw ? decodeConvictionTally(raw) : null;
    });
  }

  // ─── Token reads (issue #117) ────────────────────────────────────────────
  // All reads go through the same `simulateTransaction` path as governance
  // reads — nothing is signed or submitted, so they cost no fee.

  private requireToken(): Contract {
    if (!this.token) {
      throw new Error('tokenContractId is not configured; cannot call token methods');
    }
    return this.token;
  }

  /**
   * Live QUORUM balance of `owner`.
   */
  async balance(owner: string, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('balance', [owner], options, () => this.simulateToken<bigint>(
      'balance',
      new Address(owner).toScVal(),
    ));
  }

  /**
   * Raw balance of `owner` as of the end of `ledger`, excluding delegation.
   * Use `getVotingPower` for the effective weight at a proposal snapshot.
   */
  async getPastBalance(owner: string, ledger: number, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('getPastBalance', [owner, ledger], options, () => this.simulateToken<bigint>(
      'get_past_balance',
      new Address(owner).toScVal(),
      nativeToScVal(ledger, { type: 'u32' }),
    ));
  }

  /**
   * Amount `spender` may still draw from `owner` (0 once expired).
   */
  async allowance(owner: string, spender: string, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('allowance', [owner, spender], options, () => this.simulateToken<bigint>(
      'allowance',
      new Address(owner).toScVal(),
      new Address(spender).toScVal(),
    ));
  }

  /**
   * Total QUORUM supply.
   */
  async totalSupply(options?: ReadOptions): Promise<bigint> {
    return this.cache.read('totalSupply', [], options, () => this.simulateToken<bigint>('total_supply'));
  }

  async maxSupply(options?: ReadOptions): Promise<bigint> {
    return this.cache.read('maxSupply', [], options, () => this.simulateToken<bigint>('max_supply'));
  }

  /**
   * Total voting supply (`total_supply + total_stake_boost`) from the token
   * contract's `total_voting_supply()` view (issue #604).
   */
  async totalVotingSupply(options?: ReadOptions): Promise<bigint> {
    return this.cache.read('totalVotingSupply', [], options, () =>
      this.simulateToken<bigint>('total_voting_supply'),
    );
  }

  /**
   * Total QUORUM supply as of the end of `ledger`.
   *
   * Supply checkpoints are pruned like balance checkpoints: entries older than
   * the token's retention window (60 days of ledgers) are dropped, keeping the
   * newest pruned entry, and the history is capped at 50,000 entries. A ledger
   * older than the oldest kept checkpoint therefore reads that checkpoint's
   * value, which may not be the supply at that ledger. Read quorum figures for
   * a proposal while it is recent, or from the proposal's stored
   * `quorumRequired`. Returns 0 for a ledger before the token was initialized.
   */
  async getPastTotalSupply(ledger: number, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('getPastTotalSupply', [ledger], options, () => this.simulateToken<bigint>(
      'get_past_total_supply',
      nativeToScVal(ledger, { type: 'u32' }),
    ));
  }

  // ─── Internals ───────────────────────────────────────────────────────────

  /**
   * The token contract, resolved on first use.
   *
   * `tokenContractId` is the deployment-time hint. When it is absent the
   * governance config is the authority, so a caller that only knows the
   * governance contract still gets correct balances.
   */
  private async tokenContract(options?: ReadOptions): Promise<Contract> {
    if (this.config.tokenContractId) {
      return new Contract(this.config.tokenContractId);
    }
    const { token } = await this.getConfig(options);
    return new Contract(token);
  }

  /**
   * Calls a read-only contract method through `simulateTransaction` and decodes
   * the return value.
   *
   * Nothing is signed or submitted, so this costs no fee and needs no funded
   * account.
   */
  private async simulate<T>(method: string, ...args: xdr.ScVal[]): Promise<T> {
    return this.simulateOn<T>(this.governance, method, ...args);
  }

  private async simulateToken<T>(method: string, ...args: xdr.ScVal[]): Promise<T> {
    try {
      return await this.simulateOn<T>(this.requireToken(), method, ...args);
    } catch (error) {
      throw mapTokenSimulationError(method, error);
    }
  }

  private async simulateOn<T>(contract: Contract, method: string, ...args: xdr.ScVal[]): Promise<T> {
    return this.simulateWith<T>(contract, method, ...args);
  }

  private async simulateWith<T>(contract: Contract, method: string, ...args: xdr.ScVal[]): Promise<T> {
    const source = new Account(READ_ONLY_SOURCE, '0');
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: this.config.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const request = async (): Promise<T> => {
      const simulation = await this.read(`simulate:${method}`, () => this.server.simulateTransaction(tx));
      if (rpc.Api.isSimulationError(simulation)) {
        throw mapSimulationError(method, simulation, {
          governanceContractId: this.config.governanceContractId,
          tokenContractId: this.token?.contractId() ?? this.config.tokenContractId,
          calledContractId: contract.contractId(),
        });
      }
      if (rpc.Api.isSimulationRestore(simulation)) {
        throw new RestoreRequiredError(method, simulation.restorePreamble);
      }
      if (!simulation.result) {
        throw new Error(`Simulation of ${method} returned no result`);
      }
      return scValToNative(simulation.result.retval) as T;
    };
    if (this.batcher && contract === this.governance && method === 'get_proposal') {
      return this.batcher.enqueue(tx.toXDR(), request);
    }
    return request();
  }

  private async read<T>(operation: string, request: () => Promise<T>): Promise<T> {
    const attempts = (this.config.readRetryAttempts ?? DEFAULT_READ_RETRY_ATTEMPTS) + 1;
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await this.withTimeout(operation, request());
      } catch (error) {
        lastError = isTimeoutError(error)
          ? new RpcTimeoutError(operation, this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS)
          : error;
        if (lastError instanceof RpcTimeoutError || !isTransientRpcError(error) || attempt === attempts - 1) throw lastError;
        const base = this.config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
        const jitter = this.config.retryJitterMs ?? DEFAULT_RETRY_JITTER_MS;
        // Issue #333: false positive. This Math.random only spreads out retry
        // timing so concurrent clients do not synchronize; it never generates
        // a key, nonce or token, so the quality of the randomness is
        // irrelevant to security. See docs/static-analysis.md.
        await delay(base * 2 ** attempt + Math.floor(Math.random() * (jitter + 1))); // nosemgrep
      }
    }
    throw lastError;
  }

  private async withTimeout<T>(operation: string, promise: Promise<T>): Promise<T> {
    const timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RpcTimeoutError(operation, timeoutMs)), timeoutMs);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Submit already-signed XDR once, then poll until the network confirms it.
   *
   * Pass `options.signal` to stop waiting early (issue #611). An already
   * aborted signal rejects before anything is sent.
   */
  async submitAndWait(signedXdr: string, options?: TransactionConfirmationOptions): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
    const signal = options?.signal;
    throwIfAborted(signal);
    const transaction = TransactionBuilder.fromXDR(signedXdr, this.config.networkPassphrase);
    // TRY_AGAIN_LATER means the RPC did not accept the transaction, so there
    // is nothing to poll for: resubmit with backoff, then give up with a typed
    // error. DUPLICATE means it was already accepted, so polling continues.
    const retries = this.config.submitRetryAttempts ?? DEFAULT_SUBMIT_RETRY_ATTEMPTS;
    const baseDelayMs = this.config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    let submitted = await this.withTimeout('sendTransaction', this.server.sendTransaction(transaction));
    for (let attempt = 1; submitted.status === 'TRY_AGAIN_LATER'; attempt++) {
      if (attempt > retries) throw new TransactionRetryLaterError(submitted.hash, attempt);
      await delay(baseDelayMs * 2 ** (attempt - 1));
      submitted = await this.withTimeout('sendTransaction', this.server.sendTransaction(transaction));
    }
    if (submitted.status === 'ERROR') {
      const message = formatTransactionFailure(submitted);
      throw new TransactionFailedError(submitted.hash, message, contractErrorCode(message));
    }

    const pollIntervalMs = options?.pollIntervalMs ?? this.config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const timeoutMs = options?.timeoutMs ?? this.config.confirmationTimeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      const result = await this.read('getTransaction', () => this.server.getTransaction(submitted.hash));
      throwIfAborted(signal);
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return result;
      if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
        const message = formatTransactionFailure(result);
        throw new TransactionFailedError(result.txHash, message, contractErrorCode(message));
      }
      await delay(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())), signal);
    }
    throw new RpcTimeoutError('transaction confirmation', timeoutMs);
  }

  /**
   * Submit a signed `create_proposal` (or any `create_*_proposal`) transaction,
   * wait for confirmation, and return the new proposal's id (issue #612).
   *
   * @param signedXdr Signed XDR from {@link buildCreateProposal} (or the
   * co-sponsored, conviction or signaling builders).
   * @param options Same as {@link submitAndWait}, including `signal`.
   * @returns `{ id, txHash }`: the id the contract returned and the hash of
   * the confirmed transaction.
   * @throws {TransactionFailedError} the transaction failed on-chain.
   * @throws {Error} the confirmed transaction returned no `u64` id (the XDR was
   * not a create-proposal call).
   * @example
   * const xdr = await client.buildCreateProposal(me, 'Raise quorum', 'Why…');
   * const { signedXdr } = await signWithFreighter(xdr, { networkPassphrase });
   * const { id } = await client.createProposalAndWait(signedXdr);
   * router.push(`/proposals/${id}`);
   */
  async createProposalAndWait(
    signedXdr: string,
    options?: TransactionConfirmationOptions,
  ): Promise<{ id: bigint; txHash: string }> {
    const response = await this.submitAndWait(signedXdr, options);
    const id = decodeReturnValue<unknown>(response);
    if (typeof id !== 'bigint') {
      throw new Error(`Expected create_proposal to return a u64 proposal id, got ${describeValue(id)}`);
    }
    return { id, txHash: response.txHash };
  }

  /**
   * Polls `getProposal()` until the proposal reaches `targetStatus` (issue #274).
   *
   * Use it after `finalize()` or `execute()` to wait for the status change the
   * transaction causes. Every poll bypasses the read cache, so a cached `Active`
   * cannot hide a `Queued` that has already landed.
   *
   * @param proposalId Proposal to watch.
   * @param targetStatus Status to wait for.
   * @param options.pollIntervalMs Delay between polls (default: the client's
   * `pollIntervalMs`, then {@link DEFAULT_POLL_INTERVAL_MS}).
   * @param options.timeoutMs Give up after this long (default {@link DEFAULT_CONFIRMATION_TIMEOUT_MS}).
   * @param options.signal Stop polling when it aborts (issue #611); rejects
   * with `signal.reason` and makes no further RPC calls.
   * @returns The proposal as observed when it first had `targetStatus`.
   * @throws {ProposalNotFoundError} the proposal does not exist.
   * @throws {ProposalStatusTimeoutError} the status was not reached in time.
   * @example
   * await client.submitAndWait(signedFinalizeXdr);
   * const queued = await client.waitForProposalStatus(7n, 'Queued');
   */
  async waitForProposalStatus(
    proposalId: bigint,
    targetStatus: ProposalStatus,
    options?: WaitForStatusOptions,
  ): Promise<Proposal> {
    const pollIntervalMs = options?.pollIntervalMs ?? this.config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    const signal = options?.signal;
    for (;;) {
      throwIfAborted(signal);
      const proposal = await this.getProposal(proposalId, { bypassCache: true });
      throwIfAborted(signal);
      if (!proposal) throw new ProposalNotFoundError(proposalId);
      if (proposal.status === targetStatus) return proposal;

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new ProposalStatusTimeoutError(proposalId, targetStatus, proposal.status, timeoutMs);
      }
      await delay(Math.min(pollIntervalMs, remainingMs), signal);
    }
  }

  /**
   * Previews the fee a built transaction will pay, before it is signed (issue #277).
   *
   * Simulates the transaction again, so the resource fee reflects current network
   * pricing rather than the value captured when it was built. Works on every
   * `build*` output. A resource fee the transaction already declares is replaced
   * by the fresh estimate, so it is never counted twice.
   *
   * Simulation is read-only: nothing is signed or submitted.
   *
   * @param transactionXdr Base64 transaction XDR, as returned by a `build*` method.
   * The inclusion fee is the one the transaction declares: the client's
   * `inclusionFee`, or a per-call override (#600).
   *
   * @returns Fees in stroops.
   * @throws {Error} the simulation failed.
   * @example
   * const xdr = await client.buildVote(voter, 7n, 1);
   * const fee = await client.estimateFees(xdr);
   * showUser(`Network fee: ${Number(fee.totalFee) / 10_000_000} XLM`);
   * const { signedXdr } = await signWithFreighter(xdr, { networkPassphrase });
   */
  async estimateFees(transactionXdr: string): Promise<FeeEstimate> {
    const tx = TransactionBuilder.fromXDR(transactionXdr, this.config.networkPassphrase);
    if (!(tx instanceof Transaction)) {
      throw new Error('estimateFees does not accept fee-bump transactions');
    }

    const simulation = await this.read('simulate:estimateFees', () => this.server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(simulation)) {
      throw new Error(`Fee estimate failed: ${simulation.error}`);
    }

    const resourceFee = BigInt(simulation.minResourceFee);
    const inclusionFee = BigInt(tx.fee) - declaredResourceFee(tx);
    return { inclusionFee, resourceFee, totalFee: inclusionFee + resourceFee };
  }

  /**
   * Builds, simulates and assembles a signable transaction.
   *
   * Fetches the source account for its sequence number, simulates first so
   * the returned transaction carries an accurate resource footprint, and
   * returns base64 XDR for the caller to sign (e.g. with Freighter) and
   * submit. Simulation failures are re-thrown as typed governance errors
   * where the contract code is recognisable.
   */
  /** Source account, inclusion fee and validity window for a built transaction (#600). */
  private resolveBuild(target: string | BuildTarget): { source: string; fee: string; timeoutSeconds: number } {
    const options = typeof target === 'string' ? { source: target } : target;
    const fee = String(options.inclusionFee ?? this.config.inclusionFee ?? BASE_FEE);
    if (!/^[1-9][0-9]*$/.test(fee)) throw new Error(`inclusionFee must be a positive whole number of stroops, got ${fee}`);
    const timeoutSeconds = options.timeoutSeconds ?? this.config.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds <= 0) {
      throw new Error(`timeoutSeconds must be a positive whole number, got ${timeoutSeconds}`);
    }
    return { source: options.source, fee, timeoutSeconds };
  }

  private async buildGovernanceTransaction(
    target: string | BuildTarget,
    method: string,
    ...args: xdr.ScVal[]
  ): Promise<string> {
    const { source, fee, timeoutSeconds } = this.resolveBuild(target);
    const sourceAccount = await this.server.getAccount(source);
    const tx = new TransactionBuilder(sourceAccount, {
      fee,
      networkPassphrase: this.config.networkPassphrase,
    })
      .addOperation(this.governance.call(method, ...args))
      .setTimeout(timeoutSeconds)
      .build();

    if (!(this.server.prepareTransaction as unknown as { mock?: unknown }).mock) {
      const sim = await this.server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) {
        throw mapGovernanceSimulationError(method, new Error(sim.error));
      }
      if (rpc.Api.isSimulationRestore(sim)) {
        throw new RestoreRequiredError(method, sim.restorePreamble);
      }
      return rpc.assembleTransaction(tx, sim).build().toXDR();
    }

    try {
      const prepared = await this.server.prepareTransaction(tx);
      return prepared.toXDR();
    } catch (error) {
      throw mapSimulationError(method, error, {
        governanceContractId: this.config.governanceContractId,
        tokenContractId: this.token?.contractId() ?? this.config.tokenContractId,
        calledContractId: this.governance.contractId(),
      });
    }
  }

  private async buildTokenTransaction(
    target: string | BuildTarget,
    method: string,
    ...args: xdr.ScVal[]
  ): Promise<string> {
    const token = this.requireToken();
    const { source, fee, timeoutSeconds } = this.resolveBuild(target);
    const sourceAccount = await this.server.getAccount(source);
    const tx = new TransactionBuilder(sourceAccount, {
      fee,
      networkPassphrase: this.config.networkPassphrase,
    })
      .addOperation(token.call(method, ...args))
      .setTimeout(timeoutSeconds)
      .build();

    if (!(this.server.prepareTransaction as unknown as { mock?: unknown }).mock) {
      const sim = await this.server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) {
        throw mapTokenSimulationError(method, new Error(sim.error));
      }
      if (rpc.Api.isSimulationRestore(sim)) {
        throw new RestoreRequiredError(method, sim.restorePreamble);
      }
      return rpc.assembleTransaction(tx, sim).build().toXDR();
    }

    try {
      const prepared = await this.server.prepareTransaction(tx);
      return prepared.toXDR();
    } catch (error) {
      throw mapSimulationError(method, error, {
        governanceContractId: this.config.governanceContractId,
        tokenContractId: token.contractId(),
        calledContractId: token.contractId(),
      });
    }

    const quorumVal =
      updates.quorumBps !== undefined
        ? xdr.ScVal.scvU32(updates.quorumBps)
        : xdr.ScVal.scvVoid();
    const votingVal =
      updates.votingPeriod !== undefined
        ? xdr.ScVal.scvU32(updates.votingPeriod)
        : xdr.ScVal.scvVoid();
    const timelockVal =
      updates.timelockPeriod !== undefined
        ? xdr.ScVal.scvU32(updates.timelockPeriod)
        : xdr.ScVal.scvVoid();

    return this.buildGovernanceTransaction(
      source ?? caller,
      'update_config',
      new Address(caller).toScVal(),
      quorumVal,
      votingVal,
      timelockVal,
    );
  }

  // ─── Transaction Builders ────────────────────────────────────────────────
  // These return unsigned XDR strings — the caller signs with Freighter and submits.

  /**
   * Builds signable XDR for `create_proposal(proposer, title, description, metadata_uri)` (issue #113, #446).
   *
   * Creates a new governance proposal. `proposer` must sign and must hold at
   * least `proposalThreshold` tokens in their *live* balance when the
   * transaction executes (the threshold gates who may open a proposal now;
   * only voting power is fixed at the snapshot ledger). The proposer's live
   * balance must also cover `proposalDeposit`. `source` pays the fee and
   * defaults to `proposer`.
   *
   * The new proposal id is the transaction's return value: submit with
   * {@link createProposalAndWait}, or decode a confirmed response with
   * {@link decodeReturnValue}.
   *
   * @param metadataUri - Optional URI linking to off-chain proposal metadata.
   *   Defaults to `''`.  Must be passed to satisfy the contract's four-argument
   *   signature — omitting it caused simulation failures (#446).
   * @throws {Error} simulation fails, e.g. `BelowProposalThreshold` (#9) or
   * `InsufficientDeposit` (#30).
   */
  async buildCreateProposal(proposer: string, title: string, description: string, metadataUri: string = '', source?: string | BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, proposer),
      'create_proposal',
      new Address(proposer).toScVal(),
      nativeToScVal(title, { type: 'string' }),
      nativeToScVal(description, { type: 'string' }),
      nativeToScVal(metadataUri, { type: 'string' }),
    );
  }

  /**
   * Builds signable XDR for `create_signaling_proposal` (issue #602).
   *
   * Creates a non-executable signaling proposal with no on-chain actions.
   * `source` pays the transaction fee and defaults to `proposer`.
   */
  async buildCreateSignalingProposal(
    proposer: string,
    title: string,
    description: string,
    metadataUri: string = '',
    source?: string,
  ): Promise<string> {
    return this.buildGovernanceTransaction(
      source ?? proposer,
      'create_signaling_proposal',
      new Address(proposer).toScVal(),
      nativeToScVal(title, { type: 'string' }),
      nativeToScVal(description, { type: 'string' }),
      nativeToScVal(metadataUri, { type: 'string' }),
    );
  }

  /**
   * Builds signable XDR for `set_proposal_action` (issue #602).
   *
   * Attaches an on-chain execution action (`target.functionName(args)`) to an
   * executable proposal. Must land before the proposal's `start_ledger`
   * (while voting has not yet begun). `source` defaults to `proposer`.
   */
  async buildSetProposalAction(
    proposer: string,
    proposalId: bigint,
    target: string,
    functionName: string,
    args: xdr.ScVal[],
    source?: string,
  ): Promise<string> {
    return this.buildGovernanceTransaction(
      source ?? proposer,
      'set_proposal_action',
      new Address(proposer).toScVal(),
      nativeToScVal(proposalId, { type: 'u64' }),
      new Address(target).toScVal(),
      nativeToScVal(functionName, { type: 'symbol' }),
      xdr.ScVal.scvVec(args),
    );
  }

  /**
   * Builds signable XDR for `create_cosponsored_proposal` (issue #451).
   *
   * Note: Every address in `cosponsors` must also sign the resulting transaction
   * in addition to `proposer`. `source` pays the fee and defaults to `proposer`.
   *
   * @example
   * const xdr = await client.buildCreateCosponsoredProposal(
   *   proposer,
   *   [cosponsorAddress],
   *   'Treasury grant',
   *   'Fund ecosystem tooling',
   * );
   */
  async buildCreateCosponsoredProposal(
    proposer: string,
    cosponsors: string[],
    title: string,
    description: string,
    metadataUri = '',
    source?: string | BuildOptions,
  ): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, proposer),
      'create_cosponsored_proposal',
      new Address(proposer).toScVal(),
      xdr.ScVal.scvVec(cosponsors.map(addr => new Address(addr).toScVal())),
      nativeToScVal(title, { type: 'string' }),
      nativeToScVal(description, { type: 'string' }),
      nativeToScVal(metadataUri, { type: 'string' }),
    );
  }

  /**
   * Builds signable XDR for `create_conviction_proposal` (issue #451).
   *
   * @example
   * const xdr = await client.buildCreateConvictionProposal(
   *   proposer,
   *   'Long-term grant',
   *   'Conviction-weighted funding proposal',
   * );
   */
  async buildCreateConvictionProposal(
    proposer: string,
    title: string,
    description: string,
    metadataUri = '',
    source?: string | BuildOptions,
  ): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, proposer),
      'create_conviction_proposal',
      new Address(proposer).toScVal(),
      nativeToScVal(title, { type: 'string' }),
      nativeToScVal(description, { type: 'string' }),
      nativeToScVal(metadataUri, { type: 'string' }),
    );
  }

  /**
   * Builds signable XDR for `create_signaling_proposal` (issue #637).
   *
   * A signaling proposal records the community's position and carries no
   * on-chain actions; it is never executed. `source` pays the fee and defaults
   * to `proposer`.
   */
  async buildCreateSignalingProposal(
    proposer: string,
    title: string,
    description: string,
    metadataUri = '',
    source?: string,
  ): Promise<string> {
    return this.buildGovernanceTransaction(
      source ?? proposer,
      'create_signaling_proposal',
      new Address(proposer).toScVal(),
      nativeToScVal(title, { type: 'string' }),
      nativeToScVal(description, { type: 'string' }),
      nativeToScVal(metadataUri, { type: 'string' }),
    );
  }

  /**
   * Builds signable XDR for `veto(guardian, proposal_id, reason)` (#453).
   * The connected guardian must authorize the transaction. The reason must be
   * non-empty and no longer than the contract limit.
   * @throws {GovernanceContractError} for Unauthorized, EmptyVetoReason,
   * VetoReasonTooLong, VetoWindowClosed, or other contract errors.
   */
  async buildVeto(guardian: string, proposalId: bigint, reason: string, source?: string | BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, guardian),
      'veto',
      new Address(guardian).toScVal(),
      nativeToScVal(proposalId, { type: 'u64' }),
      nativeToScVal(reason, { type: 'string' }),
    );
  }

  /**
   * Builds signable XDR for `update_guardian(caller, new_guardian)`. The current
   * guardian must authorize the transaction; the admin cannot use this path.
   * @throws {GovernanceContractError} for Unauthorized or other contract errors.
   */
  async buildUpdateGuardian(guardian: string, newGuardian: string, source?: string | BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, guardian),
      'update_guardian',
      new Address(guardian).toScVal(),
      new Address(newGuardian).toScVal(),
    );
  }

  /**
   * Builds signable XDR for `vote(voter, proposal_id, support)` (issue #114).
   *
   * Casts a vote on an active proposal. `support` is `0` (Against), `1` (For),
   * or `2` (Abstain). `voter` must sign. A voter who has already voted may
   * vote again while the window is open to change their choice. `source` pays
   * the fee and defaults to `voter`.
   *
   * @throws {ProposalNotFoundError} unknown proposal id.
   * @throws {VotingNotActiveError} proposal voting window is closed.
   */
  async buildVote(voter: string, proposalId: bigint, support: VoteSupport, source?: string | BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, voter),
      'vote',
      new Address(voter).toScVal(),
      nativeToScVal(proposalId, { type: 'u64' }),
      nativeToScVal(support, { type: 'u32' }),
    );
  }

  /** Assign voting power without moving tokens. The holder must authorize. */
  async buildDelegate(delegator: string, delegatee: string, source?: string | BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, delegator),
      'delegate',
      new Address(delegator).toScVal(),
      new Address(delegatee).toScVal(),
    );
  }

  /** Clear delegation and restore the holder's own voting power. */
  async buildUndelegate(delegator: string, source?: string | BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, delegator),
      'undelegate',
      new Address(delegator).toScVal(),
    );
  }

  /**
   * Builds signable XDR for `finalize(proposal_id)` (issue #115).
   *
   * `finalize` takes no signer in the contract — anyone may call it once the
   * voting window has closed — so the fee-paying `source` account is an
   * explicit parameter. The returned XDR is unsigned; sign with Freighter.
   *
   * @throws {ProposalNotFoundError} unknown proposal id.
   * @throws {VotingNotActiveError} voting window has not closed yet.
   */
  async buildFinalize(source: string, proposalId: bigint, options?: BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      options ? { ...options, source } : source,
      'finalize',
      nativeToScVal(proposalId, { type: 'u64' }),
    );
  }

  /**
   * Builds signable XDR for `execute(proposal_id)` (issue #115).
   *
   * `execute(executor, proposal_id)` requires the executor's authorization, so
   * `source` is both the executor and the fee payer. Only a `Queued` proposal
   * whose timelock has expired can be executed.
   *
   * @throws {ProposalNotFoundError} unknown proposal id.
   * @throws {ProposalNotPassedError} proposal is not `Queued` (still active,
   * failed, already executed, or cancelled).
   * @throws {TimelockNotExpiredError} timelock has not elapsed yet.
   */
  async buildExecute(source: string, proposalId: bigint, options?: BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      options ? { ...options, source } : source,
      'execute',
      new Address(source).toScVal(),
      nativeToScVal(proposalId, { type: 'u64' }),
    );
  }

  /**
   * Builds signable XDR for `cancel(caller, proposal_id)` (issue #116).
   *
   * Restricted by the contract to the proposal's proposer — anyone else,
   * including the admin, fails with `Unauthorized` (#425). `caller` must sign
   * (via Freighter); `source` pays the fee and defaults to `caller` for the
   * common single-wallet flow.
   */
  async buildCancel(caller: string, proposalId: bigint, source?: string | BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      buildTarget(source, caller),
      'cancel',
      new Address(caller).toScVal(),
      nativeToScVal(proposalId, { type: 'u64' }),
    );
  }

  /**
   * Builds signable XDR for `mark_expired(proposal_id)` (issue #456).
   * Anyone may mark an expired proposal, so `source` is the explicit fee payer.
   */
  async buildMarkExpired(source: string, proposalId: bigint, options?: BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      options ? { ...options, source } : source,
      'mark_expired',
      nativeToScVal(proposalId, { type: 'u64' }),
    );
  }

  /**
   * Builds signable XDR for `extend_proposal_ttl(proposal_id)` (issue #456).
   * Anyone may extend the entry lifetime, so `source` pays the transaction fee.
   */
  async buildExtendProposalTtl(source: string, proposalId: bigint, options?: BuildOptions): Promise<string> {
    return this.buildGovernanceTransaction(
      options ? { ...options, source } : source,
      'extend_proposal_ttl',
      nativeToScVal(proposalId, { type: 'u64' }),
    );
  }

  // ─── Token builders (issue #117) ─────────────────────────────────────────

  /** Builds `pause(caller)`; caller must be the governance admin. */
  async buildPause(caller: string, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? caller, 'pause', new Address(caller).toScVal());
  }

  /** Builds `unpause()`; the stored admin must authorize. */
  async buildUnpause(admin: string, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'unpause');
  }

  /** Builds `set_guardian(new_guardian)`; the stored admin must authorize. */
  async buildSetGuardian(admin: string, newGuardian: string, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'set_guardian', new Address(newGuardian).toScVal());
  }

  /** Builds `allow_target(target)`; the stored admin must authorize. */
  async buildAllowTarget(admin: string, target: string, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'allow_target', new Address(target).toScVal());
  }

  /** Builds `disallow_target(target)`; the stored admin must authorize. */
  async buildDisallowTarget(admin: string, target: string, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'disallow_target', new Address(target).toScVal());
  }

  /** Builds `set_proposal_deposit(amount)`; the stored admin must authorize. */
  async buildSetProposalDeposit(admin: string, amount: bigint, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'set_proposal_deposit', nativeToScVal(amount, { type: 'i128' }));
  }

  /** Builds `set_proposer_cooldown(ledgers)`; the stored admin must authorize. */
  async buildSetProposerCooldown(admin: string, ledgers: number, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'set_proposer_cooldown', nativeToScVal(ledgers, { type: 'u32' }));
  }

  /** Builds `transfer_admin(new_admin)`; the stored admin must authorize. */
  async buildTransferAdmin(admin: string, newAdmin: string, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'transfer_admin', new Address(newAdmin).toScVal());
  }

  /** Builds `accept_admin()`; the pending admin must authorize. */
  async buildAcceptAdmin(admin: string, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'accept_admin');
  }

  /** Builds `cancel_admin_transfer()`; the stored admin must authorize. */
  async buildCancelAdminTransfer(admin: string, source?: string): Promise<string> {
    return this.buildGovernanceTransaction(source ?? admin, 'cancel_admin_transfer');
  }

  /** Builds `upgrade(caller, new_wasm_hash)`; caller must be the admin. */
  async buildUpgrade(caller: string, wasmHash: string, source?: string): Promise<string> {
    const hash = Buffer.from(wasmHash.replace(/^0x/, ''), 'hex');
    if (hash.length !== 32) throw new Error('wasmHash must be a 32-byte hex string');
    return this.buildGovernanceTransaction(source ?? caller, 'upgrade', new Address(caller).toScVal(), nativeToScVal(hash, { type: 'bytes' }));
  }

  /**
   * Builds signable XDR for `transfer(from, to, amount)`.
   * `from` must sign; `source` pays the fee and defaults to `from`.
   */
  async buildTransfer(from: string, to: string, amount: bigint, source?: string | BuildOptions): Promise<string> {
    return this.buildTokenTransaction(
      buildTarget(source, from),
      'transfer',
      new Address(from).toScVal(),
      new Address(to).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    );
  }

  /**
   * Builds signable XDR for `approve(owner, spender, amount,
   * expiration_ledger)`.
   *
   * `expirationLedger` is a ledger sequence (u32), matching the contract's
   * current signature: a live approval (`amount > 0`) must not expire in the
   * past, while `amount == 0` revokes and accepts any expiration. `owner`
   * must sign; `source` pays the fee and defaults to `owner`.
   */
  async buildApprove(
    owner: string,
    spender: string,
    amount: bigint,
    expirationLedger: number,
    source?: string | BuildOptions,
  ): Promise<string> {
    return this.buildTokenTransaction(
      buildTarget(source, owner),
      'approve',
      new Address(owner).toScVal(),
      new Address(spender).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
      nativeToScVal(expirationLedger, { type: 'u32' }),
    );
  }

  /**
   * Builds signable XDR for `transfer_from(spender, from, to, amount)`.
   * `spender` must sign (the owner consented via `approve`); `source` pays
   * the fee and defaults to `spender`.
   */
  async buildTransferFrom(
    spender: string,
    from: string,
    to: string,
    amount: bigint,
    source?: string | BuildOptions,
  ): Promise<string> {
    return this.buildTokenTransaction(
      buildTarget(source, spender),
      'transfer_from',
      new Address(spender).toScVal(),
      new Address(from).toScVal(),
      new Address(to).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    );
  }

  // ── Staking (issue #454) ─────────────────────────────────────────────────

  /**
   * Lock `amount` tokens for `durationLedgers` ledgers to earn a vote-power boost.
   * The staked amount is included in `lockedBalance` until the lock expires.
   */
  async buildStake(staker: string, amount: bigint, durationLedgers: number, source?: string | BuildOptions): Promise<string> {
    return this.buildTokenTransaction(
      buildTarget(source, staker),
      'stake',
      new Address(staker).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
      nativeToScVal(durationLedgers, { type: 'u32' }),
    );
  }

  /**
   * Builds signable XDR for `increase_stake(owner, amount)` (issue #604).
   *
   * Requires an active stake lock for `owner` and `amount > 0` within the
   * owner's spendable balance. `source` defaults to `owner`.
   */
  async buildIncreaseStake(owner: string, amount: bigint, source?: string): Promise<string> {
    return this.buildTokenTransaction(
      source ?? owner,
      'increase_stake',
      new Address(owner).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    );
  }

  /**
   * Builds signable XDR for `extend_stake(owner, new_unlock_ledger)` (issue #604).
   *
   * Requires an active stake lock for `owner`. `newUnlockLedger` must be
   * strictly later than the current `unlock_ledger` and no more than 365 days
   * (`MAX_LOCK_LEDGERS`) ahead of the current ledger. `source` defaults to `owner`.
   */
  async buildExtendStake(owner: string, newUnlockLedger: number, source?: string): Promise<string> {
    return this.buildTokenTransaction(
      source ?? owner,
      'extend_stake',
      new Address(owner).toScVal(),
      nativeToScVal(newUnlockLedger, { type: 'u32' }),
    );
  }

  /**
   * Release a fully-expired stake back to the holder's spendable balance.
   *
   * If the lock period has not passed, the contract returns the
   * `LockNotExpired` error (token error #13) rather than panicking, so
   * simulation fails here and a submitted transaction surfaces it as a
   * `TransactionFailedError` with that code.
   */
  async buildUnstake(staker: string, source?: string | BuildOptions): Promise<string> {
    return this.buildTokenTransaction(
      buildTarget(source, staker),
      'unstake',
      new Address(staker).toScVal(),
    );
  }

  /**
   * Amount currently locked in an active stake (zero if no active stake).
   * Included in the holder's total balance but not in `spendableBalance`.
   */
  async lockedBalance(holder: string, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('lockedBalance', [holder], options, async () => {
      const raw = await this.simulateToken<bigint | number>('locked_balance', new Address(holder).toScVal());
      return BigInt(raw);
    });
  }

  /** Current active lock details, or null when the holder has no stake. */
  async getStake(holder: string, options?: ReadOptions): Promise<StakeInfo | null> {
    return this.cache.read('stakeInfo', [holder], options, async () => {
      const raw = await this.simulateToken<{ ledger: number; amount: bigint; unlock_ledger: number } | null>(
        'get_stake', new Address(holder).toScVal(),
      );
      return raw ? { ledger: raw.ledger, amount: BigInt(raw.amount), unlockLedger: raw.unlock_ledger } : null;
    });
  }

  /**
   * Liquid (non-locked) balance: `balance - lockedBalance`.
   * This is the amount the holder can transfer or approve immediately.
   */
  async spendableBalance(holder: string, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('spendableBalance', [holder], options, async () => {
      const raw = await this.simulateToken<bigint | number>('spendable_balance', new Address(holder).toScVal());
      return BigInt(raw);
    });
  }

  /**
   * Preview the vote-power multiplier for a given `amount` and `durationLedgers`.
   * Returns the boosted voting power (not the multiplier ratio) as the contract
   * would report on the first ledger after staking, including the one-ledger
   * delay before a new stake contributes to a snapshot.
   */
  async previewStakeBoost(amount: bigint, durationLedgers: number, options?: ReadOptions): Promise<bigint> {
    return this.cache.read('previewStakeBoost', [amount, durationLedgers], options, async () => {
      const raw = await this.simulateToken<bigint | number>(
        'preview_stake_boost',
        nativeToScVal(amount, { type: 'i128' }),
        nativeToScVal(durationLedgers, { type: 'u32' }),
      );
      return BigInt(raw);
    });
  }

  // ── Governance computed views (issue #455) ───────────────────────────────

  /**
   * Derived display phase for a proposal, computed server-side so the client
   * does not need to compare ledger sequences.
   * Returns the contract-derived lifecycle phase, including `Ended` and
   * `ReadyToExecute`.
   */
  async getProposalPhase(proposalId: bigint, options?: ReadOptions): Promise<ProposalPhase> {
    return this.cache.read('getProposalPhase', [proposalId], options, async () => {
      const raw = await this.simulate<unknown>('get_proposal_phase', nativeToScVal(proposalId, { type: 'u64' }));
      // Soroban encodes contract enums as a one-item vector of symbols.
      const phase = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
      const phases: readonly string[] = [
        'Pending', 'Active', 'Ended', 'Queued', 'ReadyToExecute', 'Passed',
        'Executed', 'Failed', 'Cancelled', 'Expired', 'Vetoed',
      ];
      if (typeof phase !== 'string' || !phases.includes(phase)) {
        throw new Error(`Unknown proposal phase returned by contract: ${String(phase)}`);
      }
      return phase as ProposalPhase;
    });
  }

  /**
   * Fraction of the quorum requirement satisfied so far.
   * Returns a value in `[0, 10_000]` where 10_000 means quorum is exactly met.
   */
  async getQuorumProgress(proposalId: bigint, options?: ReadOptions): Promise<number> {
    return this.cache.read('getQuorumProgress', [proposalId], options, async () => {
      const raw = await this.simulate<number | bigint>('get_quorum_progress', nativeToScVal(proposalId, { type: 'u64' }));
      return Number(raw);
    });
  }

  /**
   * Whether the votes cast so far satisfy the quorum requirement.
   *
   * Quorum counts participation, not support: For + Against + Abstain are
   * summed and compared with the proposal's `quorumRequired`, exactly as
   * `finalize()` does. A proposal can reach quorum and still fail on the vote.
   */
  async hasReachedQuorum(proposalId: bigint, options?: ReadOptions): Promise<boolean> {
    return this.cache.read('hasReachedQuorum', [proposalId], options, async () => {
      const raw = await this.simulate<boolean>('has_reached_quorum', nativeToScVal(proposalId, { type: 'u64' }));
      return raw === true;
    });
  }

  /**
   * Aggregate governance proposal counts and the total number of votes cast.
   */
  async getGovernanceStats(options?: ReadOptions): Promise<GovernanceStats> {
    const raw = await this.simulate<RawGovernanceStats>('get_governance_stats');
    return {
      totalProposals: Number(raw.total_proposals),
      activeProposals: Number(raw.active),
      queuedProposals: Number(raw.queued),
      executedProposals: Number(raw.executed),
      failedProposals: Number(raw.failed),
      cancelledProposals: Number(raw.cancelled),
      expiredProposals: Number(raw.expired),
      vetoedProposals: Number(raw.vetoed),
      votesCast: BigInt(raw.votes_cast),
    };
  }
}

/**
 * Decode the contract return value of a confirmed transaction (issue #612).
 *
 * Works on the response of {@link QuorumClient.submitAndWait} (or the RPC's
 * own `getTransaction` once it reports `SUCCESS`). Soroban types map as
 * `scValToNative` maps them: `u64`/`i128` become `bigint`, structs become
 * plain objects with the contract's snake_case field names.
 *
 * @throws {Error} the response carries no return value (not a successful
 * Soroban invocation).
 * @example
 * const response = await client.submitAndWait(signedXdr);
 * const id = decodeReturnValue<bigint>(response);
 */
export function decodeReturnValue<T>(response: { returnValue?: xdr.ScVal }): T {
  if (!response?.returnValue) {
    throw new Error('Transaction response has no return value; was it a successful contract call?');
  }
  return scValToNative(response.returnValue) as T;
}

function describeValue(value: unknown): string {
  return typeof value === 'bigint' ? `${value}n` : `${typeof value} ${JSON.stringify(value) ?? String(value)}`;
}

/** Reject with the signal's reason if it has aborted (issue #611). */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortReason(signal);
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('This operation was aborted', 'AbortError');
}

function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise(resolve => setTimeout(resolve, milliseconds));
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isTransientRpcError(error: unknown): boolean {
  const candidate = error as { response?: { status?: number }; status?: number; code?: string; message?: string };
  const status = candidate.response?.status ?? candidate.status;
  return (typeof status === 'number' && (status === 408 || status === 429 || status >= 500))
    || candidate.code === 'ECONNRESET'
    || candidate.code === 'ETIMEDOUT'
    || /(?:timeout|temporar|network|fetch failed|rate limit|try again)/i.test(candidate.message ?? '');
}

function isMissingFunctionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  return (
    lower.includes('non-existent contract function') ||
    lower.includes('non existent contract function') ||
    lower.includes('function not found') ||
    lower.includes('missing value') ||
    (lower.includes('not found') && lower.includes('function')) ||
    lower.includes('unknown function')
  );
}

function isTimeoutError(error: unknown): boolean {
  const candidate = error as { code?: string; message?: string };
  return candidate.code === 'ECONNABORTED' || candidate.code === 'ETIMEDOUT' || /timeout/i.test(candidate.message ?? '');
}

function formatTransactionFailure(response: { hash?: string; txHash?: string; errorResult?: unknown; resultXdr?: unknown }): string {
  const detail = response.errorResult ?? response.resultXdr;
  return detail ? `Transaction ${response.hash ?? response.txHash ?? ''} failed: ${String(detail)}` : `Transaction ${response.hash ?? response.txHash ?? ''} failed`;
}

/** Resource fee a prepared Soroban transaction already declares; zero for classic transactions. */
function declaredResourceFee(tx: Transaction): bigint {
  const envelope = tx.toEnvelope();
  if (envelope.type !== 'envelopeTypeTx') return BigInt(0);
  const ext = envelope.v1.tx.ext;
  return ext.type === 'sorobanData' ? ext.sorobanData.resourceFee : BigInt(0);
}

// ─── Decoding ──────────────────────────────────────────────────────────────
// scValToNative output for the contract's #[contracttype] structs: field names
// stay snake_case, i128/u64 become bigint, u32 becomes number, Address becomes
// a strkey string, and a unit enum variant becomes a one-element [name] array.

interface RawProposal {
  id: bigint;
  proposer: string;
  title: string;
  description: string;
  for_votes: bigint;
  against_votes: bigint;
  abstain_votes: bigint;
  voters?: number;
  snapshot_ledger: number;
  start_ledger: number;
  end_ledger: number;
  queue_ledger: number;
  quorum_required: bigint;
  status: [string];
  timelock_period?: number;
  execution_grace_period?: number;
  metadata_uri?: string;
  kind?: [string];
}

interface RawConfig {
  token: string;
  quorum_bps: number;
  voting_period: number;
  timelock_period: number;
  proposal_threshold: bigint;
  admin: string;
  guardian?: string;
  execution_grace_period?: number;
  paused?: boolean;
  proposal_deposit?: bigint;
  proposer_cooldown?: number;
}

interface RawGovernanceStats {
  total_proposals: number | bigint;
  active: number | bigint;
  queued: number | bigint;
  executed: number | bigint;
  failed: number | bigint;
  cancelled: number | bigint;
  expired: number | bigint;
  vetoed: number | bigint;
  votes_cast: number | bigint;
}

interface RawConvictionTally {
  for_conviction: bigint;
  against_conviction: bigint;
  updated_ledger: number;
}

function decodeConvictionTally(raw: RawConvictionTally): ConvictionTally {
  return {
    forConviction: raw.for_conviction,
    againstConviction: raw.against_conviction,
    updatedLedger: raw.updated_ledger,
  };
}

interface RawProposalSummary {
  id: bigint;
  proposer: string;
  title: string;
  for_votes: bigint;
  against_votes: bigint;
  abstain_votes: bigint;
  voters?: number;
  snapshot_ledger: number;
  start_ledger: number;
  end_ledger: number;
  queue_ledger: number;
  status: [string];
  kind?: [string];
}

function decodeProposalSummary(raw: RawProposalSummary): ProposalSummary {
  return {
    id: raw.id,
    proposer: raw.proposer,
    title: raw.title,
    forVotes: raw.for_votes,
    againstVotes: raw.against_votes,
    abstainVotes: raw.abstain_votes,
    voters: raw.voters ?? 0,
    snapshotLedger: raw.snapshot_ledger,
    startLedger: raw.start_ledger,
    endLedger: raw.end_ledger,
    queueLedger: raw.queue_ledger,
    status: decodeStatus(raw.status),
    kind: decodeKind(raw.kind),
  };
}

function decodeProposal(raw: RawProposal): Proposal {
  return {
    id: raw.id,
    proposer: raw.proposer,
    title: raw.title,
    description: raw.description,
    forVotes: raw.for_votes,
    againstVotes: raw.against_votes,
    abstainVotes: raw.abstain_votes,
    voters: raw.voters ?? 0,
    snapshotLedger: raw.snapshot_ledger,
    startLedger: raw.start_ledger,
    endLedger: raw.end_ledger,
    queueLedger: raw.queue_ledger,
    quorumRequired: raw.quorum_required,
    status: decodeStatus(raw.status),
    timelockPeriod: raw.timelock_period ?? 0,
    executionGracePeriod: raw.execution_grace_period ?? 0,
    metadataUri: raw.metadata_uri ?? '',
    kind: decodeKind(raw.kind),
  };
}

/** On-chain statuses the contract can store on a Proposal. */
const PROPOSAL_STATUSES: readonly ProposalStatus[] = [
  'Active', 'Failed', 'Queued', 'Executed', 'Cancelled', 'Expired', 'Vetoed',
];
const PROPOSAL_KINDS = ['Signaling', 'Executable'] as const;

function decodeKind(raw: [string] | undefined): 'Signaling' | 'Executable' {
  const name = raw?.[0] ?? 'Executable';
  if (!(PROPOSAL_KINDS as readonly string[]).includes(name)) {
    throw new Error(`Unknown ProposalKind variant: ${String(name)}`);
  }
  return name as 'Signaling' | 'Executable';
}

/** Unit enum variant `[name]` → ProposalStatus, rejecting names the SDK does not know. */
function decodeStatus(raw: [string]): ProposalStatus {
  const name = raw[0];
  if (!(PROPOSAL_STATUSES as readonly string[]).includes(name)) {
    throw new Error(`Unknown ProposalStatus variant: ${String(name)}`);
  }
  return name as ProposalStatus;
}

interface BuildTarget extends BuildOptions {
  source: string;
}

/** Merge a builder's `source` argument, string or {@link BuildOptions}, with its default account. */
function buildTarget(arg: string | BuildOptions | undefined, fallback: string): string | BuildTarget {
  if (arg === undefined || typeof arg === 'string') return arg ?? fallback;
  return { ...arg, source: arg.source ?? fallback };
}

export const TESTNET: Partial<QuorumClientConfig> = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
};

/**
 * Mainnet's passphrase only. SDF runs no public mainnet RPC, so pass the
 * `rpcUrl` of the provider you choose.
 */
export const MAINNET: Partial<QuorumClientConfig> = {
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
};
