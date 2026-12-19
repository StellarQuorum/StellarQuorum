/**
 * Address truncation with customizable lead/tail lengths.
 * `GABC...3XZK` — the form every address in the fixture takes, so a
 * table never mixes two truncation styles.
 *
 * A value no longer than the result is returned untouched. That is what keeps
 * the fixture's already-shortened addresses intact, and it is also the honest
 * answer for a short id: truncating "CCAB" to "CCAB" would be noise.
 */
export function truncateAddress(address: string, lead = 4, tail = 4): string {
  if (address.length <= lead + tail + 3) return address;
  return `${address.slice(0, lead)}...${address.slice(-tail)}`;
}
