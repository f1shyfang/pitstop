# Metadata native diagnostic plan — 2026-10-26

Status: proposed bounded plan; independent plan review and root source GO required. No native execution is authorized by this document. This plan was prepared by read-only source inspection of the reviewed harness through `a9af986e1a515f1355fad2b5a2f050d92e8555f1`; root reports the identical published tree at `b7639a17207f9e6bb52b53e22a518ebcabdf427d` (parent `aedd35a49fa60504a95c69b43190c42dfbadb149`). Root separately reports 19 pure tests and the real credential-free file-only smoke PASS under `apps/web/scripts/recovery/.work/kit-smoke-5tSneF`. Those executions were not performed by this planner. The original commits and branches remain preserved.

## Decision and authorization boundary

Do not grant the current harness native execution yet. Complete and independently review the small A source package below, then root may grant two sequential diagnostic windows: catalog controls first, canonical prefix replay plus fresh pull second. Full snapshot/catalog field parity is not a prerequisite for gathering explicitly unaccepted diagnostic artifacts. It remains a prerequisite for metadata admission and registered execution.

A is permitted to execute reviewed canonical DDL only in a newly created, empty, root-reserved local database and to collect catalogs/pull artifacts. It does not generate reconstruction history, replace metadata, write a migrator ledger, prove field parity, or establish domain acceptance. Registered commands remain unconditional fail closed. Stop on the first failed assertion; preserve the database and artifacts for inspection rather than attempting repairs, reruns into a used database, or cleanup without root direction.

Canonical SQL 0000–0012 and inherited metadata remain byte-for-byte frozen. Publishing 0013 remains excluded and reserved. Production config, application/domain code, normal application environment files, retained domain test databases, provider services and external databases are outside scope.

## A1: smallest source package before a diagnostic grant

Source-write allowlist, all beneath `apps/web/scripts/recovery/`:

- `local-guard.ts`: strict connection preflight and server-version receipt.
- `grant.ts`: controls-only mode and exact reviewed harness identity binding.
- `toolchain.ts`: align recorded driver resolution with the driver's actual selection; share the resolution helper if needed without changing installed packages.
- `pull.ts`: error rejection, emitted-artifact parsing/validation and both deferred-FK checks.
- `catalog.ts`: only changes demonstrated necessary by the reviewed catalog controls; no claim that its present inventory is field-parity complete.
- NEW `catalog-controls.ts`: grant-bound control runner, fixture SQL, assertions and sanitized receipt.
- `cli.ts`: explicit control command and bounded dispatch, preserving the registered blocker.
- `recovery.test.ts`: focused pure negative/guard/output-validation tests; no native tests in this ordinary pure suite.
- `replay.ts`: root-ratified amendment below permits only grant/harness preflight, actual driver/server identity checks, and forwarding that identity into diagnostic receipts; canonical replay behavior must not widen.

Documentation updates are limited to this plan and `docs/slowlane/recovery/metadata-recovery-harness-2026-10-26.md`. If another source file is necessary, amend and review the allowlist before editing it. No package/lockfile/config/schema changes or dependency installation are part of A.

Scope disposition after source review of `612fbce99f0f6565976bf15aeb2b850fb5d2a37f`: the original A1 allowlist did not include `replay.ts`; the author edited it before obtaining the required amendment. Independent inspection found its exact delta limited to grant/harness preflight, driver/server identity validation and diagnostic receipt identity, with no change to canonical SQL selection, order or execution range. Root now ratifies only that narrow scope through the added bullet. This records a subsequent authorization, not a claim that the original scope covered the edit. The three reported catalog-control blockers and source/integration gates remain open; no native grant or acceptance is supplied by this amendment.

### Connection and identity preflight

The current `local-guard.ts` checks URL hostname/database but not protocol, query options or fragment. Driver parsers can interpret connection options supplied through a query string. Before constructing a driver or launching Kit, require `postgres:` or `postgresql:`, forbid query strings and fragments, require one literal granted loopback hostname, explicit port, exact decoded database name and exact granted user. Reject malformed or ambiguous encoded database/user values. Do not include URLs, passwords or driver connection objects in errors or receipts. Add pure controls for remote hosts, wrong protocol, query host/port/user/database overrides, fragments and mismatched identity.

The shared grant continues binding application input pin `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98` and all 13 canonical file hashes. Add a separately named exact harness commit binding; do not relabel the application pin as the harness pin. Before connection, verify the running checkout's tracked source matches the independently reviewed harness commit, with no tracked source modifications. Root issues that harness pin only after source review. Record exact Kit/ORM versions and the actual selected driver; do not accept inconsistent driver receipts.

Root alone creates a NEW database named `slowlane_metadata_prefix_20261026`, only after checking that name is absent; an existing database is a collision, not permission to reuse or drop it. Bind `127.0.0.1`, port `55432`, role/owner `slowlane_test`, actual newly assigned database OID, and the observed PostgreSQL 18.6 server version. OID, database, current user and ownership assertions precede any control or replay write. Fail if the server major/version differs from the reviewed target. Keep the registered database name unused.

The grant is a local root-created file at the existing required path `/tmp/slowlane-metadata-grant-20261026.json`; never commit it or connection credentials. Root records issued time, purpose, exact app/harness pins, SQL hashes, host/port/database/OID/role, and only the modes authorized for that window. No application `.env` loading or `DATABASE_URL` fallback. Supply only the explicit local metadata connection variable; remove unrelated credential/database environment variables from the runner. The grant is execution authority, not acceptance evidence.

### Catalog controls

Add a distinct `catalog-controls` mode. First root grant allows only that mode, on the new reserved database. The runner validates empty ownership and executes control fixtures inside an explicit transaction in a uniquely named control schema; rollback in `finally`, then prove the database returned to the same empty baseline. Do not install extensions for controls or leave control application rows/objects behind. A failed rollback or baseline check stops the workflow and requires a new root disposition.

Use real PG18 catalog queries and the selected installed driver. Control assertions must establish:

- Deterministic capture and exact qualified identities; ordinary columns, defaults, nullability, ordered enums and ordered composite FK columns/actions/validation/deferred flags.
- One referenced unique index with multiple incoming FKs appears exactly once and is attributed only to its actual primary/unique/exclusion owning constraint. Include an exclusion constraint using built-in operator classes if feasible without an extension; otherwise explicitly retain that case as unproved.
- Mixed ASC/DESC and NULLS FIRST/LAST flags read zero-based `indoption` correctly; included columns are separate; expression/partial indexes retain expression and predicate evidence.
- Serial/identity sequence ownership and index key/include ordering are recorded correctly.
- Exact migrator infrastructure is independently validated; empty versus exact-three infrastructure projects to identical application catalogs; wrong ownership and extra reserved objects fail. Use disposable control fixture objects, never the real migrator.
- PG18's actual NOT NULL catalog constraint representation is observed and recorded, without treating historical count expectations as acceptance predicates.

Retain command, reviewed harness/app pins, tool/driver/server identity, fixture hash, expected-versus-observed assertions, rollback/baseline result and catalog hashes in a unique ignored run directory. Native control output is diagnostic evidence, not snapshot/catalog parity. Pure tests may validate guard/orchestration logic but cannot replace these actual SQL controls.

### Fresh pull validation

Before accepting each pull as diagnostic output, use `assertKitNoErrorEvidence` on both captured streams. Require fresh exact output paths, parse the emitted standalone snapshot/journal as installed PostgreSQL v7 output, and reject malformed or mismatched dialect/version/object shapes and missing expected files. Do not impose reconstructed-history UUID rules on a standalone pull: its installed-tool root identity is not a registered history chain. Verify its journal refers to emitted artifacts according to the actual pinned Kit layout, and retain hashes of all outputs. Validate that `schema.ts` is a nonempty emitted declaration; actual TS serialization/equivalence remains a later gate.

Call `assertUnsupportedSemanticsThrough(currentCatalog, index)` for pulls, replacing the Publishing-only call. Require replay receipt identity, source/hash/ prefix agreement and exact current-catalog agreement before pull. Preserve both the pre-pull receipt and emitted diagnostic output. Do not call generate, push, migrate or custom generation from this path.

## A2: root-run controls and replay/pull windows

After independent source PASS, root first grants and runs only `catalog-controls`. Root inspects the receipt and baseline restoration. This is the first authorized native action; no claim of prior native readiness or success is made here.

Only after controls PASS and root review may root replace the grant with modes exactly `prefix-replay` and `drizzle-pull`, bound to the same verified, still-empty database/OID and exact harness. Do not include `kit-generate`, `registered-fresh` or `registered-upgrade`. Preflight both allowed modes before any canonical mutation, as the existing orchestration already requires.

The smallest existing orchestration supports one cumulative 0000–0012 diagnostic run from empty, with each catalog and fresh pull fully checked and written before advancing. Root may grant that exact range after controls PASS. Do not add automatic resume or database reset to A. If root chooses a shorter initial range, or any prefix fails, the database remains preserved: the current replay command cannot resume and must not be rerun against populated state. A subsequent trial requires a separately reviewed new database-name reservation and fresh empty database; do not drop/reuse the first database implicitly.

At every prefix retain canonical hash, catalog, deferred-semantics assertions and fresh pull outputs. A missing artifact, unsupported serializer result or SQL failure stops further prefixes. Keep exact immutable inputs, driver/server identity and failure evidence. No reconstruction snapshots or journal entries are committed or accepted in A.

## B: separate packages needed for eventual registered admission

Do not include B in the A grant or remove the unconditional registered blocker. Plan and independently review each B source/artifact package after A exposes actual PG18/Kit behavior.

1. **Complete independent inventory and SQL-only ledger.** Current `catalog.ts` lacks routine definitions: canonical 0005 defines `planning_canonical_jsonb`, 0008 defines `advertising_reject_evidence_mutation`, and 0010 defines `billing_reject_ledger_mutation`. Trigger definitions alone do not prove their function bodies. Inventory qualified routine signatures/definitions, language, volatility, security/configuration and ownership; distinguish extension-owned objects through exact extension dependencies. Canonical 0009 installs pgcrypto. Record every actual nonrepresentable object/property, including routines/triggers/extensions and both deferred FKs, with introduction prefix, exact SQL/hash, catalog predicate and preservation rule. The present two-entry ledger is complete only for the two identified deferred FK properties, not all SQL-only semantics.
2. **Strict field parity.** Add a typed, fail-closed snapshot/catalog comparator and pure mutation controls for missing/extra/changed fields. Cover columns/order/type/default/nullability/identity/generated properties; enum values/order; PK/unique/check/FK identity/kind/ordered columns/actions; indexes/method/key/include/expression/predicate/order/opclass/null semantics/ownership; sequences; and all supported snapshot object categories. Account explicitly for PG18-generated catalog details. Preserve constraint names and unique-constraint versus unique-index distinctions. Admit only individually justified syntax normalizations. Compare inherited snapshots 0000–0002 and every fresh pull/generated candidate against each independent prefix catalog. At 0012 compare complete source-union serialization too. Bidirectional empty API diffs are supplementary, never the catalog gate.
3. **Real chained candidate generation.** Separately grant credential-free generation against reviewed pull outputs. Keep tool-produced UUIDs/timestamps; prove exact inherited bytes, all prior SQL hashes, every chain link, unique UUIDs, valid snapshot schema and absence of extra artifacts. Archive proposed SQL, restore only exact canonical SQL in candidate history, and admit each prefix through field parity before selecting it as a predecessor. Completion markers or latest filesystem mtime alone are not admission authority. Custom entries require reviewed zero-representable-delta proof and an exact SQL-only exception. Keep source-noop scratch unique per accepted attempt. Stop for policy B escalation if actual round-tripping cannot satisfy these rules; do not hand-edit historical snapshot contents.
4. **Behavioral proofs.** On separately granted disposable fixtures, prove both deferred FKs allow a temporarily unresolved same-transaction reference and reject an unresolved reference at commit, including Publishing cross-tenant rejection. Prove canonical immutable trigger/function behavior where the unsupported ledger requires it. Roll back/preserve fixtures under explicit root direction; no domain/provider actions.
5. **Ledger and failure admission.** Strengthen `assertCandidateHistory`, which currently checks journal rows/timestamps/SQL hashes but not full snapshots, inherited integrity or UUID-chain admission. Define actual installed driver's transactional migration behavior and execute a controlled middle-migration failure against a separate disposable candidate: assert catalog/ledger rollback or precisely documented partial state, connection recovery, and safe retry behavior. Never modify frozen canonical SQL for this fixture, rewrite applied ledger hashes/timestamps, or mark unexecuted migrations applied. Establish actual existing-ledger conflict/adoption rules.
6. **Registered acceptance.** Only after independent review of B artifacts/proofs may root separately authorize unblocking and running the genuine migrator on another NEW database. Prove all 13 exact hashes/timestamps, final full catalog parity, idempotent rerun, upgrades from 0002 and a later prefix, and partial-failure controls. Follow with scratch Kit check and complete-source no-change evidence. These are fresh grants and reviews, not consequences of A's diagnostic PASS.

Suggested later B file scopes are `catalog.ts` plus new `snapshot-parity.ts`/direct pure tests and `unsupported-semantics.ts`; then `history.ts`, `generate.ts`, `source-snapshot.ts`, `registered.ts` plus dedicated grant-bound behavioral/failure harnesses. Exact B allowlists and artifact admission rules require separate plans; this list is not write authorization.

## Current disposition

No metadata database or grant exists according to root's task report. No database/environment/network/test operation or source write was performed for this planning task; only this requested document was written. Root obtains fresh independent plan review before Luna receives A source GO, then fresh implementation review before any native grant. All domain acceptance remains open.
