"""Unsigned Soroban simulations only: no keys, signing, or submission."""

import random
import re
import time
from typing import Any

from stellar_sdk import Account, Address, SorobanServer, TransactionBuilder, scval, xdr

from .models import (
    GovernanceConfig,
    GovernanceStats,
    Proposal,
    ProposalPhase,
    QuorumClientConfig,
    VoteSupport,
)

READ_ONLY_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
STATUSES = {"Active", "Failed", "Queued", "Executed", "Cancelled", "Expired", "Vetoed"}
PROPOSAL_KINDS = {"Signaling", "Executable"}
PHASES = {
    "Pending", "Active", "Ended", "Queued", "ReadyToExecute", "Passed",
    "Executed", "Failed", "Cancelled", "Expired", "Vetoed",
}

# Matches transient HTTP status codes (408, 429, 5xx) reported in exception
# messages.  Only these trigger a retry; contract errors are never retried.
_TRANSIENT_HTTP_RE = re.compile(r"\b(408|429|5\d{2})\b")

# Backoff constants (mirror TS DEFAULT_RETRY_BASE_DELAY_MS / DEFAULT_RETRY_JITTER_MS).
_RETRY_BASE_DELAY = 0.1   # seconds
_RETRY_JITTER = 0.05      # seconds


class SimulationError(RuntimeError):
    """The RPC returned a contract simulation error, optionally with a code."""

    def __init__(self, method: str, message: str):
        super().__init__(f"Simulation of {method} failed: {message}")
        match = re.search(r"Error\(Contract,\s*#(\d+)\)", message)
        self.code = int(match.group(1)) if match else None


def _native(value: Any) -> Any:
    if isinstance(value, Address):
        return value.address
    if isinstance(value, dict):
        return {_native(key): _native(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_native(item) for item in value]
    return value


def _is_transient_error(exc: BaseException) -> bool:
    """Return True when *exc* looks like a transient HTTP failure (408/429/5xx)."""
    status = getattr(exc, "status", None)
    if status in (408, 429) or (isinstance(status, int) and status >= 500):
        return True
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None) or getattr(response, "status", None)
    if status in (408, 429) or (isinstance(status, int) and status >= 500):
        return True
    return bool(_TRANSIENT_HTTP_RE.search(str(exc)))


def _is_missing_function_error(exc: BaseException) -> bool:
    message = str(exc).lower()
    return (
        "non-existent contract function" in message
        or "non existent contract function" in message
        or "function not found" in message
        or ("not found" in message and "function" in message)
        or "missing value" in message
        or "unknown function" in message
    )


class QuorumClient:
    def __init__(self, config: QuorumClientConfig):
        self.config = config
        # Validate both contract ids up-front before any network request.
        Address(config.governance_contract_id)
        if config.token_contract_id is not None:
            Address(config.token_contract_id)
        from stellar_sdk.client.requests_client import RequestsClient
        self._server = SorobanServer(
            config.rpc_url,
            client=RequestsClient(post_timeout=config.request_timeout),
        )
        # Resolved lazily on first token call; cached for the client's lifetime.
        self._token_contract_id: str | None = config.token_contract_id

    def close(self) -> None:
        self._server.close()

    def __enter__(self) -> "QuorumClient":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def _resolve_token_contract_id(self) -> str:
        """Return the token contract id, fetching it from get_config() when not configured."""
        if self._token_contract_id is None:
            self._token_contract_id = self.get_config().token
        return self._token_contract_id

    def _simulate_on(self, contract_id: str, method: str, *args: xdr.SCVal) -> Any:
        """Simulate *method* on *contract_id* with retry on transient HTTP errors."""
        transaction = (
            TransactionBuilder(
                source_account=Account(READ_ONLY_SOURCE, 0),
                network_passphrase=self.config.network_passphrase,
                base_fee=100,
            )
            .append_invoke_contract_function_op(
                contract_id=contract_id,
                function_name=method,
                parameters=list(args),
            )
            .set_timeout(30)
            .build()
        )
        max_attempts = 1 + max(0, self.config.read_retry_attempts)
        last_exc: BaseException = RuntimeError("unreachable")
        for attempt in range(max_attempts):
            try:
                response = self._server.simulate_transaction(transaction)
                # SimulationError is a contract-level error, never a transient
                # HTTP error — raise it immediately without retrying.
                if response.error:
                    raise SimulationError(method, response.error)
                if not response.results:
                    raise RuntimeError(f"Simulation of {method} returned no result")
                return _native(scval.to_native(xdr.SCVal.from_xdr(response.results[0].xdr)))
            except SimulationError:
                raise
            except Exception as exc:
                last_exc = exc
                if not _is_transient_error(exc) or attempt == max_attempts - 1:
                    raise
                delay = _RETRY_BASE_DELAY * (2 ** attempt) + random.uniform(0, _RETRY_JITTER)
                time.sleep(delay)
        raise last_exc  # pragma: no cover

    def _simulate(self, method: str, *args: xdr.SCVal) -> Any:
        """Simulate *method* on the governance contract."""
        return self._simulate_on(self.config.governance_contract_id, method, *args)

    def _simulate_token(self, method: str, *args: xdr.SCVal) -> Any:
        """Simulate *method* on the token contract, resolving it if needed."""
        return self._simulate_on(self._resolve_token_contract_id(), method, *args)

    def get_proposal(self, proposal_id: int) -> Proposal | None:
        """Return a proposal, or None only for the contract's ProposalNotFound."""
        try:
            raw = self._simulate("get_proposal", scval.to_uint64(proposal_id))
        except SimulationError as error:
            if error.code == 3:
                return None
            raise
        # Older deployed contracts and the shared parity fixture do not yet
        # expose the proposal metadata fields added to the current ABI.
        raw.setdefault("timelock_period", 0)
        raw.setdefault("execution_grace_period", 0)
        raw.setdefault("metadata_uri", "")
        raw.setdefault("kind", ["Executable"])
        return self._proposal_from_raw(raw)

    @staticmethod
    def _proposal_from_raw(raw: dict[str, Any]) -> Proposal:
        raw = dict(raw)
        if not isinstance(status, list) or len(status) != 1 or status[0] not in STATUSES:
            raise ValueError(f"Unknown ProposalStatus variant: {status!r}")
        kind = raw["kind"]
        if not isinstance(kind, list) or len(kind) != 1 or kind[0] not in PROPOSAL_KINDS:
            raise ValueError(f"Unknown ProposalKind variant: {kind!r}")
        return Proposal(**{**raw, "status": status[0], "kind": kind[0]})

    def get_proposal_count(self) -> int:
        return int(self._simulate("get_proposal_count"))

    def get_deposit(self, proposal_id: int) -> int | None:
        raw = self._simulate("get_deposit", scval.to_uint64(proposal_id))
        return None if raw is None else int(raw)

    def get_proposer_cooldown_end(self, proposer: str) -> int:
        return int(self._simulate("get_proposer_cooldown_end", scval.to_address(proposer)))

    def get_all_proposals(self, *, limit: int | None = None, offset: int = 0) -> list[Proposal]:
        """Read all proposals, or the requested window; ids start at one."""
        for name, value in (("offset", offset), ("limit", limit)):
            invalid = isinstance(value, bool) or not isinstance(value, int) or value < 0
            if value is not None and invalid:
                raise ValueError(f"{name} must be a non-negative integer")
        if limit == 0:
            return []
        count = self.get_proposal_count()
        end = count if limit is None else min(count, offset + limit)
        if offset >= end:
            return []
        raw = self._simulate("get_proposals", scval.to_uint64(offset + 1), scval.to_uint32(end - offset))
        return [self._proposal_from_raw(item) for item in raw]

    def get_config(self) -> GovernanceConfig:
        raw = self._simulate("get_config")
        raw.setdefault("guardian", "")
        raw.setdefault("execution_grace_period", 0)
        raw.setdefault("paused", False)
        raw.setdefault("proposal_deposit", 0)
        raw.setdefault("proposer_cooldown", 0)
        known = GovernanceConfig.__dataclass_fields__.keys()
        return GovernanceConfig(**{k: raw[k] for k in known if k in raw})

    def get_vote(self, proposal_id: int, voter: str) -> VoteSupport | None:
        """0 = Against, 1 = For, 2 = Abstain; None means no recorded vote."""
        support = self._simulate("get_vote", scval.to_uint64(proposal_id), scval.to_address(voter))
        if support is not None and (type(support) is not int or support not in (0, 1, 2)):
            raise ValueError(f"Unknown vote support: {support!r}")
        return support

    def get_proposal_phase(self, proposal_id: int) -> ProposalPhase:
        """Return the contract-derived lifecycle phase at the latest ledger."""
        raw = self._simulate("get_proposal_phase", scval.to_uint64(proposal_id))
        phase = raw[0] if isinstance(raw, list) and len(raw) == 1 else raw
        if phase not in PHASES:
            raise ValueError(f"Unknown ProposalPhase variant: {phase!r}")
        return phase

    def get_quorum_progress(self, proposal_id: int) -> int:
        """Return quorum completion in basis points, capped at 10,000."""
        progress = self._simulate("get_quorum_progress", scval.to_uint64(proposal_id))
        if type(progress) is not int or not 0 <= progress <= 10_000:
            raise ValueError(f"Invalid quorum progress: {progress!r}")
        return progress

    def get_governance_stats(self) -> GovernanceStats:
        """Return typed governance-wide proposal and vote counters."""
        raw = self._simulate("get_governance_stats")
        values = {
            field: int(raw.get(field.removesuffix("_proposals"), raw.get(field, 0)))
            for field in GovernanceStats.__dataclass_fields__
        }
        return GovernanceStats(**values)

    def get_delegate(self, account: str) -> str:
        """Return the address currently receiving this account's voting power."""
        return str(self._simulate("get_delegate", scval.to_address(account)))

    def get_past_votes(self, account: str, ledger: int) -> int:
        """Return effective delegated voting power at a historical ledger."""
        if isinstance(ledger, bool) or not isinstance(ledger, int) or not 0 <= ledger <= 0xFFFFFFFF:
            raise ValueError("ledger must be a non-negative u32")
        raw = self._simulate(
            "get_past_votes", scval.to_address(account), scval.to_uint32(ledger)
        )
        return int(raw)

    # ─── Token reads (issue #618) ─────────────────────────────────────────

    def balance(self, account: str) -> int:
        """Return the live QUORUM token balance of *account* (i128, in stroops)."""
        return int(self._simulate_token("balance", scval.to_address(account)))

    def get_past_balance(self, account: str, ledger: int) -> int:
        """Return the token balance of *account* at the end of *ledger* (i128)."""
        if isinstance(ledger, bool) or not isinstance(ledger, int) or not 0 <= ledger <= 0xFFFFFFFF:
            raise ValueError("ledger must be a non-negative u32")
        return int(self._simulate_token(
            "get_past_balance", scval.to_address(account), scval.to_uint32(ledger)
        ))

    def total_supply(self) -> int:
        """Return the current total token supply (i128, in stroops)."""
        return int(self._simulate_token("total_supply"))

    def max_supply(self) -> int:
        """Return the maximum total token supply (i128, in stroops)."""
        return int(self._simulate_token("max_supply"))

    def get_past_total_supply(self, ledger: int) -> int:
        """Return the total token supply at the end of *ledger* (i128)."""
        if isinstance(ledger, bool) or not isinstance(ledger, int) or not 0 <= ledger <= 0xFFFFFFFF:
            raise ValueError("ledger must be a non-negative u32")
        return int(self._simulate_token("get_past_total_supply", scval.to_uint32(ledger)))

    def decimals(self) -> int:
        """Return the token's decimal places (u32; always 7 for QUORUM)."""
        return int(self._simulate_token("decimals"))

    def checkpoint_retention(self) -> int:
        """Return the token checkpoint retention window in ledgers."""
        return int(self._simulate_token("checkpoint_retention"))

    def _build_transaction(self, source: str, method: str, *args: xdr.SCVal) -> str:
        """Build and simulate a write call, returning unsigned base64 XDR."""
        source_account = self._server.load_account(source)
        transaction = (
            TransactionBuilder(
                source_account=source_account,
                network_passphrase=self.config.network_passphrase,
                base_fee=100,
            )
            .append_invoke_contract_function_op(
                contract_id=self.config.governance_contract_id,
                function_name=method,
                parameters=list(args),
            )
            .set_timeout(30)
            .build()
        )
        return self._server.prepare_transaction(transaction).to_xdr()

    def build_create_proposal(
        self,
        proposer: str,
        title: str,
        description: str,
        metadata_uri: str = "",
        *,
        source: str | None = None,
    ) -> str:
        """Build unsigned XDR for create_proposal; proposer authorizes the call."""
        return self._build_transaction(
            source or proposer, "create_proposal", scval.to_address(proposer),
            scval.to_string(title), scval.to_string(description), scval.to_string(metadata_uri),
        )

    def build_vote(
        self, voter: str, proposal_id: int, support: VoteSupport, *, source: str | None = None
    ) -> str:
        """Build unsigned XDR for vote; support is 0=Against, 1=For, 2=Abstain."""
        if type(support) is not int or support not in (0, 1, 2):
            raise ValueError("support must be 0 (Against), 1 (For), or 2 (Abstain)")
        return self._build_transaction(
            source or voter,
            "vote",
            scval.to_address(voter),
            scval.to_uint64(proposal_id),
            scval.to_uint32(support),
        )

    def build_finalize(self, source: str, proposal_id: int) -> str:
        """Build unsigned XDR for permissionless finalize; source pays the fee."""
        return self._build_transaction(source, "finalize", scval.to_uint64(proposal_id))

    def build_execute(self, source: str, proposal_id: int) -> str:
        """Build unsigned XDR for execute; source is executor and fee payer."""
        return self._build_transaction(
            source, "execute", scval.to_address(source), scval.to_uint64(proposal_id)
        )

    def build_cancel(self, proposer: str, proposal_id: int, *, source: str | None = None) -> str:
        """Build unsigned XDR for a proposer cancelling an active proposal."""
        return self._build_transaction(source or proposer, "cancel", scval.to_address(proposer), scval.to_uint64(proposal_id))

    def build_delegate(self, delegator: str, delegatee: str, *, source: str | None = None) -> str:
        """Build unsigned XDR for delegating voting power."""
        return self._build_transaction(source or delegator, "delegate", scval.to_address(delegator), scval.to_address(delegatee))

    def build_undelegate(self, delegator: str, *, source: str | None = None) -> str:
        """Build unsigned XDR for returning delegated voting power to the delegator."""
        return self._build_transaction(source or delegator, "undelegate", scval.to_address(delegator))

    def build_mark_expired(self, source: str, proposal_id: int) -> str:
        """Build unsigned XDR for permissionlessly marking a proposal expired."""
        return self._build_transaction(source, "mark_expired", scval.to_uint64(proposal_id))
