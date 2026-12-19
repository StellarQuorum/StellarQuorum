// Issue #636: the contract stores no category, so the create form writes it
// into the document `metadata_uri` points to and the read path parses it back.
// The schema is documented in docs/proposal-metadata.md.

/** Category shown for proposals whose metadata is missing or unreadable. */
export const DEFAULT_CATEGORY = "General";

/** The longest category string accepted from a metadata document. */
const MAX_CATEGORY_LENGTH = 64;

/** Version 1 of the proposal metadata document. */
export interface ProposalMetadata {
  version: 1;
  category: string;
}

/**
 * Encodes metadata as a `data:application/json` URI. The contract puts no
 * length limit on `metadata_uri`, and an inline document needs no pinning or
 * hosting, so the form uses this for the small v1 document.
 */
export function encodeProposalMetadataUri(metadata: Omit<ProposalMetadata, "version">): string {
  const document: ProposalMetadata = { version: 1, category: metadata.category };
  return `data:application/json,${encodeURIComponent(JSON.stringify(document))}`;
}

/** Parses a metadata document, or returns null when it is not a usable v1 document. */
export function parseProposalMetadata(value: unknown): ProposalMetadata | null {
  if (typeof value !== "object" || value === null) return null;
  const { version, category } = value as Record<string, unknown>;
  if (version !== 1) return null;
  if (typeof category !== "string") return null;
  const trimmed = category.trim();
  if (!trimmed || trimmed.length > MAX_CATEGORY_LENGTH) return null;
  return { version: 1, category: trimmed };
}

/** Public gateway used to read `ipfs://` metadata URIs. */
const IPFS_GATEWAY = "https://ipfs.io/ipfs/";

/** Upper bound on how long one metadata fetch may take, so a slow host cannot stall a page. */
const FETCH_TIMEOUT_MS = 5_000;

async function loadMetadataDocument(uri: string, fetchImpl: typeof fetch): Promise<unknown> {
  if (uri.startsWith("data:")) {
    const comma = uri.indexOf(",");
    if (comma < 0) return null;
    const header = uri.slice(5, comma);
    if (!header.startsWith("application/json")) return null;
    const body = uri.slice(comma + 1);
    const text = header.endsWith(";base64")
      ? new TextDecoder().decode(Uint8Array.from(atob(body), char => char.charCodeAt(0)))
      : decodeURIComponent(body);
    return JSON.parse(text);
  }
  let url: string;
  if (uri.startsWith("ipfs://")) url = IPFS_GATEWAY + uri.slice("ipfs://".length);
  else if (uri.startsWith("https://")) url = uri;
  else return null;
  const signal = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
  const response = await fetchImpl(url, { signal });
  if (!response.ok) return null;
  return response.json();
}

const metadataCache = new Map<string, Promise<ProposalMetadata | null>>();

/**
 * Reads and parses the metadata a proposal's `metadata_uri` points to.
 *
 * Results are cached per URI: proposal metadata is immutable once created, so
 * one read per URI serves every later page load in this process. Anything
 * unreadable resolves to null rather than failing the proposal read.
 */
export function getProposalMetadata(uri: string | undefined, fetchImpl: typeof fetch = fetch): Promise<ProposalMetadata | null> {
  if (!uri) return Promise.resolve(null);
  let cached = metadataCache.get(uri);
  if (!cached) {
    // A failed read (network error, bad JSON) is not cached, so the next
    // read tries again; a document that parses but is not v1 is.
    cached = loadMetadataDocument(uri, fetchImpl).then(parseProposalMetadata, () => {
      metadataCache.delete(uri);
      return null;
    });
    metadataCache.set(uri, cached);
  }
  return cached;
}

/** The category recorded in a proposal's metadata, or `General`. */
export async function getProposalCategory(uri: string | undefined, fetchImpl?: typeof fetch): Promise<string> {
  const metadata = await getProposalMetadata(uri, fetchImpl);
  return metadata?.category ?? DEFAULT_CATEGORY;
}

/** Drops cached metadata. For tests. */
export function clearProposalMetadataCache(): void {
  metadataCache.clear();
}
