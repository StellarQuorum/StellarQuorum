import type { QuorumClient } from "@quorum/sdk";
import type { WalletAdapter } from "@/lib/wallets/types";
import { encodeProposalMetadataUri } from "@/lib/proposal-metadata";

/**
 * The four proposal constructors the governance contract exposes (#637).
 * - standard: executable proposal, `create_proposal`
 * - signaling: records a position, never executes, `create_signaling_proposal`
 * - conviction: support accrues with time held, `create_conviction_proposal`
 * - cosponsored: executable, every co-sponsor signs the same transaction,
 *   `create_cosponsored_proposal`
 */
export type ProposalType = "standard" | "signaling" | "conviction" | "cosponsored";

export const PROPOSAL_TYPES: readonly ProposalType[] = ["standard", "signaling", "conviction", "cosponsored"];

export interface ProposalDraft {
  title: string;
  description: string;
  /** Stored in the metadata document (#636). Omitted means no metadata. */
  category?: string;
  /** Defaults to "standard". */
  proposalType?: ProposalType;
  /** Co-sponsor addresses, for the "cosponsored" type only. */
  cosponsors?: string[];
}

/** Builds the unsigned transaction for the draft's proposal type. */
export async function buildProposalTransaction(
  client: QuorumClient,
  proposer: string,
  draft: ProposalDraft,
): Promise<string> {
  const metadataUri = draft.category ? encodeProposalMetadataUri({ category: draft.category }) : "";
  switch (draft.proposalType ?? "standard") {
    case "signaling":
      return client.buildCreateSignalingProposal(proposer, draft.title, draft.description, metadataUri);
    case "conviction":
      return client.buildCreateConvictionProposal(proposer, draft.title, draft.description, metadataUri);
    case "cosponsored": {
      const cosponsors = draft.cosponsors ?? [];
      if (cosponsors.length === 0) throw new Error("A co-sponsored proposal needs at least one co-sponsor address.");
      return client.buildCreateCosponsoredProposal(proposer, cosponsors, draft.title, draft.description, metadataUri);
    }
    default:
      return client.buildCreateProposal(proposer, draft.title, draft.description, metadataUri);
  }
}

/**
 * Submits a transaction that has already been signed by everyone it needs,
 * then finds the proposal it created. `previousCount` is the proposal count
 * read before the transaction was built.
 */
export async function submitSignedProposal(
  client: QuorumClient,
  proposer: string,
  draft: ProposalDraft,
  signedXdr: string,
  previousCount: bigint,
): Promise<{ id: bigint; transactionHash: string }> {
  const confirmation = await client.submitAndWait(signedXdr);
  const currentCount = await client.getProposalCount();
  for (let id = previousCount + BigInt(1); id <= currentCount; id++) {
    const proposal = await client.getProposal(id);
    if (proposal?.proposer === proposer && proposal.title === draft.title && proposal.description === draft.description) {
      return { id, transactionHash: confirmation.txHash };
    }
  }
  throw new Error(`Transaction ${confirmation.txHash} confirmed, but the created proposal could not be located.`);
}

/** Builds, signs with the proposer's wallet, submits and locates a proposal. */
export async function submitProposal(
  client: QuorumClient,
  wallet: WalletAdapter,
  proposer: string,
  draft: ProposalDraft,
): Promise<{ id: bigint; transactionHash: string }> {
  const previousCount = await client.getProposalCount();
  const xdr = await buildProposalTransaction(client, proposer, draft);
  const signed = await wallet.signTransaction(xdr);
  return submitSignedProposal(client, proposer, draft, signed, previousCount);
}

/** Splits the co-sponsor field (commas, spaces or new lines) into addresses. */
export function parseCosponsors(value: string): string[] {
  return [...new Set(value.split(/[\s,]+/).map(entry => entry.trim()).filter(Boolean))];
}

export function formatProposalSubmissionError(error: unknown): string {
  const failure = error as { code?: unknown; contractErrorCode?: unknown } | null;
  const code = typeof failure?.code === "number" ? failure.code : failure?.contractErrorCode;
  const messages: Record<number, string> = {
    9: "The proposer is below the proposal threshold",
    30: "The proposer deposit is insufficient",
    33: "The proposer is still on cooldown",
  };
  if (typeof code === "number" && messages[code]) return messages[code];
  return error instanceof Error ? error.message : String(error);
}
