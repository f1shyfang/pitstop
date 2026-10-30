# Brand Kit integration verification, 30 October 2026

## Scope

PR #24 adds persistent Brand knowledge, products, media associations, and explicit website refresh jobs. It captures immutable Brand snapshots for Planning and Creative text consumers. The PR targets main and does not merge or deploy the change.

Current main is included without rewriting the Brand branch. Conflict resolution preserves main's Creative approval and quota gates, Planning relay observation and settlement fences, canonical request hashing, and user audit attribution.

## Migration history

The journal retains main's canonical entries 0000 through 0006 unchanged. Brand SQL 0013 is the next entry at index 7 with a later timestamp. Snapshot 0007 is generated from current schema and links to main's snapshot 0006. The old reconstructed journal entries are removed. SQL 0013 remains byte-identical.

Fresh installation and upgrade from all seven main migrations pass PGlite tests. The upgrade preserves chats and repairs duplicate active refresh jobs while fencing old workers. Drizzle generation reports no schema changes. The dedicated native CI workflow uses PostgreSQL 16 with pgvector to execute the canonical prefix.

## Local verification

- Brand passes 179 tests with native PostgreSQL enabled. The opt-in public extractor test is skipped.
- Creative passes 264 tests. Twenty-two native or external tests are skipped in this local run.
- Planning's focused capture, review, relay, and repository suite passes 59 tests with one skip.
- Migration reconciliation passes seven focused tests.
- Native Planning repository and relay concurrency fixtures pass all 15 tests after adopting the production SQL adapter and current candidate observation contract.
- The manifest lookup test passes without changing native authority hashes. The actor-provisioning pin-verification control passes when run alone through pnpm.
- The streamed JSON regression and reload-safe error tests pass seven tests. Validation status 413 now retains the shared API envelope.
- Type generation and TypeScript checking pass. Biome reports no errors after formatting the generated snapshot.
- Independent source review found no confirmed correctness, security, data, or billing blocker.

The full local test run is incomplete. It recorded two Identity/auth fixture failures before disk exhaustion interrupted the run. The initial actor-provisioning fixture failure used a direct Vitest invocation without pnpm toolchain metadata. Its unchanged control later passed alone through pnpm. The actor-preferences ordinary lookup test now permits unrelated script additions, while opt-in native authority still checks the original frozen hashes. CI runs one test worker without changing assertions, test selection, or timeout bounds. The default local build could not resolve dependencies outside its Turbopack root after dependencies were shared to save disk. A webpack build then failed with ENOSPC. Hosted checks must provide the full-suite and default-build result.

## Capability limits

Creative Brand media provider inputs remain unavailable before preparation or billing. Planning campaign verification adapters remain unavailable where not configured. Missing storage, private previews, decoder support, and refresh scheduling report unavailable. A production refresh schedule requires explicit configuration and an authenticated runner.

These local tests do not establish signed-in browser acceptance, real storage and decoder acceptance, paid provider acceptance, production migration adoption, or deployment readiness. Production migration execution must retain the documented worker-pause and database-ledger reconciliation requirements.
