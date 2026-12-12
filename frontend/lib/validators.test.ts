import { isValidAccountId, isValidContractId } from "./validators";

const CONTRACT = "CBX55KH5A2ONRB6QDJOQ6M7FSIXVTK5ZVCGP4DRSBLBKUZMTIXQBQNRR";
const ACCOUNT = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";

function transposed(value: string): string {
  const chars = value.split("");
  [chars[10], chars[11]] = [chars[11], chars[10]];
  return chars.join("");
}

describe("isValidContractId", () => {
  it("accepts a contract id with a valid checksum", () => {
    expect(isValidContractId(CONTRACT)).toBe(true);
  });

  it("rejects an account address", () => {
    expect(isValidContractId(ACCOUNT)).toBe(false);
  });

  it("rejects a transposed character", () => {
    expect(isValidContractId(transposed(CONTRACT))).toBe(false);
  });
});

describe("isValidAccountId", () => {
  it("accepts an account address with a valid checksum", () => {
    expect(isValidAccountId(ACCOUNT)).toBe(true);
  });

  it("rejects a contract id", () => {
    expect(isValidAccountId(CONTRACT)).toBe(false);
  });

  it("rejects a transposed character", () => {
    expect(isValidAccountId(transposed(ACCOUNT))).toBe(false);
  });
});
