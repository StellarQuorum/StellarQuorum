import json
from dataclasses import asdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import pytest
from stellar_sdk import Account, Address, TransactionEnvelope, scval, xdr

from quorum_sdk import GovernanceStats, QuorumClient, QuorumClientConfig, SimulationError

FIXTURE_PATH = Path(__file__).resolve().parents[2] / "test/fixtures/governance-reads.json"
FIXTURE = json.loads(FIXTURE_PATH.read_text())
NETWORK = "Test SDF Network ; September 2015"
TOKEN_ID = FIXTURE["tokenContractId"]


@pytest.fixture
def rpc():
    state = {"calls": [], "reply": None}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            envelope = TransactionEnvelope.from_xdr(request["params"]["transaction"], NETWORK)
            invoke = envelope.transaction.operations[0].host_function.invoke_contract
            method = invoke.function_name.sc_symbol.decode()
            args = [scval.to_native(arg) for arg in invoke.args]
            state["calls"].append((method, args, envelope))
            reply = state["reply"]
            result = reply(method, args) if reply else {
                "results": [{"xdr": FIXTURE["proposal"]["xdr"]}]
            }
            payload = {"latestLedger": 1000, **result}
            body = json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": payload}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    config = QuorumClientConfig(
        f"http://127.0.0.1:{server.server_port}", NETWORK, FIXTURE["contractId"]
    )
    with QuorumClient(config) as client:
        yield client, state
    server.shutdown()
    server.server_close()
    thread.join()


@pytest.fixture
def rpc_with_token():
    """Like rpc, but the client is configured with an explicit token_contract_id."""
    state = {"calls": [], "reply": None}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            envelope = TransactionEnvelope.from_xdr(request["params"]["transaction"], NETWORK)
            invoke = envelope.transaction.operations[0].host_function.invoke_contract
            contract = Address.from_xdr_sc_address(invoke.contract_address).address
            method = invoke.function_name.sc_symbol.decode()
            args = [scval.to_native(arg) for arg in invoke.args]
            state["calls"].append((contract, method, args, envelope))
            reply = state["reply"]
            payload_body = reply(contract, method, args) if reply else {
                "results": [{"xdr": FIXTURE["proposal"]["xdr"]}]
            }
            payload = {"latestLedger": 1000, **payload_body}
            body = json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": payload}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    config = QuorumClientConfig(
        f"http://127.0.0.1:{server.server_port}", NETWORK,
        FIXTURE["contractId"],
        token_contract_id=TOKEN_ID,
    )
    with QuorumClient(config) as client:
        yield client, state
    server.shutdown()
    server.server_close()
    thread.join()


def result(xdr):
    return {"results": [{"xdr": xdr}]}


def test_proposal_matches_typescript_fixture_and_encodes_unsigned_read(rpc):
    client, state = rpc
    proposal_id = int(FIXTURE["proposal"]["expected"]["id"])
    actual = asdict(client.get_proposal(proposal_id))
    expected = FIXTURE["proposal"]["expected"].copy()
    for field in ("id", "for_votes", "against_votes", "abstain_votes", "quorum_required"):
        expected[field] = int(expected[field])
    assert actual == expected
    method, args, envelope = state["calls"][0]
    assert (method, args) == ("get_proposal", [proposal_id])
    assert envelope.signatures == []
    assert envelope.transaction.source.account_id == (
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
    )
    invoke = envelope.transaction.operations[0].host_function.invoke_contract
    assert Address.from_xdr_sc_address(invoke.contract_address).address == FIXTURE["contractId"]
    assert invoke.args[0].type.name == "SCV_U64"


@pytest.mark.parametrize("status", FIXTURE["proposalStatuses"])
def test_every_contract_proposal_status_decodes(rpc, status):
    client, state = rpc
    value = xdr.SCVal.from_xdr(FIXTURE["proposal"]["xdr"])
    for entry in value.map.sc_map:
        if scval.to_native(entry.key) == "status":
            entry.val = scval.to_vec([scval.to_symbol(status)])
    state["reply"] = lambda _method, _args: result(value.to_xdr())
    assert client.get_proposal(1).status == status


def test_config_matches_typescript_fixture(rpc):
    client, state = rpc
    state["reply"] = lambda method, args: result(FIXTURE["config"]["xdr"])
    expected = {
        **FIXTURE["config"]["expected"],
        "proposal_threshold": int(FIXTURE["config"]["expected"]["proposal_threshold"]),
        "guardian": FIXTURE["config"]["expected"].get("guardian", ""),
        "execution_grace_period": FIXTURE["config"]["expected"].get("execution_grace_period", 0),
        "paused": FIXTURE["config"]["expected"].get("paused", False),
        "proposal_deposit": int(FIXTURE["config"]["expected"].get("proposal_deposit", 0)),
        "proposer_cooldown": FIXTURE["config"]["expected"].get("proposer_cooldown", 0),
    }
    assert asdict(client.get_config()) == expected
    assert state["calls"][0][:2] == ("get_config", [])


def test_config_decodes_current_contract_shape_with_extra_fields(rpc):
    client, state = rpc
    # Extend the shared fixture with the fields added by the current contract.
    value = xdr.SCVal.from_xdr(FIXTURE["config"]["xdr"])
    extended = list(value.map.sc_map)
    extended.extend([
        xdr.SCMapEntry(scval.to_symbol("guardian"), scval.to_address(FIXTURE["voter"])),
        xdr.SCMapEntry(scval.to_symbol("execution_grace_period"), scval.to_uint32(17280)),
        xdr.SCMapEntry(scval.to_symbol("paused"), scval.to_bool(True)),
        xdr.SCMapEntry(scval.to_symbol("proposal_deposit"), scval.to_int128(500)),
        xdr.SCMapEntry(scval.to_symbol("proposer_cooldown"), scval.to_uint32(60)),
        xdr.SCMapEntry(scval.to_symbol("unexpected_future_field"), scval.to_uint32(7)),
    ])
    value = xdr.SCVal.scv_map(xdr.SCMap(extended))
    state["reply"] = lambda method, args: result(value.to_xdr())

    config = client.get_config()
    assert config.guardian == FIXTURE["voter"]
    assert config.execution_grace_period == 17280
    assert config.paused is True
    assert config.proposal_deposit == 500
    assert config.proposer_cooldown == 60



@pytest.mark.parametrize("vote", FIXTURE["votes"])
def test_vote_decodes_some_and_none_and_encodes_address(rpc, vote):
    client, state = rpc
    state["reply"] = lambda method, args: result(vote["xdr"])
    assert client.get_vote(7, FIXTURE["voter"]) == vote["expected"]
    method, args, _ = state["calls"][0]
    assert method == "get_vote"
    assert args[0] == 7
    assert args[1].address == FIXTURE["voter"]


def test_listing_window_and_missing_proposals(rpc):
    client, state = rpc

    def reply(method, args):
        if method == "get_proposal_count":
            return result(scval.to_uint64(4).to_xdr())
        if args[0] == 3:
            return {"error": "HostError: Error(Contract, #3)"}
        return result(FIXTURE["proposal"]["xdr"])

    state["reply"] = reply
    assert len(client.get_all_proposals(offset=1, limit=2)) == 1
    assert [(method, args) for method, args, _ in state["calls"]] == [
        ("get_proposal_count", []), ("get_proposal", [2]), ("get_proposal", [3]),
    ]
    state["calls"].clear()
    assert len(client.get_all_proposals()) == 3
    assert len(state["calls"]) == 5


def test_empty_out_of_range_and_invalid_windows(rpc):
    client, state = rpc
    assert client.get_all_proposals(limit=0) == []
    for options in ({"offset": -1}, {"limit": -1}, {"limit": 1.5}, {"offset": True}):
        with pytest.raises(ValueError):
            client.get_all_proposals(**options)
    assert not state["calls"]
    state["reply"] = lambda method, args: result(scval.to_uint64(0).to_xdr())
    assert client.get_all_proposals(offset=5) == []


def test_contract_errors_are_not_silenced(rpc):
    client, state = rpc
    state["reply"] = lambda method, args: {"error": "HostError: Error(Contract, #3)"}
    assert client.get_proposal(1) is None
    state["reply"] = lambda method, args: {"error": "HostError: Error(Contract, #2)"}
    with pytest.raises(SimulationError) as error:
        client.get_proposal(1)
    assert error.value.code == 2


@pytest.mark.parametrize("reply", [{"results": []}, result("%%%invalid-xdr%%%")])
def test_missing_or_malformed_result_fails(rpc, reply):
    client, state = rpc
    state["reply"] = lambda method, args: reply
    with pytest.raises(Exception):
        client.get_config()


def test_unknown_status_is_rejected(rpc):
    client, state = rpc
    # Reuse the valid fixture and change only its enum symbol at the XDR level.
    value = xdr.SCVal.from_xdr(FIXTURE["proposal"]["xdr"])
    for entry in value.map.sc_map:
        if scval.to_native(entry.key) == "status":
            entry.val = scval.to_vec([scval.to_symbol("Unknown")])
    state["reply"] = lambda method, args: result(value.to_xdr())
    with pytest.raises(ValueError, match="ProposalStatus"):
        client.get_proposal(1)


def test_phase_and_quorum_progress_reads_use_shared_parity_fixtures(rpc):
    client, state = rpc
    state["reply"] = lambda method, args: result(
        FIXTURE["phase"]["xdr"]
        if method == "get_proposal_phase"
        else FIXTURE["quorumProgress"]["xdr"]
    )
    assert client.get_proposal_phase(12) == FIXTURE["phase"]["expected"]
    assert client.get_quorum_progress(12) == FIXTURE["quorumProgress"]["expected"]
    assert [call[:2] for call in state["calls"]] == [
        ("get_proposal_phase", [12]),
        ("get_quorum_progress", [12]),
    ]


def test_governance_stats_reads_shared_parity_fixture(rpc):
    client, state = rpc
    state["reply"] = lambda method, args: result(FIXTURE["stats"]["xdr"])
    assert client.get_governance_stats() == GovernanceStats(**FIXTURE["stats"]["expected"])


def test_delegation_reads_match_shared_parity_fixtures(rpc):
    client, state = rpc
    voter = FIXTURE["voter"]
    state["reply"] = lambda method, args: result(
        FIXTURE["delegate"]["xdr"]
        if method == "get_delegate"
        else FIXTURE["pastVotes"]["xdr"]
    )
    assert client.get_delegate(voter) == FIXTURE["delegate"]["expected"]
    assert client.get_past_votes(voter, 42) == int(FIXTURE["pastVotes"]["expected"])
    assert [call[:2] for call in state["calls"]] == [
        ("get_delegate", [Address(voter)]),
        ("get_past_votes", [Address(voter), 42]),
    ]
    with pytest.raises(ValueError, match="u32"):
        client.get_past_votes(voter, 2**32)


@pytest.mark.parametrize(
    ("method", "arguments", "expected"),
    [
        (
            "build_create_proposal",
            ("proposer", "Title", "Description", "uri"),
            ["create_proposal", "address_title_description_uri"],
        ),
        ("build_vote", ("proposer", 7, 2), ["vote", "address_u64_u32"]),
        ("build_finalize", ("proposer", 7), ["finalize", [7]]),
        ("build_execute", ("proposer", 7), ["execute", ["proposer", 7]]),
    ],
)
def test_write_builders_return_unsigned_xdr_with_typescript_argument_order(
    rpc, monkeypatch, method, arguments, expected
):
    client, _ = rpc
    proposer = FIXTURE["voter"]
    encoded_arguments = tuple(proposer if value == "proposer" else value for value in arguments)
    monkeypatch.setattr(client._server, "load_account", lambda address: Account(address, 1))
    monkeypatch.setattr(client._server, "prepare_transaction", lambda transaction: transaction)
    xdr_string = getattr(client, method)(*encoded_arguments)
    envelope = TransactionEnvelope.from_xdr(xdr_string, NETWORK)
    invoke = envelope.transaction.operations[0].host_function.invoke_contract
    actual = [
        invoke.function_name.sc_symbol.decode(),
        [scval.to_native(arg) for arg in invoke.args],
    ]
    assert actual[0] == expected[0]
    if expected[1] == "address_title_description_uri":
        assert [actual[1][0].address, *actual[1][1:]] == [proposer, "Title", "Description", "uri"]
    elif expected[1] == "address_u64_u32":
        assert [actual[1][0].address, *actual[1][1:]] == [proposer, 7, 2]
    elif expected[0] == "execute":
        assert [actual[1][0].address, *actual[1][1:]] == [proposer, 7]
    else:
        assert actual == expected
    assert not envelope.signatures


def test_vote_builder_rejects_invalid_support(rpc):
    client, _ = rpc
    with pytest.raises(ValueError, match="support"):
        client.build_vote(FIXTURE["voter"], 7, 3)


# ─── Token reads (issue #618) ────────────────────────────────────────────────

def tok_result(key: str) -> dict:
    return {"results": [{"xdr": FIXTURE["token"][key]["xdr"]}]}


def test_balance_reads_token_contract_with_address_arg(rpc_with_token):
    client, state = rpc_with_token
    state["reply"] = lambda contract, method, args: tok_result("balance")
    expected = int(FIXTURE["token"]["balance"]["expected"])
    assert client.balance(FIXTURE["voter"]) == expected
    contract, method, args, _ = state["calls"][0]
    assert contract == TOKEN_ID
    assert method == "balance"
    assert args[0].address == FIXTURE["voter"]


def test_get_past_balance_passes_address_and_ledger(rpc_with_token):
    client, state = rpc_with_token
    state["reply"] = lambda contract, method, args: tok_result("pastBalance")
    expected = int(FIXTURE["token"]["pastBalance"]["expected"])
    assert client.get_past_balance(FIXTURE["voter"], 999) == expected
    contract, method, args, _ = state["calls"][0]
    assert contract == TOKEN_ID
    assert method == "get_past_balance"
    assert args[0].address == FIXTURE["voter"]
    assert args[1] == 999


def test_get_past_balance_rejects_invalid_ledger(rpc_with_token):
    client, _ = rpc_with_token
    for bad in (-1, 2**32, True, 1.5):
        with pytest.raises((ValueError, TypeError)):
            client.get_past_balance(FIXTURE["voter"], bad)  # type: ignore[arg-type]


def test_total_supply_reads_token_contract(rpc_with_token):
    client, state = rpc_with_token
    state["reply"] = lambda contract, method, args: tok_result("totalSupply")
    expected = int(FIXTURE["token"]["totalSupply"]["expected"])
    assert client.total_supply() == expected
    contract, method, args, _ = state["calls"][0]
    assert contract == TOKEN_ID
    assert method == "total_supply"
    assert args == []


def test_get_past_total_supply_passes_ledger(rpc_with_token):
    client, state = rpc_with_token
    state["reply"] = lambda contract, method, args: tok_result("pastTotalSupply")
    expected = int(FIXTURE["token"]["pastTotalSupply"]["expected"])
    assert client.get_past_total_supply(500) == expected
    contract, method, args, _ = state["calls"][0]
    assert contract == TOKEN_ID
    assert method == "get_past_total_supply"
    assert args[0] == 500


def test_get_past_total_supply_rejects_invalid_ledger(rpc_with_token):
    client, _ = rpc_with_token
    for bad in (-1, 2**32, True):
        with pytest.raises(ValueError):
            client.get_past_total_supply(bad)  # type: ignore[arg-type]


def test_decimals_reads_token_contract(rpc_with_token):
    client, state = rpc_with_token
    state["reply"] = lambda contract, method, args: tok_result("decimals")
    assert client.decimals() == FIXTURE["token"]["decimals"]["expected"]
    contract, method, args, _ = state["calls"][0]
    assert contract == TOKEN_ID
    assert method == "decimals"
    assert args == []


def test_token_id_resolved_from_governance_config_when_not_configured(rpc):
    """When token_contract_id is absent the client fetches it from get_config()."""
    client, state = rpc

    call_log: list[str] = []

    def reply(method: str, args: list) -> dict:
        call_log.append(method)
        if method == "get_config":
            return {"results": [{"xdr": FIXTURE["config"]["xdr"]}]}
        # token method — return a balance value
        return tok_result("balance")

    state["reply"] = reply
    # The rpc fixture uses governance_contract_id only; the token id happens to
    # be the same contract in the fixture, so the mock server accepts the call.
    expected = int(FIXTURE["token"]["balance"]["expected"])
    assert client.balance(FIXTURE["voter"]) == expected
    assert "get_config" in call_log


def test_token_id_resolved_only_once(rpc_with_token):
    """The token contract id must not trigger a get_config() call when pre-configured."""
    client, state = rpc_with_token
    config_calls: list[int] = []

    def reply(contract: str, method: str, args: list) -> dict:
        if method == "get_config":
            config_calls.append(1)
        return tok_result("balance")

    state["reply"] = reply
    client.balance(FIXTURE["voter"])
    client.balance(FIXTURE["voter"])
    assert config_calls == [], "get_config must not be called when token_contract_id is set"


# ─── Retry behaviour (issue #619) ────────────────────────────────────────────

def test_transient_429_is_retried_then_succeeds(monkeypatch):
    """A 429 response on the first attempt must not propagate; the second succeeds."""
    calls = []

    def fake_simulate(tx):
        calls.append(len(calls))
        if len(calls) == 1:
            raise ConnectionError("HTTP 429 Too Many Requests")
        # Minimal successful simulate_transaction stub.
        from types import SimpleNamespace
        return SimpleNamespace(
            error=None,
            results=[SimpleNamespace(xdr=FIXTURE["config"]["xdr"])],
        )

    config = QuorumClientConfig(
        "http://127.0.0.1:1",
        NETWORK,
        FIXTURE["contractId"],
        read_retry_attempts=1,
    )
    client = QuorumClient.__new__(QuorumClient)
    client.config = config

    import stellar_sdk
    server_stub = stellar_sdk.SorobanServer.__new__(stellar_sdk.SorobanServer)
    server_stub.simulate_transaction = fake_simulate
    server_stub.close = lambda: None
    client._server = server_stub

    import quorum_sdk.client as client_module
    monkeypatch.setattr(client_module.time, "sleep", lambda _: None)

    result = client.get_config()

    assert len(calls) == 2
    assert result is not None


def test_contract_error_is_not_retried(monkeypatch):
    """A contract error (non-transient) must be raised immediately without retry."""
    calls = []

    def fake_simulate(tx):
        calls.append(1)
        from types import SimpleNamespace
        return SimpleNamespace(
            error="HostError: Error(Contract, #2)",
            results=None,
        )

    config = QuorumClientConfig(
        "http://127.0.0.1:1",
        NETWORK,
        FIXTURE["contractId"],
        read_retry_attempts=2,
    )
    client = QuorumClient.__new__(QuorumClient)
    client.config = config

    import stellar_sdk
    server_stub = stellar_sdk.SorobanServer.__new__(stellar_sdk.SorobanServer)
    server_stub.simulate_transaction = fake_simulate
    server_stub.close = lambda: None
    client._server = server_stub

    with pytest.raises(SimulationError) as exc_info:
        client.get_config()

    assert len(calls) == 1, "contract error must not trigger a retry"
    assert exc_info.value.code == 2
