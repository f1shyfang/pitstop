# Integration metadata recovery harness — 2026-10-26

## Scope and evidence pin

This harness is isolated on `MichaelF/slowlane-metadata-recovery-20261026`, based on integration source `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98`. The source contains the reviewed Publishing typed-FK prerequisite `432ea9e127de3fe2671e335ad812b0b373780eb1`, the Brand metadata prerequisite `0d57457a34d3a45246d989663464a454db44dbd3`, and reviewed Billing integration `9806a6ec5159cc560e691e79a26982a2d1e2b661` at source/report pins supplied by root.

The installed locked packages must resolve to drizzle-kit **0.31.11** and drizzle-orm **0.44.7**. The harness checks these versions and uses the installed Kit driver precedence (`pg` before `postgres`), recording the selected driver in runtime receipts. It never loads `apps/web/drizzle.config.ts`, reads `.env`, or falls back to `DATABASE_URL`.

The actual explicit schema union consists of **12 files**, not 13: Users, Identity, Billing, Brand, Brand media, Intelligence, Planning, Creative, Publishing, Advertising, Performance, and Provisioning. The media schema is listed separately because a schema glob would miss it. The pure loader verifies there are 158 qualified table identities, four enums, no export-name collisions, and no two distinct Drizzle table/enum objects with the same qualified identity.

The frozen SQL manifest covers canonical migrations 0000–0012 and their SHA-256 values. SQL 0012 is pinned to `643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de`. The four inherited metadata files (snapshots 0000–0002 and `_journal.json`) are byte-hash pinned. Their existing IDs, previous-ID chain, journal rows, table counts and timestamps are checked; no inherited metadata is rewritten.

## Commands and authorization gates

Run all commands from `apps/web` with the worktree's own frozen pnpm install. `verify-inputs` is pure: it checks the source hashes, inherited history, tool versions and schema union.

```text
pnpm exec tsx scripts/recovery/cli.ts verify-inputs
```

Native work requires a **fresh independent Sol code review** of the committed harness and a root-issued nonsecret JSON grant at `/tmp/slowlane-metadata-grant-20261026.json`. Root writes that file only after database reservation and an explicit native GO. Merely finding an old file does not grant permission. The manifest must match the exact source commit and every canonical SQL hash, and enumerate the permitted command modes plus exact localhost host, port, database name, expected OID, role and issue time. Database names are selected by root from the isolated prefix/registered reservations; their existence is never assumed.

The only accepted connection variable is `SLOWLANE_METADATA_DATABASE_URL`. Before any write, the harness checks the grant, URL host/port/database, reads the connected database OID and current role, requires the granted owner role, and for prefix replay requires an empty database (allowing only PostgreSQL's default `public` namespace and `plpgsql`). Replay applies the canonical SQL bytes in numeric order and stops on the first SQL error. It captures each prefix's independent catalog and runs a fresh installed `pull` into a new ignored work directory before applying the next migration. Prefix replay and pull require both modes in the root grant.

```text
SLOWLANE_METADATA_DATABASE_URL='postgres://…' \
  pnpm exec tsx scripts/recovery/cli.ts replay-prefix --through 12 \
  --grant-file /tmp/slowlane-metadata-grant-20261026.json
```

The command records catalog inventories, fresh pull outputs, tool versions, SQL hashes and command output under `apps/web/scripts/recovery/.work/`. That path is narrowly ignored by Git. It is outside `.next`, build outputs and the committed canonical migration directory.

After prefix replay/pull review, `generate-prefix` runs exactly one normal installed Kit generation against the matching extracted prefix schema and a unique reconstruction attempt seeded with unchanged 0000–0002. A tool-created UUID, snapshot, journal entry and timestamp are required; index/tag/strictly increasing timestamp and inherited byte preservation are checked. The generated SQL is archived as a candidate, then the exact canonical SQL bytes are restored to the candidate history and hash-checked. Each attempt keeps its own configuration, proposal, journal checkpoints, candidate history, and success marker; failed attempts stay available for review and retry. `--custom-zero-delta` enables a custom entry only after both directional installed `generateMigration` comparisons are empty and the independent previous/current catalog JSON is identical.

```text
pnpm exec tsx scripts/recovery/cli.ts generate-prefix --index 3 \
  --run-root /absolute/path/to/apps/web/scripts/recovery/.work/prefix-run-ID \
  --grant-file /tmp/slowlane-metadata-grant-20261026.json
```

The separate `registered-fresh` and `registered-upgrade` commands use the actual installed Kit migration reader/migrator on a separately granted registered database. Their `--catalog-root` is the prefix replay run root, and the matching successfully completed 0012 reconstruction attempt supplies the candidate history. They require all 13 candidate entries and canonical SQL hashes, verify the ledger hashes/timestamps, compare the final independent catalog to canonical replay and the complete source table/enum union, check both unsupported deferred constraints, and rerun the migrator to verify idempotence. `registered-upgrade` first requires the selected existing canonical-prefix catalog and applied ledger rows to match. It rejects unknown or conflicting ledger history. These commands do not create a database or write an applied-ledger baseline.

```text
pnpm exec tsx scripts/recovery/cli.ts registered-fresh \
  --catalog-root /absolute/path/to/apps/web/scripts/recovery/.work/prefix-run-ID \
  --grant-file /tmp/slowlane-metadata-grant-20261026.json

pnpm exec tsx scripts/recovery/cli.ts registered-upgrade --base-index 2 \
  --catalog-root /absolute/path/to/apps/web/scripts/recovery/.work/prefix-run-ID \
  --grant-file /tmp/slowlane-metadata-grant-20261026.json
```

The final `source-serialize` and `source-noop` commands require `kit-generate` in a current root grant. The no-op command also takes the same `--run-root` as generation, selects its successfully completed 0012 attempt, and works on a scratch copy of that candidate history to assert normal full-source generation changes no files. No recovery command is invoked automatically by importing a module or running `verify-inputs`.

## Catalog and unsupported semantics

The independent inventory records qualified schemas and relations; ordered columns, type, nullability, default, identity/generated flags and collation; ordered enum values; constraint kind/name/columns/target/actions/validation/deferrability; index definition, key elements, direction/null placement, predicate, uniqueness, method, operator classes and constraint ownership; sequence ownership/options; domains/ranges; views, policies, triggers, RLS state and extensions. It excludes PostgreSQL system namespaces and the installed migrator's exact `drizzle.__drizzle_migrations` table, its owned sequence and primary-key index from schema parity (the applied ledger is independently inspected and recorded). The `drizzle` schema's catalog members are separately asserted to be either empty or exactly those three objects. Any other extra object remains visible and stops capture.

The unsupported-semantics ledger records both `0002_identity_foundation.sql` / `public.identity_workspaces.identity_workspaces_owner_membership_fk` and `0007_publishing.sql` / `public.publishing_accounts.publishing_accounts_credential_fk`, including each exact canonical statement and SQL hash. Their ordered composite columns and target, default NO ACTION actions, validation, `DEFERRABLE`, and `INITIALLY DEFERRED` flags are asserted on every prefix containing each constraint (from 0002 and 0007 respectively). Drizzle Kit 0.31.11 metadata cannot encode deferrability. Any future generated migration that drops or recreates either constraint needs reviewed canonical SQL restoring this behavior. Required later behavioral probes are recorded per ledger entry; they remain unrun and are not implemented as admission evidence in this harness checkpoint.

## Current implementation boundary

At this checkpoint only the pure input/guard/hash/union/history/catalog/grant tests and a TypeScript check have run. The focused recovery suite passes **9/9**. Full app `tsc --noEmit` remains blocked by existing generated Next route typing errors (`RouteContext` missing in Intelligence routes); after correcting one recovery-helper type diagnostic, the check reported only those route errors. No local database connection, replay, pull, generate, migrator, native test, PGlite, or browser command has run. The worktree has no grant file.

This commit is a **harness implementation candidate**, not metadata acceptance. Prefix/catalog receipts, fresh pull snapshots, generated snapshots, source-union snapshot parity, deferred-constraint behavioral probes, failure/partial-ledger behavior, final fresh migration and upgrade receipts, and independent Sol review remain required. Catalog capture and source identity/enum checks are implemented, but no candidate should be called parity-complete until an independent review confirms object-by-object snapshot/catalog parity and the catalog query behavior against a freshly reserved local database. Root retains metadata admission and all domain acceptance.

## Bounded follow-up checkpoint — 2026-10-26

The first review identified eight orchestration defects. The current unreviewed draft addresses them as follows: source no-op now requires a real API snapshot plus zero-statement API diff, Kit's explicit no-change message, and no error diagnostics; registered fresh/upgrade functions fail closed before reading a grant or opening a database connection; initial reconstruction validates only SQL 0000–0002 plus the inherited metadata hashes; pull/generation paths derive from the actual ignored run directory; Kit receives the suffix only (for example `brand`, while the expected final tag remains `0003_brand`); the exact three migrator objects are filtered from parity inventories and their relation/ownership is validated separately; registered configs use unique work directories; and replay preflights both prefix-replay and pull grant modes against the same database identity before connecting.

The focused pure suite now reports **15/15 passed**. The file-only Kit smoke was attempted under `scripts/recovery/.work/kit-smoke-wrgsxK` using copied metadata and a new TypeScript fixture. It did **not** pass. Installed Kit 0.31.11 exited 0 while printing `Error: Interactive prompts require a TTY terminal`; its one-table fixture omitted tables already in seed snapshots 0000–0002, so Kit attempted an interactive drop decision. The smoke then stopped because no journal append existed. A direct rerun of the same scratch generate command confirmed the swallowed error. The emitted name behavior (`--name smoke` producing the expected prefix/tag) therefore remains unverified. No SQL proposal was executed and no canonical SQL or metadata was changed.

This checkpoint is still **NEEDS WORK / UNREVIEWED**. Do not issue a database grant or run replay/pull/registered commands from this draft. The registered commands are deliberately blocked until snapshot/catalog object parity, the deferred-FK behavioral proof and partial-failure ledger behavior exist and receive independent review. The smoke fixture must preserve all seeded 0000–0002 table definitions before another authorized file-only attempt. The ignored smoke scratch and captured command output remain local; no credential or grant file exists.

## Bounded corrective follow-up — 2026-10-26

This isolated harness-only follow-up addresses six source-review findings. Registered fresh/upgrade remain unconditional fail-closed commands, and no local database or CLI smoke was run.
- Catalog equality now compares an explicit application-object projection. The reserved `drizzle` schema still must be empty or contain exactly the migrator ledger table, its owned sequence, and its owned primary-key index; unexpected infrastructure objects fail capture and the projection does not hide application catalog differences.
- Index ownership now accepts only PostgreSQL primary, unique, or exclusion constraints (`p/u/x`). `int2vector` option reads account for zero-based subscripts, and included index columns are inventoried separately from key elements.
- The unsupported-semantics ledger covers Identity from prefix 0002 and Publishing from prefix 0007, checks exact FK columns/target/actions/validation/deferrability, and records per-constraint behavioral probe requirements. No behavioral probe has run; admission remains blocked.
- The file-only Kit smoke fixture imports the complete inherited Users and Identity table set, adds one table, and checks that all seeded table metadata remains structurally identical in the generated snapshot, with exactly that one addition and no enum changes. Shared Kit output checks reject caught error and interactive-prompt diagnostics on both generation and no-op runs. The previously attempted broken smoke was not rerun.
- Each generation invocation now gets a unique reconstruction attempt directory for its candidate history, configuration, proposals, checkpoints, and completion marker. Failed attempts remain intact; a later index starts from the latest successfully completed prior index.

The focused pure recovery suite and Biome are the only verification planned for this correction. Do not run `kit-smoke` until root separately grants the reviewed fixture that file-only command. No canonical SQL, inherited metadata, app config, or domain source is changed.

## A1 diagnostic-preflight implementation checkpoint — 2026-10-26

The isolated A1 source package adds a controls-only grant mode bound to an exact reviewed harness commit, exact granted database identity, and the pinned canonical manifest. Before connection, the guard requires a PostgreSQL URL with no query or fragment, an explicit granted loopback host/port, and exact granted role/database names. The harness verifies its committed tracked checkout before connection and records the driver selected by the installed Kit resolution. Driver connection/query/close and subprocess diagnostics are sanitized.

The new `catalog-controls` runner captures an empty baseline, performs disposable catalog fixtures in a unique schema and transaction, checks deterministic results and the exact migrator-infrastructure projection, probes wrong ownership and extra reserved objects, rolls back, and compares schemas, relations, types, routines, extensions, and catalog hashes after rollback. It records expected and observed control evidence and whether rollback succeeded. It installs no extension and executes no canonical migration.

Replay/pull receipts carry the reviewed harness pin and granted database target. Fresh pull validation rejects captured error evidence, malformed or unexpected PostgreSQL v7 snapshot/journal shapes, missing declarations and mismatched emitted paths; both unsupported deferred-FK catalog predicates are required at their corresponding prefixes. Registered execution remains blocked. This is still a source candidate pending independent implementation review: no grant was created, and no database connection, catalog control, canonical replay, fresh pull, or file-only smoke was run by this checkpoint.

## B1 offline parity-report implementation checkpoint — 2026-10-26

The B1 source package adds a pure PostgreSQL v7 snapshot-versus-independent-catalog comparator and an offline report reader. It validates the pinned A2 receipts, replay/pull linkage, tool and database identity, SQL and snapshot hashes, and the exact output inventory before parsing the captured text and JSON. Comparisons preserve ordered columns, constraints, index key semantics, enums, sequences, and other captured object properties; unsupported or absent catalog fields are reported as incomplete evidence rather than inferred as parity. Malformed evidence is reported as `INVALID_EVIDENCE`, distinct from a valid catalog mismatch.

The SQL-backed unsupported-semantics specification extracts and hash-checks the exact Identity and Publishing deferred-FK statements and records required future behavior evidence. A2 did not capture routine bodies or extension-membership dependencies, so those semantics remain explicitly unproved. The report is diagnostic only and makes no admission or policy decision.

The focused pure recovery suite passes **35/35**, Biome passes on the six scoped TypeScript files, and the repository `@repo/web` typecheck passes. The actual offline A2 report was not run; this checkpoint awaits independent source review and a separate root GO. No database, driver, Kit, native command, grant, or SQL execution was used for B1.

The bounded B1 follow-up validates the real input roots, all captured A2 files, pinned SQL/metadata files, canonical ignored `.work` output parent, and output/input collision space before creating a report directory. Nested malformed evidence now stops as invalid; well-formed unknown snapshot/catalog fields become explicit coverage gaps. Modeled index state and ownership, force-RLS evidence, and deferred-FK ownership/actions are checked. Captured trigger definitions are retained while unqualified function targets remain explicitly unproved. The Markdown renderer includes array-backed prefix rows. The focused suite now passes **41/41** and the repository typecheck passes; the actual A2 report remains unrun pending a separate root GO.

The subsequent source correction accepts PostgreSQL v7 default values as strings, finite numbers, booleans, or null, preserves non-string values in raw comparison evidence, and marks scalar-versus-SQL-expression defaults as an explicit representation gap without normalizing expressions. Embedded column and composite-primary-key names are compared with their map keys. Included-index columns are validated in their captured `{position, column, expression}` form and reported as unsupported by v7 snapshot parity. The trigger assessor accepts the exact qualified or unqualified canonical function reference while retaining the observed qualification and body-evidence gap. The focused suite passes **44/44** and repository typecheck passes; the actual A2 report remains unrun.
