import type { ReadMethod } from './types.js';

/** Maps a contract function name to the read methods its write invalidates. */
const FUNCTION_TO_CACHE_KEYS: Readonly<Record<string, readonly ReadMethod[]>> = {
  // Governance writes that invalidate proposal-related reads
  create_proposal: ['getProposal', 'getProposals'],
  set_proposal_actions: ['getProposal'],
  finalize: ['getProposal'],
  queue: ['getProposal'],
  execute: ['getProposal'],
  cancel: ['getProposal'],
  veto: ['getProposal'],
  vote: ['getVote', 'getProposal', 'getProposals'],
  unvote: ['getVote', 'getProposal', 'getProposals'],
  update_veto_window: ['getGovernanceConfig'],
  update_quorum: ['getGovernanceConfig'],
  update_timelock: ['getGovernanceConfig'],

  // Token writes that invalidate balance-related reads
  transfer: ['getBalance', 'getSpendableBalance'],
  approve: ['getAllowance'],
  revoke: ['getAllowance'],
  burn: ['getBalance'],
  burn_from: ['getBalance'],
  mint: ['getBalance'],
  set_admin: [],
  pause: [],
  unpause: [],
  clawback: ['getBalance'],

  // Staking writes
  stake: ['getBalance', 'getSpendableBalance', 'getLockedBalance', 'getStakeInfo'],
  unstake: ['getBalance', 'getSpendableBalance', 'getLockedBalance', 'getStakeInfo'],
  increase_stake: ['getStakeInfo'],
  extend_stake: ['getStakeInfo'],
  delegate: ['getBalance', 'getSpendableBalance'],

  // Voting power related
  update_voting_power: ['getVotingPower', 'getPastVotes'],
  update_vote_escrow: ['getVotingPower'],
};

/**
 * Returns the read methods that should be invalidated after a successful write.
 *
 * For unknown functions or multi-operation transactions, returns undefined so
 * the caller can clear the entire cache as a safe fallback.
 */
export function getMethodsToInvalidate(functionName: string | undefined): readonly ReadMethod[] | undefined {
  if (!functionName) return undefined;
  return FUNCTION_TO_CACHE_KEYS[functionName];
}
