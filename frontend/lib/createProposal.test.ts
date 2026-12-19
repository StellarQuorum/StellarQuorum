import { buildProposalTransaction, formatProposalSubmissionError, parseCosponsors, submitProposal } from "./createProposal";
import { clearProposalMetadataCache, getProposalCategory } from "./proposal-metadata";

describe("submitProposal", () => {
  it("signs, waits for confirmation, and returns the created proposal id", async () => {
    const client = {
      getProposalCount: jest.fn().mockResolvedValueOnce(2n).mockResolvedValueOnce(3n),
      buildCreateProposal: jest.fn().mockResolvedValue("unsigned"),
      submitAndWait: jest.fn().mockResolvedValue({ txHash: "abc" }),
      getProposal: jest.fn().mockResolvedValue({ proposer: "GPROPOSER", title: "Title", description: "Body" }),
    };
    const wallet = { signTransaction: jest.fn().mockResolvedValue("signed") };
    await expect(submitProposal(client as never, wallet as never, "GPROPOSER", { title: "Title", description: "Body" }))
      .resolves.toEqual({ id: 3n, transactionHash: "abc" });
    expect(client.submitAndWait).toHaveBeenCalledWith("signed");
  });

  // Issue #636: the category is written to metadata_uri instead of being dropped.
  it("stores the category in the metadata URI", async () => {
    clearProposalMetadataCache();
    const client = { buildCreateProposal: jest.fn().mockResolvedValue("unsigned") };
    await buildProposalTransaction(client as never, "GPROPOSER", { title: "T", description: "D", category: "Treasury" });
    const metadataUri = client.buildCreateProposal.mock.calls[0][3];
    await expect(getProposalCategory(metadataUri)).resolves.toBe("Treasury");
  });
});

// Issue #637: each proposal type goes to its own contract constructor.
describe("buildProposalTransaction", () => {
  const client = () => ({
    buildCreateProposal: jest.fn().mockResolvedValue("standard"),
    buildCreateSignalingProposal: jest.fn().mockResolvedValue("signaling"),
    buildCreateConvictionProposal: jest.fn().mockResolvedValue("conviction"),
    buildCreateCosponsoredProposal: jest.fn().mockResolvedValue("cosponsored"),
  });

  it.each(["standard", "signaling", "conviction"] as const)("builds a %s proposal", async proposalType => {
    const mock = client();
    await expect(buildProposalTransaction(mock as never, "GP", { title: "T", description: "D", proposalType })).resolves.toBe(proposalType);
  });

  it("passes co-sponsors to create_cosponsored_proposal", async () => {
    const mock = client();
    await buildProposalTransaction(mock as never, "GP", { title: "T", description: "D", proposalType: "cosponsored", cosponsors: ["GC1", "GC2"] });
    expect(mock.buildCreateCosponsoredProposal).toHaveBeenCalledWith("GP", ["GC1", "GC2"], "T", "D", "");
  });

  it("refuses a co-sponsored proposal without co-sponsors", async () => {
    await expect(buildProposalTransaction(client() as never, "GP", { title: "T", description: "D", proposalType: "cosponsored" })).rejects.toThrow("co-sponsor");
  });
});

describe("parseCosponsors", () => {
  it("splits on commas, spaces and new lines and drops duplicates", () => {
    expect(parseCosponsors("GA, GB\nGC  GA\n")).toEqual(["GA", "GB", "GC"]);
  });
});

describe("formatProposalSubmissionError", () => {
  it.each([
    [9, "The proposer is below the proposal threshold"],
    [33, "The proposer is still on cooldown"],
    [30, "The proposer deposit is insufficient"],
  ] as const)("formats contract error %i", (code, message) => {
    expect(formatProposalSubmissionError({ code })).toBe(message);
    expect(formatProposalSubmissionError({ contractErrorCode: code })).toBe(message);
  });
});
