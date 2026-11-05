# Production database transfer repair

5 November 2026. Base production commit `3c73281c66225b10406a5506ab9d55d893204d31`. Branch `MichaelF/reduce-database-egress-20261105`.

## Diagnosis

Production corpus summaries read every eligible post, including body, observations, patterns and model metadata, then read the workspace embedding catalog to compute counts in JavaScript. The dataset page polls corpus summaries every five seconds while visible. Corpus indexing repeats those full reads for each 64-post batch. An unchanged chat also re-fetches its full history every ten seconds.

These are confirmed sources of avoidable result transfer. They do not establish how much of the historical 5.77 GB each query caused. Production `pg_stat_statements` access returned a quota HTTP 402, and branch consumption-history access requires a paid plan. No statistics were reset. No production data or settings were changed.

The original checkout was on an older feature branch. The repair was ported to the actual deployed commit in an isolated worktree; production `readScope`, automatic library retrieval and scoped intelligence adapters remain intact. Production already guards hidden/in-flight dataset polls; that safeguard is preserved without adding a redundant polling change.

## Changes

- Compute corpus eligible/indexed counts in PostgreSQL. Retain current source eligibility and embedding workspace, model, revision and content-hash checks.
- Select only missing/stale embedding rows, with `LIMIT 64` before content leaves PostgreSQL. Preserve existing byte limits, source permission leases and commit-time revalidation.
- Poll a scoped HEAD chat status query returning version, busy state and whether stored messages reference the library. Plain unchanged chats skip history loading. Changed versions and lease expiry reload as before. Library chats always reload to recheck access, including recovery after an initially redacted read.

The SQL hash expression preserves `inspiration()` serialization for the fixed string/null pattern schema. Regression coverage includes escaped characters and Unicode, stale hashes, resume after partial failure, permission revocation, membership isolation and initially redacted library recovery. No schema migration or embedding regeneration is needed.

## Evidence

The 233-post fixture returns **293,447 bytes before and 1,282 bytes after** across the database query results used for a corpus summary. Five alternating runs per side produced identical values. Both sides returned the same imported, eligible and indexed counts. This is **99.56% less JSON-serialized database result data for this request**, not a measurement of PostgreSQL protocol traffic, end-to-end latency or actual production savings. The original path fails the new result-byte and 64-content-row gates; all updated runs pass.

The full production-base verification results are:

- Chat repository, HTTP, handler, library, allowance and component suites: **50 passed**.
- Dataset infrastructure suites: **64 passed, 6 native tests skipped** because no native test database was configured.
- Web `next typegen && tsc --noEmit` and dataset infrastructure typecheck: passed. Web typecheck used a synthetic local URL only for configuration validation and did not connect to a database.
- Changed-file formatting/lint and diff whitespace checks: passed.

Commands:

```sh
pnpm --filter @repo/web exec vitest run src/modules/chat src/components/fastlane/chat-library.test.tsx --maxWorkers=1
pnpm --filter @repo/datasets-infrastructure exec vitest run --maxWorkers=1
DATABASE_URL=postgresql://localhost/slowlane_validation_only pnpm --filter @repo/web typecheck
pnpm --filter @repo/datasets-infrastructure typecheck
```

For a repeatable result-size artifact, set `CORPUS_EGRESS_EVIDENCE` to an absolute output JSON path when running `src/corpus.test.ts`. The fixture observes actual PGlite query results. It runs no external model calls. The repeated baseline's nonzero exits are expected failures of the two newly added egress gates, not failed corpus computations.

Independent read-only review by `gpt-6.1-sol` found and then rechecked the initially redacted library recovery edge. No remaining correctness blockers were reported. No exported chat transcript was available to the reviewer; source diff and retained evidence were used.

## Still open

Not deployed. Restoring the existing Neon project's allowance remains a separate prerequisite. After restoration and release, verify signed-in workspace identity, team roster and saved-chat reopening, then compare a representative production transfer window. Library chat access checks still fetch history deliberately; this change makes no claim of eliminating their reads or of accounting for all historical transfer.
