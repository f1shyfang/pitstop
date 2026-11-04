# Publishing draft list implementation

The existing workspace drafts GET now returns a bounded page with metadata-only items. Each item contains `id`, `state`, and a six-digit UTC `updatedAt`; pages contain `items` and `nextCursor`. The parser accepts only singleton `limit` and `cursor` parameters, defaults to 50 rows, and caps pages at 100. Cursors bind to the normalized workspace and preserve the exact PostgreSQL microsecond timestamp and UUID ordering key.

The list query uses the existing workspace member transaction, selects no private placement content, and reads at most `limit + 1` rows. It includes every placement state to preserve the prior endpoint's membership. Unsupported stored timestamps or states fail closed. POST, PATCH, and detail GET retain their existing contracts. The response change from an array to a page is deliberate; current production source search found no `/drafts` GET client.

Pagination is stateless and weakly consistent across edits because `updatedAt` is mutable. Refresh the first page after creating or editing a draft. No snapshot or bounded database scan cost is promised, and this change adds no index or schema migration.

## Evidence

- The pre-change bound route returned the prior array and failed the new page assertion in `/tmp/draft-list-implementation-red.log`.
- Core parser and bound-route checks passed 12 tests; the full focused run passed 14 tests across three files in `/tmp/draft-list-implementation-focused.log`.
- The bound POST, GET, PATCH, and refreshed GET checks passed. The fixture applies publishing migrations 0007, 0015, and 0016, which the existing draft-edit route requires.
- `next typegen` and TypeScript `tsc --noEmit` passed with a dummy `DATABASE_URL`; generated `next-env.d.ts` was restored.
- Owned-file Biome checks passed. Two existing warnings remain in `bound-routes.integration.test.ts` and `repository.ts`, outside this change.
- Core implementation is committed as `c37965412d29bae3f238c752aadfeffeec97a08d`; the final runtime-guard adjustment and lifecycle test are tracked in a follow-up commit.
