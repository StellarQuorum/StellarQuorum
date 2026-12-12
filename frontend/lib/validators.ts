import { isValidAccountId as isValidAccountIdValue, isValidContractId as isValidContractIdValue } from "./env";

/** A Soroban contract ID, checksum included; an account address is not one. */
export function isValidContractId(address: string): boolean {
  return isValidContractIdValue(address);
}

/** A Stellar account address, checksum included; a contract ID is not one. */
export function isValidAccountId(address: string): boolean {
  return isValidAccountIdValue(address);
}
