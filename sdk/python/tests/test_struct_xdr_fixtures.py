"""Issue #665: struct XDR fixture decoder tests for the Python SDK.

Every struct in sdk/test/fixtures/struct-xdr.json is decoded via
stellar_sdk.scval.to_native() and its field names are compared against the
fixture's ``fields`` list.  When a contract struct gains, loses or renames a
field the fixture script must be re-run and the updated fixture committed,
which causes this test to fail until the Python decoder (models.py) is also
updated.  That is exactly the guard issue #665 asks for.

The fixture is shared with the TypeScript decoder tests (sdk/test/struct-xdr-
fixtures.test.ts), so a single change to the script breaks both SDKs.
"""

import json
from dataclasses import fields as dataclass_fields
from pathlib import Path

import pytest
from stellar_sdk import scval, xdr

from quorum_sdk.models import Config as GovernanceConfig
from quorum_sdk.models import GovernanceStats, Proposal

# Fixture is at sdk/test/fixtures/struct-xdr.json — two levels up from here.
FIXTURE_PATH = (
    Path(__file__).resolve().parents[3] / "test" / "fixtures" / "struct-xdr.json"
)
FIXTURE = json.loads(FIXTURE_PATH.read_text())
STRUCTS = FIXTURE["structs"]


def decode(b64: str) -> dict:
    """Decode an XDR base64 string to a plain Python dict via to_native."""
    val = xdr.SCVal.from_xdr(b64)
    native = scval.to_native(val)
    assert isinstance(native, dict), f"Expected a struct (dict), got {type(native)}"
    # stellar-sdk returns Address objects for address fields; convert to str.
    result = {}
    for k, v in native.items():
        from stellar_sdk import Address as SdkAddress

        result[k] = v.address if isinstance(v, SdkAddress) else v
    return result


# ---------------------------------------------------------------------------
# Proposal
# ---------------------------------------------------------------------------


class TestProposalFixture:
    entry = STRUCTS["Proposal"]

    def test_field_names_match_fixture(self):
        decoded = decode(self.entry["xdr"])
        assert sorted(decoded.keys()) == sorted(self.entry["fields"])

    def test_all_fixture_fields_present(self):
        """Guard: every field in the fixture must be present in the decoded dict."""
        decoded = decode(self.entry["xdr"])
        for field in self.entry["fields"]:
            assert field in decoded, f"Field '{field}' missing from decoded Proposal"

    def test_sample_values(self):
        decoded = decode(self.entry["xdr"])
        assert decoded["id"] == 1
        assert decoded["title"] == "Sample Proposal"
        assert decoded["for_votes"] == 1000
        assert decoded["against_votes"] == 200
        assert decoded["abstain_votes"] == 50
        # status is an enum variant — to_native returns a list e.g. ['Active']
        assert decoded["status"] == ["Active"]

    def test_proposal_dataclass_fields_match_fixture(self):
        """The Proposal dataclass must have the same fields as the fixture.

        If a field is added to the contract without updating models.py the
        dataclass constructor will raise on incomplete kwargs, and this test
        will catch the mismatch directly.
        """
        dataclass_field_names = sorted(
            f.name for f in dataclass_fields(Proposal)
        )
        fixture_field_names = sorted(self.entry["fields"])
        assert dataclass_field_names == fixture_field_names, (
            "Proposal dataclass fields differ from the struct-xdr fixture.\n"
            f"Dataclass: {dataclass_field_names}\n"
            f"Fixture:   {fixture_field_names}"
        )


# ---------------------------------------------------------------------------
# GovernanceStats
# ---------------------------------------------------------------------------


class TestGovernanceStatsFixture:
    entry = STRUCTS["GovernanceStats"]

    def test_field_names_match_fixture(self):
        decoded = decode(self.entry["xdr"])
        assert sorted(decoded.keys()) == sorted(self.entry["fields"])

    def test_all_fixture_fields_present(self):
        decoded = decode(self.entry["xdr"])
        for field in self.entry["fields"]:
            assert field in decoded, f"Field '{field}' missing from decoded GovernanceStats"

    def test_sample_values(self):
        decoded = decode(self.entry["xdr"])
        assert decoded["total_proposals"] == 10
        assert decoded["active"] == 2
        assert decoded["queued"] == 1
        assert decoded["executed"] == 3
        assert decoded["failed"] == 1
        assert decoded["cancelled"] == 1
        assert decoded["expired"] == 1
        assert decoded["vetoed"] == 1
        assert decoded["votes_cast"] == 42

    def test_governance_stats_dataclass_fields_match_fixture(self):
        """The GovernanceStats dataclass must have the same fields as the fixture.

        The Python SDK uses snake_case field names (active, not active_proposals)
        matching the contract struct, so this check catches the
        getGovernanceStats() active_proposals bug described in issue #665.
        """
        dataclass_field_names = sorted(
            f.name for f in dataclass_fields(GovernanceStats)
        )
        fixture_field_names = sorted(self.entry["fields"])
        assert dataclass_field_names == fixture_field_names, (
            "GovernanceStats dataclass fields differ from the struct-xdr fixture.\n"
            f"Dataclass: {dataclass_field_names}\n"
            f"Fixture:   {fixture_field_names}"
        )


# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------


class TestConfigFixture:
    entry = STRUCTS["Config"]

    def test_field_names_match_fixture(self):
        decoded = decode(self.entry["xdr"])
        assert sorted(decoded.keys()) == sorted(self.entry["fields"])

    def test_all_fixture_fields_present(self):
        decoded = decode(self.entry["xdr"])
        for field in self.entry["fields"]:
            assert field in decoded, f"Field '{field}' missing from decoded Config"

    def test_sample_values(self):
        decoded = decode(self.entry["xdr"])
        assert decoded["quorum_bps"] == 5000
        assert decoded["voting_period"] == 100
        assert decoded["timelock_period"] == 10
        assert decoded["proposal_threshold"] == 9007199254740993
        assert decoded["paused"] is False


# ---------------------------------------------------------------------------
# ConvictionTally
# ---------------------------------------------------------------------------


class TestConvictionTallyFixture:
    entry = STRUCTS["ConvictionTally"]

    def test_field_names_match_fixture(self):
        decoded = decode(self.entry["xdr"])
        assert sorted(decoded.keys()) == sorted(self.entry["fields"])

    def test_all_fixture_fields_present(self):
        decoded = decode(self.entry["xdr"])
        for field in self.entry["fields"]:
            assert field in decoded, f"Field '{field}' missing from decoded ConvictionTally"

    def test_sample_values(self):
        decoded = decode(self.entry["xdr"])
        assert decoded["for_conviction"] == 800
        assert decoded["against_conviction"] == 200
        assert decoded["updated_ledger"] == 1050


# ---------------------------------------------------------------------------
# ProposalSummary
# ---------------------------------------------------------------------------


class TestProposalSummaryFixture:
    entry = STRUCTS["ProposalSummary"]

    def test_field_names_match_fixture(self):
        decoded = decode(self.entry["xdr"])
        assert sorted(decoded.keys()) == sorted(self.entry["fields"])

    def test_all_fixture_fields_present(self):
        decoded = decode(self.entry["xdr"])
        for field in self.entry["fields"]:
            assert field in decoded, f"Field '{field}' missing from decoded ProposalSummary"

    def test_sample_values(self):
        decoded = decode(self.entry["xdr"])
        assert decoded["id"] == 1
        assert decoded["title"] == "Summary Proposal"
        assert decoded["status"] == ["Active"]
        assert decoded["kind"] == ["Executable"]
