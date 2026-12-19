# Proposal metadata

The governance contract stores a free-form `metadata_uri` string with every
proposal. The frontend uses it to carry data the contract does not store,
starting with the proposal's category (issue #636).

## Where the document lives

`metadata_uri` may be:

| Scheme | How it is read |
| --- | --- |
| `data:application/json,<url-encoded JSON>` | Decoded in place. The Create Proposal form writes this form. |
| `data:application/json;base64,<base64 JSON>` | Decoded in place. |
| `https://…` | Fetched with a 5 second timeout. |
| `ipfs://<cid>` | Fetched through `https://ipfs.io/ipfs/<cid>`. |

Any other scheme, an empty string, a failed fetch or a document that does not
match the schema is treated as "no metadata".

The contract puts no length limit on `metadata_uri`, so the small v1 document
is stored inline as a `data:` URI and needs no pinning or hosting.

## Schema (version 1)

```json
{
  "version": 1,
  "category": "Treasury"
}
```

| Field | Type | Rules |
| --- | --- | --- |
| `version` | number | Must be `1`. Documents with any other version are ignored. |
| `category` | string | Required. Trimmed; 1–64 characters. Shown as the proposal's category badge and used by the category filter. |

Fields not listed here are ignored, so later versions can add fields
(for example a discussion link) without breaking older readers. A change to
the meaning of an existing field must bump `version`.

## Reading it back

`getProposals()` and `getProposalById()` in `frontend/lib/proposals.ts` read
each proposal's metadata with `getProposalCategory()` from
`frontend/lib/proposal-metadata.ts`. Results are cached per URI for the life
of the process, since a proposal's `metadata_uri` cannot change after
creation. Failed reads are not cached and are retried on the next read.
Proposals without readable metadata fall back to the `General` category.
