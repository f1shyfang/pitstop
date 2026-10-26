# Metadata Stage B bootstrap fixture — proposed bounded plan

Date: 2026-10-26. Author: GPT-6.1 Sol medium independent continuation reviewer. **PROPOSED: independent plan review and root ratification required before implementation.** This document grants no implementation, database, provider, installation or metadata-admission authority.

Final inspected fixture base: `2cd585f953f0ece5a73b8095004550f55f396dfd` in `/workspace/slowlane-metadata-reference-fixture-cloud-20261026`, containing the Stage A fixture and runtime base `a470a9ed2661f6b0f34dfc04f1da0f4c302941a2`. Recheck exact source and dependency hashes before implementation. Root reports Stage A's 14 empty/prefix observations through canonical ordinal 12 collected on database OID 346480, native 1/1 PASS in 8.88 seconds. Those are reported execution facts, not this planner's execution or artifact approval. Stage A artifacts and target remain preserved; their independent review is separate.

## Exact implementation allowlist

Exactly four NEW files, after reviewed root GO:

1. `apps/web/scripts/recovery/canonical-bootstrap-fixture.ts`
2. `apps/web/scripts/recovery/canonical-bootstrap-fixture.test.ts`
3. `apps/web/scripts/recovery/canonical-bootstrap.postgres.integration.test.ts`
4. `apps/web/scripts/recovery/vitest.canonical-bootstrap.config.ts`

No existing installer, runtime, driver, collector, projector, ledger reader, canonical SQL, metadata, grant module or fixture edits. No production bindings, schema reservation, shared contract changes or imports of test helpers. The implementation module must not import Vitest. Necessary changes outside this scope return for an amended plan and ownership review.

## Verified existing exports and their limits

Actual source provides the following importable exports:

- `INSTALLER_BOOTSTRAP_DDL` and `INSTALLER_INFRASTRUCTURE_OBJECTS` from `canonical-installer.ts`. Module import does not execute DDL.
- Real `captureCompleteCatalog` and `assertCompleteCatalogV2` from `catalog.ts`.
- `captureSupplementalCatalog` and `installerCatalogProjection` from `canonical-catalog-binding.ts`.
- `stableJson`, `sha256`, reserved-session acquisition, strict local URL validation, backend-PID checks and `writeReferenceArtifactOnce` from their existing modules.
- `createCanonicalLedgerReaders(...).readOriginalLedger` for independently observing the original Drizzle namespace/shape and its absence. No original applied rows are inserted or changed.

The exported `withExplicitTransaction` is **not suitable**: it automatically COMMITs successful work and rejects callback SAVEPOINT/ROLLBACK statements. Do not bypass its checks through hidden raw-session calls. Stage A preflight/profile helpers are private, not reusable exports. Do not obtain them through Vitest files or claim they are available APIs.

Use a new private rollback-only controller in `canonical-bootstrap-fixture.ts`, built against the actual exported `CanonicalSession` interface. This is a fixture-specific fixed sequence, not an arbitrary SQL executor or a new installer transaction API. Reuse exported helpers only where their actual contracts apply.

## Fresh target and pre-DDL authority

Proposed target, not reserved or created: `slowlane_metadata_bootstrap_fixture_20261026`. Root alone verifies absence, reserves/creates the empty task-owned target and supplies its exact identity and fresh grant. Do not use the Stage A target, retained native databases, application configuration, inherited DATABASE_URL or provider credentials.

The stage-specific grant must bind the exact reviewed clean fixture commit and source-file hashes; runtime/collector dependency commits and file hashes; pinned Node, pnpm, postgres-js, Drizzle ORM and Kit versions and lockfile hash; reviewed plan hash; exact bootstrap DDL hash; canonical input hashes; run ID; unique artifact directory; fixed allowed controls; budgets; issue/expiry and separate cleanup-expiry times. Preflight must reject unknown/missing fields, stale pins, expired grants, reused runs, unsafe/symlinked paths and existing artifact directories before opening a socket. Grants and artifacts are private, owned regular files with strict modes and physical containment checks.

Client URL must match the granted literal loopback endpoint, explicit port, database and role, with no query/fragment override. Separately compare raw PostgreSQL-observed server/NAT address and port with root's attestation; those observed fields are never connection selectors and need not equal the client endpoint. Verify database name/OID, session and current role, database owner, PostgreSQL version and postmaster identity before any DDL. Retain the pinned PostgreSQL 18.6 / server version 180006 policy unless independently amended.

**Before DDL, root must independently attest the empty target's exact raw P2 inventory hash and supplemental inventory hash.** The fixture must collect both itself using the real unchanged collectors, validate their shapes and compare their exact serialized-byte hashes with that grant. A hash computed only by this same attempt cannot self-authorize its baseline. Verify the exact empty public/application/installer/Drizzle profile and installed plpgsql identity/version/membership against the granted profile; no extension installation or profile repair is allowed. Preserve the raw observed identity representation without normalization. Unexpected objects, sessions that invalidate exclusive fixture assumptions, profile differences or hash differences stop with HOLD before DDL.

Canonical input files are hash-checked prerequisites only. Stage B executes no canonical migration file and installs no pgcrypto extension.

## Rollback-only execution and evidence

Acquire one dedicated reserved session and pin its backend PID. Serialize all work; assert the same PID at boundaries; deny overlapping queries and use after terminal state. Every query has a finite remaining budget. Cancel and confirm settlement after failure; discard an uncertain handle rather than returning it to a pool. Consume late promise failures. Never dispatch further mutation after deadline, grant expiry, cancellation uncertainty or HOLD.

The normal fixed sequence is:

1. Capture the independently authorized empty raw P2 inventory, supplemental inventory and original-ledger absence. Persist the baseline artifacts and their exact hashes before DDL.
2. BEGIN one transaction. Execute each member of the exact exported `INSTALLER_BOOTSTRAP_DDL` array in order. Do not split, normalize, rewrite or substitute the statements. Record the array hash using `sha256(stableJson(INSTALLER_BOOTSTRAP_DDL))`, individual original-string hashes and statement lengths.
3. Capture raw P2/supplemental inventory while bootstrap infrastructure exists, before fixture-row insertion. Retain full routine bodies, triggers, constraints, indexes, owners, ACLs and dependency identities. Compare the actual qualified infrastructure with the exported expected object inventory; unresolved evidence is HOLD, never guessed.
4. Save `installerCatalogProjection` output in a separately labeled derived artifact. It does not replace, edit or authorize the raw inventory. Do not create an evidence-gated catalog binding factory.
5. Insert the explicitly labeled fixture rows below; read them back. Run the fixed append-only controls through SAVEPOINTs, retaining exact outcomes and post-savepoint snapshots.
6. ROLLBACK the entire bootstrap transaction, requiring acknowledgement and correct pinned-session state. No normal COMMIT path exists.
7. Capture raw P2/supplemental inventory and original-ledger absence again. Require exact baseline hash equality, absence of `slowlane_install`, and no surviving fixture rows or other objects. Rollback must not be claimed solely because a client handle was closed.

The bootstrap schema name and DDL are exact; do not remap them into another schema. The fresh database isolates these fixtures. Stage A SQL unit splitting and canonical prefix execution are not reused here.

## Fixture rows and append-only controls

Rows exist only inside the transaction and are labeled in all artifacts as database shape/trigger controls, never canonical execution evidence:

- One `slowlane_install.installations` row with `installation_id = "fixture-only:<runId>"`, valid-format manifest hash, origin kind `fresh`, origin ordinal -1, null attestation hash and independently observed empty-original-ledger hash. Record the exact chosen values and their fixture-only meaning.
- One `slowlane_install.executions` row referencing that fixture installation, with an allowed ordinal, filename `fixture-only-not-a-migration.sql`, valid-format fixture hashes, actual backend PID and observed timestamp. Values exercise DDL checks only; they are not built or validated as a canonical execution chain and never claim a canonical file ran.

Test UPDATE and DELETE of the existing fixture row on **each** table. Each attempt uses its own SAVEPOINT, requires the actual append-only trigger SQLSTATE/message (P0001 and `canonical installer ledger is append-only`), then rolls back to and releases that SAVEPOINT before inspecting complete fixture-row preservation. An arbitrary failure, FK error or zero-row mutation is not the expected trigger proof. Unexpected success is failure and forces outer rollback/HOLD. Preserve full raw captures; do not normalize a failed control into success.

TRUNCATE requires the following attributable sequence, independently reviewed/root-ratified as fixture-only authority. Plain installations TRUNCATE can fail on the incoming executions FK before its trigger; unrestricted CASCADE plus a shared trigger message cannot identify which table's trigger raised. The exact exported DDL names the statement triggers `installations_no_truncate` on `slowlane_install.installations` and `executions_no_truncate` on `slowlane_install.executions`; both invoke `slowlane_install.reject_mutation()`.

1. Before control DDL, retain the complete raw bootstrap P2/supplemental capture. Independently read and record both exact trigger definitions, qualified table/function identities, statement-level BEFORE TRUNCATE event and enabled state. Require the expected exported profile with both normally enabled (`tgenabled = 'O'`) and no unexpected TRUNCATE trigger. Also snapshot complete fixture rows from both tables. Unexpected identity, definition, trigger or enabled state is HOLD; never repair the profile.
2. For the executions control, with all triggers enabled, create its own SAVEPOINT and issue `TRUNCATE TABLE slowlane_install.executions`. Require P0001 and the exact static append-only message. Roll back to and release the SAVEPOINT, then verify both exact trigger states and complete fixture rows against the pre-control snapshots. This tests executions without incoming-FK preemption.
3. For the installations control, create a separate SAVEPOINT. Inside that SAVEPOINT only, issue the single authorized fixture DDL statement `ALTER TABLE slowlane_install.executions DISABLE TRIGGER executions_no_truncate`. Independently verify that only this exact trigger is disabled and `installations_no_truncate` remains normally enabled; retain both original and intermediate state evidence.
4. Issue `TRUNCATE TABLE slowlane_install.installations CASCADE`. Require P0001 and `canonical installer ledger is append-only`. Because the exact other table's TRUNCATE trigger is disabled and the prior profile excludes unexpected triggers, this failure is attributable to `installations_no_truncate`, rather than an FK error or the executions trigger.
5. Roll back to the installations-control SAVEPOINT and release it. That rollback must restore the trigger-disable DDL as well as any table effects. Independently verify both exact trigger definitions/enabled states and complete fixture rows equal their original snapshots. Do not substitute an unconditional enable statement for proof that SAVEPOINT rollback restored the original state. Missing rollback/restoration acknowledgement is HOLD and requires outer rollback/discard handling.

This grants **no other control DDL**: do not disable either immutable UPDATE/DELETE trigger, disable the installations TRUNCATE trigger, use `DISABLE TRIGGER ALL`, change replication role, remove a constraint, replace a function or alter the exported bootstrap DDL. The temporary executions-trigger disable is not part of the raw bootstrap reference or its derived projection. The final outer rollback must still restore the exact independently attested empty raw/supplemental baseline.

Insertion positives and appropriate malformed-row CHECK/FK/uniqueness negatives may use fixed reviewed values and SAVEPOINTs, without broadening into installation-ledger admission. Do not write `drizzle.__drizzle_migrations`, call an adoption method or mark any fixture execution as applied.

## Finite budget proposal

These are maximum caps for independent review/root ratification; grants may reduce them:

| Budget | Maximum |
| --- | --- |
| Connect | 10 seconds |
| Lock | 3 seconds |
| Statement | 15 seconds |
| Each capture | 30 seconds |
| Each control | 20 seconds |
| Overall work plus artifacts | 180 seconds |
| Each artifact operation | 10 seconds |
| Separate cleanup | 20 seconds |

All child budgets use the minimum of their cap, remaining absolute overall budget and remaining grant work window. The 180-second overall cap includes all normal work and artifact operations, not 180 seconds plus artifact time. Use monotonic time for elapsed budgets and wall-clock time for grant validity. Cleanup has a separately granted bounded window and permits only rollback/discard/identity-checked read-only inspection and failure receipts. Artifact writes during cleanup also remain within the remaining cleanup window and artifact cap.

If work expires with a query in flight, cancel, bound settlement and discard if uncertainty remains. A failed/unacknowledged rollback, changed backend, missing capture, partial artifact or cleanup failure produces HOLD. A target with uncertain remaining state stays preserved for independent inspection. The implementation must attempt necessary resource cleanup even when another cleanup step fails and must not mask original failure with a success receipt.

## Stage-specific artifacts

Use a unique private write-once root and a Stage B-specific protocol. Proposed files:

- `inputs.json`: grant/source/dependency/tool/input/DDL identities and exact hash manifest.
- `before/inventory.json`, `before/supplemental.json`, `before/original-ledger.json`.
- `bootstrap/inventory.json`, `bootstrap/supplemental.json`, `bootstrap/installer-projection.derived.json`.
- `controls/fixture-rows.json` and per-control receipts/snapshots identifying SQL hash, expected/observed result, SQLSTATE, sanitized trigger message, PID and row-preservation evidence.
- `after-rollback/inventory.json`, supplemental inventory, original-ledger observation and exact baseline comparisons.
- `attempt.json` and `artifact-index.json`: hashes/byte lengths, timings, query phases, cancellation/rollback/discard acknowledgements, failure classifications and limitations.

Use `observed-unreviewed` or `HOLD` outcomes. A completed observation receipt is not an admissibility approval. Do not emit an accepted `RuntimeEvidenceManifest`, installer-infrastructure attestation, adoption receipt, installation/execution receipt or metadata admission flag. Keep raw inventory bytes and derived projection provenance distinct. Artifact paths and receipts must never contain connection credentials or unrestricted error/driver payloads.

## Tests and separate timeout trials

Pure tests cover strict preconnection rejection, exact exported DDL dispatch, PID/query serialization, fixture-only row values, actual expected-error distinctions, SAVEPOINT rollback flow, terminal-state denial, deadline cancellation/discard behavior, baseline mismatch and write-once artifact rejection. Injected query results are labeled as such, not claimed PostgreSQL controls.

The native file requires explicit opt-in and a root grant, rejects non-target socket/provider calls and restores sentinels. The positive run uses real exported DDL, real P2/supplemental collectors, actual PostgreSQL trigger errors and exact before/after raw hashes. Its config includes only the two new Stage B test files, uses Node, serial execution and finite hook/test bounds consistent with the fixture budget.

Timeout trials remain separate from the positive observation. Each needs its own grant, run ID, session, artifacts and explicitly identified purpose:

1. A controlled statement timeout after bootstrap must latch HOLD, with actual cancellation/rollback acknowledgement and independent post-rollback inspection.
2. Uncooperative query/cancellation and lost rollback-acknowledgement controls must latch HOLD and discard. Injected driver failures are labeled separately from native PostgreSQL timeout evidence; never imply actual network loss was executed when only simulated.

A simple fixed `pg_sleep` may be a separately granted timeout stimulus, not arbitrary query authority. Do not continue mutation after a timeout to recover a passing result. A target may be reused only after root independently reattests emptiness and issues a new grant; uncertain targets remain on HOLD. No timeout or native execution is granted by this document.

## Sequence and unresolved gates

Independent plan PASS and root exact ownership precede isolated Luna high authoring. Independent Sol exact-source review precedes root-scheduled pure/native execution and artifact review. Source and execution evidence retain exact commits/hashes; authored controls and skips are not native passes.

Stage B does not call `runCanonicalInstaller`, its evidence-gated factory, canonical migration execution or adoption routines. No query rewriting, self-ratified evidence flags or original Drizzle applied-row mutation is allowed. Stage A artifact review remains separate. Stage C admissibility/projection, generation, registered execution, adoption and all metadata acceptance remain held. No implementation or database authority follows from this proposal.

This planning action writes only this new document. No source implementation, tests, database/provider/network calls, target or grant creation occurred.
