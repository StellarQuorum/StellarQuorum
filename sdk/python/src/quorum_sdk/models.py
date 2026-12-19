"""Governance values, with arbitrary-precision Python integers for u64/i128."""

from dataclasses import dataclass
from typing import Literal

ProposalStatus = Literal[
    "Active", "Failed", "Queued", "Executed", "Cancelled", "Expired", "Vetoed"
]
ProposalKind = Literal["Signaling", "Executable"]
ProposalPhase = Literal[
    "Pending", "Active", "Ended", "Queued", "ReadyToExecute", "Passed",
    "Executed", "Failed", "Cancelled", "Expired", "Vetoed",
]
VoteSupport = Literal[0, 1, 2]


@dataclass(frozen=True)
class Proposal:
    id: int
    proposer: str
    title: str
    description: str
    for_votes: int
    against_votes: int
    abstain_votes: int
    snapshot_ledger: int
    start_ledger: int
    end_ledger: int
    queue_ledger: int
    quorum_required: int
    timelock_period: int
    execution_grace_period: int
    status: ProposalStatus
    metadata_uri: str
    kind: ProposalKind


@dataclass(frozen=True)
class GovernanceConfig:
    token: str
    quorum_bps: int
    voting_period: int
    timelock_period: int
    proposal_threshold: int
    admin: str
    guardian: str = ""
    execution_grace_period: int = 0
    paused: bool = False
    proposal_deposit: int = 0
    proposer_cooldown: int = 0


@dataclass(frozen=True)
class GovernanceStats:
    total_proposals: int
    active_proposals: int
    queued_proposals: int
    executed_proposals: int
    failed_proposals: int
    cancelled_proposals: int
    expired_proposals: int
    vetoed_proposals: int


@dataclass(frozen=True)
class QuorumClientConfig:
    rpc_url: str
    network_passphrase: str
    governance_contract_id: str
    token_contract_id: str | None = None
    """Token contract address.  When omitted the client fetches it from get_config()."""
    request_timeout: float = 15.0
    """HTTP request timeout in seconds (matches TS DEFAULT_REQUEST_TIMEOUT_MS = 15 000)."""
    read_retry_attempts: int = 2
    """Extra attempts after the first failure on transient errors (408, 429, 5xx)."""
