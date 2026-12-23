export type ProposalStatus = 'active' | 'passed' | 'failed' | 'pending' | 'ended' | 'queued' | 'executed' | 'cancelled' | 'vetoed' | 'expired';
export type VoteChoice = 'for' | 'against' | 'abstain';
export type ProposalKind = 'Signaling' | 'Executable';

export interface Vote {
  voter: string;
  choice: VoteChoice;
  weight: number;
  timestamp: string;
}

export interface ProposalAction {
  description: string;
  contractAddress: string;
  functionName: string;
  args?: unknown[];
  allowed?: boolean;
}

export type DepositStatus = 'held' | 'refunded' | 'forfeited';

export interface Deposit {
  amount: number;
  status: DepositStatus;
}

export interface Proposal {
  id: string;
  title: string;
  description: string;
  proposer: string;
  status: ProposalStatus;
  startTime: string;
  endTime: string;
  /**
   * Ledger the proposal snapshotted token balances at, set when it was created.
   * A vote's weight is the voter's balance here, not their current balance.
   */
  snapshotLedger: number;
  forVotes: number;
  againstVotes: number;
  abstainVotes: number;
  voters?: number;
  quorumRequired: number;
  actions: ProposalAction[];
  votes: Vote[];
  category: string;
  cosponsors?: string[];
  metadataUri?: string;
  veto?: { guardian: string; reason: string };
  conviction?: { forConviction: bigint; againstConviction: bigint; updatedLedger: number };
  kind: ProposalKind;
  hasConvictionVoting?: boolean;
  deposit?: Deposit;
}
