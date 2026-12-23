use soroban_sdk::{contracttype, Address};

#[contracttype]
pub enum DataKey {
    Config,
    ProposalCount,
    Proposal(u64),
    Veto(u64),
    HasVoted(u64, Address),
    VoteWeight(u64, Address),
    Delegate(Address),
    PendingAdmin,
    ProposerIndex(Address, u64),
    ProposerCount(Address),
    Deposit(u64),
    CoSponsors(u64),
    Conviction(u64),
    ProposalAction(u64),
    AllowedTarget(Address),
    LastProposal(Address),
    Stats,
}
