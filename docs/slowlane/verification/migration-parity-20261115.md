# Native migration and typed-schema reconciliation

The registered chain through `0023_pilot_research_protocol` has 18 entries. Its applied SQL bytes, journal tags and timestamps are unchanged. The corrected current typed union matches the native catalog: 203 tables, four enums, 1,176 representable constraints, 532 indexes and the owned sequence. This is a representable-schema result; SQL-only routines, triggers and deferred behavior have separate evidence.

## What was repaired

Native comparison exposed missing or incorrectly named timestamp columns, missing Creative tenant data, Publishing date columns modeled as text, a historical unused Performance column, missing composite unique constraints, and widespread constraint/index drift. Ten schema files now describe the canonical objects. Existing TypeScript column/property contracts were retained except the proven unused `performance_conversion_revisions.conversion_source_event_id` phantom; the legitimate adjustments field remains.

The mechanical proposal tool produces a disposable copied source tree and a per-object change ledger before adoption. Its native inputs include ordered columns, PK/UNIQUE/FK/check definitions, FK actions, index predicates, sort/null ordering and ownership. It rejects unsupported shapes rather than silently omitting them.

Historical snapshots were audited independently against each immutable SQL prefix. Snapshots 0000–0002 passed unchanged. Snapshots 0003–0005 omitted the owner-membership FK structure. Snapshots 0006–0007 could not create six FKs; 0008–0016 additionally contained the invalid Billing usage check and could not create its table. A no-op generation against those old declarations was not catalog proof.

Snapshots 0003–0016 were reconstructed from their respective native prefixes. Snapshot 0017 was regenerated from the actual current production union and the real reconstructed 0016 parent. All IDs and parent links are actual Drizzle CLI output. Original snapshots 0000–0002 remain byte-identical. No final schema was copied into earlier history, and no generated diagnostic SQL or temporary journal was adopted.

Repository formatting changes only JSON whitespace; parsed values and IDs are checked against raw CLI artifacts, with raw and formatted hashes retained. Snapshots 0000–0002 are excluded from this formatting step.

The existing SQL-only `0021_pilot_competitor_archive_lineage` migration changes a function without changing representable metadata. Drizzle's genuine `--custom` mode recorded that existing prefix's next metadata identity; its temporary empty SQL was not adopted. This is reconstructed metadata with measured prefix parity, not a claim to have recovered original historical generation IDs or dates.

## Comparison rules and limits

Every registered prefix passed native comparison after reconstruction, with zero failed model DDL statements and zero semantic differences. Physical column order is retained in evidence and excluded from named-column equivalence. Missing objects, object names/kinds, column types/defaults/nullability, composite pairings, FK actions, enum order and index properties remain checked.

Current native reports also pin the actual config-listed schemas, transitive local imports, workspace export maps, compiler aliases, bigint hook, lockfile, generator binary and parity tools/tests, including untracked source. Hashes and the tool input set are captured before generation and asserted unchanged after the proof. Unrelated application files are excluded. Git head/diff information is supplementary and cannot substitute for this input manifest.

PostgreSQL can deparse an array coercion differently after reparsing it. Differing same-name check/index definitions are therefore reparsed by PostgreSQL against the same empty model tables, only after column/type/default/collation/enum and prerequisite-function equality. Raw definitions and individual parser receipts are retained. Negative controls change a check bound and an index predicate and require both differences to remain visible. There is no regex algebra or blanket missing-constraint allowance.

Installed Drizzle Kit 0.31.11 emits two Billing FKs before the unique index they reference. Schema comparison materializes indexes before FK additions and records this adjustment. `SCHEMA_PARITY_RAW_GENERATION=true` retains the raw-order failure. A catalog pass does not certify that this raw freshly generated SQL is executable. The unchanged registered SQL is the migration authority and passes the genuine migration CLI rehearsal.

The current catalog also contains nine deferred FKs, 41 constraint-trigger records, 76 non-extension routines and 123 noninternal triggers. Their definitions and flags remain in the unsupported-semantics ledger. Generation cannot certify their behavior. Identity, Research, Billing and Publishing native behavior evidence must be mapped separately; an inventory or model no-op does not close an uncovered behavior case.

## Guarded commands

`db:generate` validates the existing registered baseline before invoking the genuine CLI. Its receipt binds every registered SQL hash/timestamp, snapshot ancestry, current model fingerprint and native negative controls. The historical receipt additionally binds every prefix's snapshot fingerprint and actual ID/parent to its native report and the all-prefix report digest. Modifying an older snapshot while leaving the latest snapshot unchanged is rejected. Prospective source edits remain allowed; a newly registered prefix requires a new native baseline before another generation. Schema/config/output overrides cannot bypass this wrapper. A second isolated real CLI serialization verifies that generation actually registered the source model, including when Kit reports an error with exit status zero.

`db:migrate` loads the actual default configuration and admits only an empty database or an exact known hash/timestamp prefix. Missing, unknown, duplicate, malformed or inconsistent history is rejected. A reserved read-only session holds a database/schema/table advisory lock through preflight, genuine Kit execution and full-prefix postflight. Cooperating source versions serialize; a stale source cannot silently accept a newer ledger. Direct administrator changes are not claimed to participate in that lock. Unknown production history is never automatically adopted.

Native wrapper evidence covers fresh 18-entry migration, rerun, unknown history rejected before the child, populated two-entry upgrade preserving a legacy user, atomic rollback across pending DDL on a deliberate failure, corrected unapplied retry to 20 entries, and idempotent rerun. Separate two-session tests verify both source-order races and lock cleanup. No production migration or ledger adoption was performed.

## Reproduction

Use explicitly owned disposable PostgreSQL allocations with `vector` and `pgcrypto` already in `public`. Set `SCHEMA_PARITY_CANONICAL_DATABASE_URL` to the read-only canonical rehearsal and `SCHEMA_PARITY_MODEL_DATABASE_URL` to a distinct writable rehearsal database. Set `DATABASE_URL` and `DATABASE_URL_UNPOOLED` to that owned canonical URL too: the CLI generation subprocess loads shared environment validation. `NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST` pins each connection's database, role, loopback address, port, data directory, server version and OID. The helper verifies the actual identity; there is no production URL fallback.

```sh
pnpm --filter @repo/web exec vitest run \
  src/lib/db/schema-parity.postgres.integration.test.ts \
  --maxWorkers=1 --fileParallelism=false --passWithNoTests=false

SCHEMA_PARITY_HISTORY_EVIDENCE_DIRECTORY=/tmp/new-prefix-audit \
  pnpm --filter @repo/web exec tsx src/lib/db/schema-parity-history-audit.ts

SCHEMA_PARITY_HISTORY_RECONSTRUCTION_DIRECTORY=/tmp/new-prefix-proposal \
  pnpm --filter @repo/web exec tsx src/lib/db/schema-parity-history-reconstruction.ts
```

Set `SCHEMA_PARITY_NATIVE_REQUIRED=true` for a required native gate. Evidence directories must be new. Reconstruction writes proposals only; review and copy only the intended snapshots after before/generated hash checks. Preserve canonical SQL, journal and already-proven original snapshots.

The baseline recorder requires explicit native artifacts:

```sh
SCHEMA_PARITY_NATIVE_REPORT=/path/to/parity-catalog-report.json \
SCHEMA_PARITY_GENERATED_SNAPSHOT=/path/to/parity-generated-snapshot.json \
SCHEMA_PARITY_REGISTERED_SNAPSHOT=/path/to/meta/0017_snapshot.json \
SCHEMA_PARITY_HISTORY_AUDIT=/path/to/reconstruction-complete.json \
SCHEMA_PARITY_HISTORY_REPORT_DIRECTORY=/path/to/native-audit \
SCHEMA_PARITY_BASELINE_OUTPUT=/tmp/new-native-baseline.json \
  pnpm --filter @repo/web exec tsx \
  src/lib/db/schema-parity-generation-guard.ts --record
```

The registered-snapshot directory must contain the complete candidate chain. The recorder verifies each native-tested snapshot artifact, SQL prefix and parent before producing the receipt. The checked-in `apps/web/drizzle-native-baseline.json` is the admitted receipt. Local receipts and raw catalogs are retained under `/tmp/slowlane-evidence-20261115`; reconstruction provenance is under `/tmp/slowlane-parity-history-reconstruction-r1`. Source pins, command output, original/generated hashes and independent adopted-history replay are recorded there. These paths identify this rehearsal, not permanent runtime dependencies.
