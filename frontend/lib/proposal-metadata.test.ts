import {
  DEFAULT_CATEGORY,
  clearProposalMetadataCache,
  encodeProposalMetadataUri,
  getProposalCategory,
  getProposalMetadata,
  parseProposalMetadata,
} from "./proposal-metadata";

// Issue #636: the chosen category round-trips through metadata_uri.
beforeEach(() => clearProposalMetadataCache());

describe("parseProposalMetadata", () => {
  it("accepts a v1 document", () => {
    expect(parseProposalMetadata({ version: 1, category: " Treasury " })).toEqual({ version: 1, category: "Treasury" });
  });

  it.each([null, "x", {}, { version: 2, category: "Treasury" }, { version: 1, category: "" }, { version: 1, category: 5 }, { version: 1, category: "x".repeat(65) }])(
    "rejects %p",
    value => expect(parseProposalMetadata(value)).toBeNull(),
  );
});

describe("getProposalCategory", () => {
  it("reads back the category written by encodeProposalMetadataUri", async () => {
    const uri = encodeProposalMetadataUri({ category: "Security" });
    expect(uri.startsWith("data:application/json,")).toBe(true);
    await expect(getProposalCategory(uri)).resolves.toBe("Security");
  });

  it("reads a base64 data URI", async () => {
    const uri = `data:application/json;base64,${btoa(JSON.stringify({ version: 1, category: "Technical" }))}`;
    await expect(getProposalCategory(uri)).resolves.toBe("Technical");
  });

  it("falls back to General for empty, malformed or unsupported URIs", async () => {
    await expect(getProposalCategory(undefined)).resolves.toBe(DEFAULT_CATEGORY);
    await expect(getProposalCategory("")).resolves.toBe(DEFAULT_CATEGORY);
    await expect(getProposalCategory("data:application/json,{not json")).resolves.toBe(DEFAULT_CATEGORY);
    await expect(getProposalCategory("http://insecure.example/meta.json")).resolves.toBe(DEFAULT_CATEGORY);
  });

  it("fetches https and ipfs URIs once and caches the result", async () => {
    const fetchImpl = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ version: 1, category: "Treasury" }) });
    await expect(getProposalCategory("https://example.com/meta.json", fetchImpl)).resolves.toBe("Treasury");
    await expect(getProposalCategory("https://example.com/meta.json", fetchImpl)).resolves.toBe("Treasury");
    await expect(getProposalCategory("ipfs://bafy123", fetchImpl)).resolves.toBe("Treasury");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][0]).toBe("https://ipfs.io/ipfs/bafy123");
  });

  it("falls back to General when the fetch fails", async () => {
    const fetchImpl = jest.fn().mockRejectedValue(new Error("offline"));
    await expect(getProposalMetadata("https://example.com/down.json", fetchImpl)).resolves.toBeNull();
    await expect(getProposalCategory("https://example.com/down.json", fetchImpl)).resolves.toBe(DEFAULT_CATEGORY);
  });
});
