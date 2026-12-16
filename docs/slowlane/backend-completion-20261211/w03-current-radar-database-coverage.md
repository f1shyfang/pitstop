# Radar database coverage

Two opt-in database scenarios stopped at the first competitor creation. The route harness loaded only the early Identity and Intelligence tables and returned 500. The controller harness had no current owner context or capacity binding and returned 503. The same failures occurred on earlier main commits and the corresponding feature branches. The original failures remain in [the evidence archive](evidence/w03-current-radar-database-coverage).

## What the tests exercise

- The bound route uses the actual Identity membership transaction. Its historical Pilot grant lacks competitor capacity, so the first request is unavailable and creates no row. The verified owner recovers capacity, replays that command, then creates the competitor with the original key. The scenario checks one audit, identical replay, body conflict, member read, forbidden write, revoked read and an authorized empty worker run. Session identity and the pool binding are controlled. Any provider request fails the test.
- The controller still applies the original 0004 payload against minimal shared authorities in a separate schema. The expected workspace foreign key rejects an orphan. The rest of the scenario exercises the full registered history with two real workspaces, current membership, capacity recovery, research races, audience edits, manual evidence and erasure. Research reservations and provider results are controlled. Manual privacy readiness is explicit in this test only.
- Expiry cannot turn an original competitor command into a new allocation. The test checks that a legacy committed receipt needs reconciliation, a scrubbed one stays blocked, neither creates a competitor and both keep their sources. The same two keys on ordinary manual evidence commands expire independently. New evidence succeeds and replaces only the ordinary sources.

## Verification and limits

At `0e8e133bc94df30e8fe1c272457a9277d85e5495` on `69981b47078e57c37b82efc95419d8ed796e8a03`, route generation, TypeScript, scoped Biome and actionlint passed. Portable Vitest passed 377 checks across 20 files. Five gated cases in three files ran separately. The two repaired PostgreSQL scenarios passed alone, then passed again within 33 checks in four suites including the three gated capacity checks. All ran sequentially against a dedicated loopback PostgreSQL 17 allocation with 45 registered migrations. Preflight and cleanup matched with zero other connections and zero private schemas. Counts overlap.

Independent review verified the three changed paths, both sets of 45 migration digests and both schema removals. It also checked 32 combinations of the extracted environment guards and reran actionlint. It did not run the database. The archive binds 16 logs by raw and compressed SHA-256 and hashes all three sources. Intermediate failures include missing capacity before recovery and the obsolete assumption that original owner receipts could expire.

The existing research CI step keeps its previous 18 test paths and adds these two. It explicitly confirms the disposable target. A required run fails during collection if confirmation is absent, the database URL is absent or the two fixture URLs disagree. The shared fixture independently checks the actual database identity. No runtime permission, accounting behavior, schema, provider or activation changed.
