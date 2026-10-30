# Policy B P2 — proposed catalog completeness source plan

Date: 2026-10-26. Author: GPT-6.1 Sol / medium. **Proposed, not source GO.** Root selected Policy B strategy; fresh independent Sol medium plan PASS and explicit bounded ownership precede Luna high implementation, then fresh exact-source review. No test, database, native grant, driver, Kit, generation, registered execution or baseline admission follows. Only this document was written. Query design used the Supabase Postgres best-practices skill; all catalog reads remain bounded to explicit object scopes and no application indexes/extensions are added.

## Exact source and preservation

Controlling policy is `metadata-baseline-policy-decision-cloud-2026-10-26.md`, P2. Root inspected at `6317572dee07d9e2f24db3f8bd522117cf88e409`; actual recovery scripts remain on `/workspace/slowlane-metadata-corrections` at B1 `bbb8620cc4c519ab3eff063f441af7eca614caba`, with A2 harness `ab6ffa51b9960de98124d1fa72997f611d85edb6` and canonical/application input `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98`. Before source GO root must pin current worktree HEAD, plan hash and Policy B ratification and reconcile any P1 changes, particularly shared unsupported-semantics files. No concurrent overlapping writer.

Current catalog captures trigger definition/enabled mode and extension name/version/schema, but no complete pg_proc routine collection, qualified trigger target or pg_depend membership. Current unsupported assessment correctly leaves those evidence gaps. Preserve A2/B1 catalog/report/receipt bytes and hashes, inherited metadata/canonical SQL and all failed diagnostics. New catalog is not per-prefix history, a regenerated A2 receipt or historical parity. Policy B still requires supported final parity, unsupported behavior and separately reviewed execution/adoption.

## Exact five-file allowlist

All paths under `apps/web/scripts/recovery/`:

1. `catalog.ts` — additive versioned complete inventory collector and exact PostgreSQL queries; preserve legacy collector contract.
2. `catalog-controls.ts` — new fixture definitions and pure assertions for complete capture; no automatic native invocation.
3. `recovery.test.ts` — mocked query/structural controls and explicit limitations.
4. `unsupported-semantics.ts` — consume new exact evidence while preserving missing/behavior gates and existing ledger provenance.
5. `unsupported-semantics.test.ts` — complete/missing/mismatched evidence controls.

No optional files. No driver/grant/CLI/report/generation/registered/config/source-union/P1 comparator edits, installed-package patches, schema changes or dependency additions. If another file is necessary, stop for a bounded plan amendment. Root controls any later capture caller/wiring as a separate package.

## Versioned additive API

Preserve existing `captureCatalog`/legacy `CatalogInventory` shape and A2 call sites. Add an explicitly named complete collector (proposed `captureCompleteCatalog`) returning `{formatVersion:2,sections:{...legacySections,routines,extensionMembership}}`. Extend only the new trigger rows with exact function properties; legacy collectors/reports are not silently reclassified. Version2 is collection shape, not a completeness/admission verdict. Unknown/malformed versions fail closed. Missing V2 sections are missing evidence, never equivalent to an authoritative empty array.

Old evidence remains assessed with its actual gaps. New unsupported assessments may report catalog-observed only for exact properties actually proved; behavioral proof, parity and admission stay unestablished. Preserve raw values and qualified identities, no inferred bodies, swallowed errors or synthesized old report rows. New collector returns data to its caller without reading credentials/env, opening connections or writing files; caller supplies query capability. No import-time execution.

## Routine collection

Use explicit pg_catalog relations `pg_proc`, `pg_namespace`, `pg_language`, `pg_type` and relevant role metadata. Stable identity is namespace+name+ordered identity argument types (schema-qualified types, modes where relevant), with `prokind` retained; name alone cannot distinguish overloads. Retain `pg_get_function_identity_arguments`, `pg_get_function_arguments`, return type and structured type identity separately. Construct quoted identifiers correctly; no lossy splitting on dots/commas or reliance on search_path/regproc display strings.

Capture routine kind/language, canonical definition where supported, raw body/source representation, argument defaults/order/names/modes, return/set semantics, volatility, strictness, security definer, leakproof, parallel safety, cost/rows, owner identity, ACL and proconfig (including explicit search_path). Preserve SQL-body representation/deparsed definition where PostgreSQL exposes it. Null/unsupported property is recorded, not replaced with an invented default. Do not call pg_get_functiondef on aggregates; capture their distinct kind and explicit coverage gap rather than abort/pretend full aggregate semantics. Planner estimates, permissions and body text are not normalized away.

Scope application non-system namespaces plus routines that are actual targets of included triggers and extension-member routines needed for installed extension inventory, even in pg_catalog. Do not indiscriminately dump every built-in routine or filter extension targets solely by schema. Deterministically sort by qualified structured identity. Raw OIDs are diagnostic join handles only, not cross-database equality keys. No routine executes during collection; no EXPLAIN ANALYZE/application SQL is introduced.

## Trigger identity and properties

Join pg_trigger.tgfoid directly to pg_proc and function namespace. Capture exact qualified routine signature/kind and join its collected definition/properties, plus trigger's qualified relation/name, enabled mode, internal flag, tgtype timing/event/row bits, ordered UPDATE OF column identities, WHEN expression, args, transition-table names, constraint/deferrable/initially-deferred properties and parent trigger identity where present. Keep pg_get_triggerdef as supporting text, not a substring authority check. Excluded internal triggers remain an explicit scope policy; do not hide a noninternal extra trigger.

Ledger checks must distinguish same function name in another schema/overload and all four Advertising trigger column/event sets, plus Billing append-only trigger. Compare complete expected canonical SQL-only object identity/properties, retaining original SQL file/hash/statement. A qualified target without body or changed enabled/timing/event/columns is not full proof. Existing two deferred-FK ledger and behavior requirements remain intact.

## Extension membership

Collect actual pg_depend rows with deptype='e', refclassid=pg_extension and exact refobjid, including dependency class/object/subobject identity and extension namespace/version. Resolve identities using appropriate catalog joins/pg_identify_object; retain class and structured schema-qualified signatures for routines, rather than comparing OIDs or bare names. Include other extension object classes without coercing them into routines. Reject duplicate/ambiguous/unresolved members as incomplete or mismatched evidence.

Do not infer membership because a function is called digest, shares extension schema, or resembles pgcrypto. A user-created lookalike is not a member. Preserve extension object membership in the inventory; an application projection cannot silently discard it. Existing pgcrypto/plpgsql pinned expectations remain observed expected values, not permission to CREATE/upgrade/install an extension. Exact supported membership manifest must come from separately reviewed real capture/version evidence; synthetic fixtures cannot establish all members or silently authorize a guessed allowlist.

## Controls and exact limits

Pure mocked-query tests prove query dispatch, row routing, version/schema validation and comparator/ledger behavior only. They do **not** prove PostgreSQL query syntax, catalog-vector ordering, deparser behavior, body fidelity or pg_depend truth.

Add controlled fixture SQL definitions and assertions for a later owned native controls window: same-named routines in distinct schemas, overloads, changed body with same signature, security-definer/search_path/volatility/strictness changes; exact trigger target versus same bare name, disabled/replica mode, changed event/UPDATE OF columns/WHEN; true extension membership versus user-created same-name lookalike and missing/wrong dependency class. Source fixtures do not execute in P2. Do not alter extension membership/install extensions now; native negative tests should mutate cloned captured evidence where a safe existing fixture cannot demonstrate a case. Actual catalog truth and fixture simulation must be labeled separately.

Pure negative assessments must reject omitted definitions/signatures/target, body/property mismatch, overload/schema ambiguity, missing membership section or unresolved member, fabricated membership by schema/name and all swapped trigger columns/events. Empty routines/membership in synthetic data cannot prove a real database has none. Existing structural controls, reserved Drizzle infrastructure projection and unsupported deferred constraints cannot regress.

No catalog property or ledger status becomes behavioral PASS merely because body text matches. Planning canonical JSON behavior, Advertising immutability, Billing append-only enforcement, deferred constraints and extension behavior remain future independent tests. No body-text heuristic substitutes for those probes.

## Future read-only capture gate

After source review and focused pure tests, root may separately approve a read-only collection window with exact source/version/hash, local target identity/name/OID/role, statement/read-only transaction limits and unique ignored output path. Old A2 grant is revoked; its database/artifacts are preserved, not implicitly reusable. Source PASS is no grant. If native controls require fixture DDL, they need a distinct explicit owned disposable-target mutation grant; a read-only capture grant cannot create them.

New receipt must bind new V2 collector pin/shape, actual server/tool/role identity, query/source hashes, exact sections, outputs and controls provenance; it must not rewrite151 A2 hashes or original B1 counts. Unsupported/permission-denied queries fail completeness, not emit empty success. Collection performs no provider/application calls, DDL/DML, Kit/generate, replay/installer/migrator, ledger adoption or baseline creation. No new grant parser/driver wiring is authorized in these five files.

Root schedules all execution after existing exclusive work, records actual commands/pass/fail/skip and obtains independent evidence review. Complete collection alone does not approve Policy B final model parity, prospective baseline, registered execution or production adoption. Those remain later centrally reviewed packages.
