// Proposals are read from the governance contract through QuorumClient. The
// PROPOSALS fixture below is served instead when USE_FIXTURE is on, so the UI
// runs locally without a deployment. See "Frontend data source" in the README.
import type { Proposal as ChainProposal } from "@quorum/sdk";
import type { Proposal, ProposalStatus, Vote, VoteChoice } from "./types";
import { USE_FIXTURE, createQuorumClient } from "./config";
import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";

/** Average Stellar ledger close time, used to estimate voting window dates. */
const SECONDS_PER_LEDGER = 5;


export const PROPOSALS: Proposal[] = [
  {
    id: "QIP-001",
    title: "Increase Protocol Fee to 0.05%",
    description: "This proposal increases the base protocol fee from 0.03% to 0.05% on all swaps processed through the Quorum-governed liquidity pools. The additional fee revenue will be directed 60% to the treasury and 40% to active liquidity providers.\n\nThe current fee level was set in Genesis and has not been revisited despite significant growth in protocol TVL. An increase to 0.05% aligns Quorum with comparable governance protocols in other ecosystems.\n\nAll existing fee exemptions for governance token stakers will remain in place.",
    proposer: "GABC...3XZK",
    status: "active",
    startTime: "2026-05-12T10:00:00Z",
    endTime: "2026-05-19T10:00:00Z",
    snapshotLedger: 61_284_512,
    forVotes: 842000,
    againstVotes: 124000,
    abstainVotes: 34000,
    quorumRequired: 500000,
    category: "Financial",
    kind: "Executable",
    actions: [{ description: "Update fee parameter in FeeController contract", contractAddress: "CCFEECONTROLLER...A7BX", functionName: "set_fee_bps", args: [500], allowed: true }],
    cosponsors: ["GCO...SP01", "GCO...SP02"],
    votes: [
      { voter: "GDEF...8YPQ", choice: "for", weight: 120000, timestamp: "2026-05-12T14:22:00Z" },
      { voter: "GHIJ...2WNM", choice: "for", weight: 85000, timestamp: "2026-05-13T09:15:00Z" },
      { voter: "GKLM...5TRV", choice: "against", weight: 94000, timestamp: "2026-05-13T11:40:00Z" },
      { voter: "GNOP...9QSX", choice: "for", weight: 67000, timestamp: "2026-05-14T07:30:00Z" },
      { voter: "GQRS...1ZAB", choice: "abstain", weight: 34000, timestamp: "2026-05-14T16:05:00Z" },
    ],
  },
  {
    id: "QIP-002",
    title: "Add USDC as Accepted Collateral",
    description: "This proposal adds Circle's USDC (issued on Stellar) as accepted collateral in the Quorum lending protocol. USDC would have an initial loan-to-value ratio of 90% and a liquidation threshold of 95%.\n\nUSDC is one of the most liquid assets on the Stellar network. Its inclusion as collateral would meaningfully expand borrowing capacity for users who hold USDC.\n\nThe Chainlink Stellar price feed for USDC/USD will be used for oracle pricing.",
    proposer: "GXYZ...7MKL",
    status: "passed",
    startTime: "2026-04-28T00:00:00Z",
    endTime: "2026-05-05T00:00:00Z",
    snapshotLedger: 60_918_264,
    forVotes: 1200000,
    againstVotes: 89000,
    abstainVotes: 45000,
    quorumRequired: 500000,
    category: "Financial",
    kind: "Executable",
    actions: [{ description: "Register USDC as collateral asset", contractAddress: "CCOLLATERAL...B3QW", functionName: "add_collateral_asset" }],
    votes: [
      { voter: "GAAA...1BBB", choice: "for", weight: 450000, timestamp: "2026-04-28T08:00:00Z" },
      { voter: "GCCC...3DDD", choice: "for", weight: 320000, timestamp: "2026-04-29T12:00:00Z" },
      { voter: "GEEE...5FFF", choice: "against", weight: 89000, timestamp: "2026-04-30T15:00:00Z" },
      { voter: "GGGG...7HHH", choice: "abstain", weight: 45000, timestamp: "2026-05-01T09:00:00Z" },
    ],
  },
  {
    id: "QIP-003",
    title: "Emergency Pause of XLM/USDT Pool",
    description: "An emergency proposal to pause all deposits and withdrawals from the XLM/USDT liquidity pool following the detection of abnormal price oracle behavior on May 2nd. The oracle reported a 14% price deviation over 40 minutes that does not correspond to any observed market movement.\n\nThis pause is a precautionary measure while the technical committee investigates the root cause. Existing LPs will retain their positions and continue to earn accrued fees.",
    proposer: "GSEC...2RTY",
    status: "failed",
    startTime: "2026-05-02T18:00:00Z",
    endTime: "2026-05-04T18:00:00Z",
    snapshotLedger: 61_006_880,
    forVotes: 310000,
    againstVotes: 580000,
    abstainVotes: 22000,
    quorumRequired: 200000,
    category: "Security",
    kind: "Executable",
    actions: [{ description: "Pause XLM/USDT pool", contractAddress: "CCPOOL...XLM_USDT", functionName: "set_paused" }],
    votes: [
      { voter: "GLMN...4OPQ", choice: "against", weight: 280000, timestamp: "2026-05-02T19:00:00Z" },
      { voter: "GRST...6UVW", choice: "for", weight: 200000, timestamp: "2026-05-03T07:00:00Z" },
      { voter: "GXYZ...8ABC", choice: "against", weight: 300000, timestamp: "2026-05-03T10:00:00Z" },
    ],
  },
  {
    id: "QIP-004",
    title: "Grant 50,000 XLM to Developer Guild",
    description: "This proposal authorizes a grant of 50,000 XLM from the Quorum Treasury to the Stellar Developer Guild for development of a Quorum SDK and documentation portal.\n\nDeliverables include: a TypeScript SDK for creating and submitting governance proposals, a documentation site, and three integration examples. The grant will be paid in two tranches of 25,000 XLM each.",
    proposer: "GDEV...5MNO",
    status: "active",
    startTime: "2026-05-15T00:00:00Z",
    endTime: "2026-05-22T00:00:00Z",
    snapshotLedger: 61_337_096,
    forVotes: 620000,
    againstVotes: 88000,
    abstainVotes: 56000,
    quorumRequired: 400000,
    category: "Treasury",
    kind: "Executable",
    actions: [{ description: "Transfer 25,000 XLM tranche 1", contractAddress: "CCTREASURY...M2NK", functionName: "transfer" }],
    votes: [
      { voter: "GPQR...2STU", choice: "for", weight: 300000, timestamp: "2026-05-15T08:00:00Z" },
      { voter: "GVWX...4YZA", choice: "for", weight: 200000, timestamp: "2026-05-16T10:00:00Z" },
      { voter: "GBCD...6EFG", choice: "against", weight: 88000, timestamp: "2026-05-16T14:00:00Z" },
    ],
  },
  {
    id: "QIP-005",
    title: "Upgrade Governance Contract to v2",
    description: "This proposal executes the deployment and activation of Quorum Governance Contract v2, which introduces delegation, reduced proposal threshold (10,000 → 5,000 QUORUM), 48-hour timelock before execution, and a multisig veto guardian.\n\nThe v2 contract has been audited by Sec3 and all findings have been addressed.",
    proposer: "GCORE...9TUV",
    status: "executed",
    startTime: "2026-04-01T00:00:00Z",
    endTime: "2026-04-08T00:00:00Z",
    snapshotLedger: 60_604_432,
    forVotes: 1800000,
    againstVotes: 45000,
    abstainVotes: 12000,
    quorumRequired: 500000,
    category: "Governance",
    kind: "Executable",
    actions: [
      { description: "Deploy Governance v2 contract", contractAddress: "CCGOV_V2...X7QP", functionName: "deploy" },
      { description: "Transfer governance admin to v2", contractAddress: "CCGOV_V1...A3NM", functionName: "transfer_admin" },
    ],
    votes: [
      { voter: "GWXY...2ZAB", choice: "for", weight: 900000, timestamp: "2026-04-01T09:00:00Z" },
      { voter: "GCDE...4FGH", choice: "for", weight: 600000, timestamp: "2026-04-02T11:00:00Z" },
      { voter: "GIJK...6LMN", choice: "for", weight: 300000, timestamp: "2026-04-03T14:00:00Z" },
    ],
  },
  {
    id: "QIP-006",
    title: "Remove Deprecated Oracle Integration",
    description: "This proposal removes the legacy Stellar Oracle Protocol v1 integration from the Quorum price feed system. The v1 oracle was deprecated in January 2026 when Quorum migrated to Chainlink Stellar price feeds. The v1 oracle contracts will reach end-of-life on June 1st, 2026.\n\nRemoving the v1 integration cleans up technical debt and reduces attack surface.",
    proposer: "GTECH...3WXY",
    status: "passed",
    startTime: "2026-04-20T00:00:00Z",
    endTime: "2026-04-27T00:00:00Z",
    snapshotLedger: 60_877_190,
    forVotes: 980000,
    againstVotes: 22000,
    abstainVotes: 8000,
    quorumRequired: 300000,
    category: "Technical",
    kind: "Executable",
    actions: [{ description: "Unregister v1 oracle from PriceFeed contract", contractAddress: "CCPRICEFEED...R4EW", functionName: "remove_oracle" }],
    votes: [
      { voter: "GZAB...0CDE", choice: "for", weight: 500000, timestamp: "2026-04-20T10:00:00Z" },
      { voter: "GFGH...2IJK", choice: "for", weight: 480000, timestamp: "2026-04-21T13:00:00Z" },
    ],
  },
  {
    id: "QIP-007",
    title: "Reduce Quorum Threshold to 4%",
    description: "This proposal reduces the minimum quorum threshold for standard governance proposals from 5% to 4% of circulating QUORUM supply. The current 5% threshold has become harder to reach as tokens have been more widely distributed.\n\nReducing to 4% prevents governance paralysis on important but non-controversial proposals.",
    proposer: "GCOMM...7RST",
    status: "pending",
    startTime: "2026-05-25T00:00:00Z",
    endTime: "2026-06-01T00:00:00Z",
    snapshotLedger: 61_402_776,
    forVotes: 0,
    againstVotes: 0,
    abstainVotes: 0,
    quorumRequired: 500000,
    category: "Governance",
    kind: "Signaling",
    actions: [{ description: "Update quorum parameter", contractAddress: "CCGOV_V2...X7QP", functionName: "set_quorum_bps" }],
    votes: [],
  },
  {
    id: "QIP-008",
    title: "Fund Security Audit by Trail of Bits",
    description: "This proposal allocates 120,000 XLM from the Quorum Security Reserve for a comprehensive security audit of the Quorum v2 governance contracts and lending protocol by Trail of Bits.\n\nThe protocol has grown significantly in TVL ($8.2M) and warrants a second opinion. The audit report will be published publicly.",
    proposer: "GSEC...1UVW",
    status: "failed",
    startTime: "2026-03-15T00:00:00Z",
    endTime: "2026-03-22T00:00:00Z",
    snapshotLedger: 60_551_004,
    forVotes: 390000,
    againstVotes: 620000,
    abstainVotes: 90000,
    quorumRequired: 500000,
    category: "Security",
    kind: "Executable",
    actions: [{ description: "Transfer 120,000 XLM to Trail of Bits escrow", contractAddress: "CCTREASURY...M2NK", functionName: "transfer" }],
    votes: [
      { voter: "GXYZ...9ABC", choice: "against", weight: 320000, timestamp: "2026-03-15T11:00:00Z" },
      { voter: "GDEF...1GHI", choice: "for", weight: 200000, timestamp: "2026-03-16T09:00:00Z" },
      { voter: "GJKL...3MNO", choice: "against", weight: 300000, timestamp: "2026-03-17T14:00:00Z" },
    ],
  },
  {
    id: "QIP-009",
    title: "Vetoed Treasury Withdrawal",
    description: "A treasury withdrawal was vetoed during its timelock window.",
    proposer: "GPROPOSER...9XYZ",
    status: "vetoed",
    startTime: "2026-06-01T00:00:00Z",
    endTime: "2026-06-08T00:00:00Z",
    snapshotLedger: 61_500_000,
    forVotes: 800000,
    againstVotes: 10000,
    abstainVotes: 20000,
    quorumRequired: 500000,
    category: "Treasury",
    kind: "Executable",
    actions: [],
    votes: [],
    veto: {
      guardian: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      reason: "The recipient address has not completed treasury due diligence.",
    },
  },
];

export async function getProposals(): Promise<Proposal[]> {
  if (USE_FIXTURE) return PROPOSALS;
  const client = await createQuorumClient();
  const [proposals, latestLedger] = await Promise.all([client.getAllProposals(), client.getLatestLedger()]);
  // Categories live in each proposal's metadata document (#636). Reads are
  // cached per URI, so only proposals not seen before cost a lookup.
  const categories = await Promise.all(proposals.map(p => getProposalCategory(p.metadataUri)));
  // Newest first, matching the fixture's "recent" ordering on the home page.
  return proposals.map((p, index) => toUiProposal(p, latestLedger, Date.now(), undefined, categories[index])).reverse();
}

async function fetchProposalVotes(
  client: Awaited<ReturnType<typeof createQuorumClient>>,
  proposal: ChainProposal,
): Promise<Vote[]> {
  if (!proposal || proposal.endLedger === 0) return [];
  try {
    const voteTopic = nativeToScVal("vote_cast", { type: "symbol" }).toXDR("base64");
    const proposalTopic = nativeToScVal(proposal.id, { type: "u64" }).toXDR("base64");
    const events = await (client as any).server.getEvents({
      startLedger: proposal.startLedger,
      endLedger: proposal.endLedger,
      limit: 200,
      filters: [{
        type: "contract",
        contractIds: [(client as any).config.governanceContractId],
        topics: [[voteTopic, proposalTopic]],
      }],
    });
    if (!events?.events) return [];
    return events.events
      .map((event: any) => {
        try {
          const payload = scValToNative(event.payload.value);
          if (!payload || typeof payload !== "object") return null;
          const voter = (payload as any).voter || "Unknown";
          const support = (payload as any).support ?? 0;
          const votingPower = Number((payload as any).votingPower ?? 0);
          const supportMap: Record<number, VoteChoice> = { 0: "against", 1: "for", 2: "abstain" };
          return {
            voter,
            choice: supportMap[support] ?? "for",
            weight: votingPower,
            timestamp: new Date().toISOString(),
          };
        } catch {
          return null;
        }
      })
      .filter((v: Vote | null) => v !== null);
  } catch {
    return [];
  }
}

export async function getProposalById(id: string): Promise<Proposal | undefined> {
  if (USE_FIXTURE) return PROPOSALS.find(p => p.id === id);
  const match = /^QIP-(\d+)$/.exec(id);
  if (!match) return undefined;
  const client = await createQuorumClient();
  const [proposal, latestLedger] = await Promise.all([client.getProposal(BigInt(match[1])), client.getLatestLedger()]);
  if (!proposal) return undefined;
  const [actions, cosponsors, conviction, votes] = await Promise.all([
    client.getProposalActions(proposal.id),
    client.getCosponsors(proposal.id),
    client.getConviction(proposal.id),
    fetchProposalVotes(client, proposal),
  ]);
  const actionStates = await Promise.all(actions.map(async action => ({
    description: `${action.functionName} call`,
    contractAddress: action.targetContractId,
    functionName: action.functionName,
    args: action.args,
    allowed: await client.isTargetAllowed(action.targetContractId),
  })));
  const uiProposal = {
    ...toUiProposal(proposal, latestLedger, Date.now(), conviction ?? undefined, category),
    actions: actionStates,
    cosponsors,
    votes,
  };
  if (proposal.status !== "Vetoed") return uiProposal;
  const veto = await client.getProposalVeto(proposal.id);
  return veto ? { ...uiProposal, veto: { guardian: veto.guardian, reason: veto.reason } } : uiProposal;
}

/**
 * Maps a contract proposal onto the UI shape. The contract stores no actions
 * or per-vote history, and counts time in ledgers, so those fields are filled
 * with neutral defaults and ledger-based date estimates. The category comes
 * from the proposal's metadata document (#636); callers read it with
 * getProposalCategory() and it falls back to "General".
 */
export function toUiProposal(p: ChainProposal, latestLedger: number, now = Date.now(), conviction?: Proposal["conviction"], category: string = DEFAULT_CATEGORY): Proposal {
  const ledgerTime = (ledger: number) =>
    new Date(now + (ledger - latestLedger) * SECONDS_PER_LEDGER * 1000).toISOString();
  const timelockExpiry = p.status.toLowerCase() === 'queued' && p.queueLedger > 0
    ? ledgerTime(p.queueLedger + p.timelockPeriod)
    : undefined;

  return {
    id: `QIP-${String(p.id).padStart(3, "0")}`,
    title: p.title,
    description: p.description,
    proposer: p.proposer,
    // Keep contract lifecycle states distinct so filters and badges reflect the chain.
    status: p.status === "Active"
      ? latestLedger < p.startLedger
        ? "pending"
        : latestLedger > p.endLedger
          ? "ended"
          : "active"
      : p.status.toLowerCase() as ProposalStatus,
    startTime: ledgerTime(p.startLedger),
    endTime: ledgerTime(p.endLedger),
    // The ledger a vote on this proposal is weighted by, not by the voter's
    // balance today. The voting-power preview reads the voter's balance here.
    snapshotLedger: p.snapshotLedger,
    // ponytail: raw token units; divide by the token's decimals once the UI reads them.
    forVotes: Number(p.forVotes),
    againstVotes: Number(p.againstVotes),
    abstainVotes: Number(p.abstainVotes),
    voters: p.voters,
    quorumRequired: Number(p.quorumRequired),
    category: "General",
    kind: p.kind,
    actions: [],
    votes: [],
    metadataUri: p.metadataUri || undefined,
    conviction,
    timelockExpiry,
  };
}
