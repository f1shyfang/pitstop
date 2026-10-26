# Metadata relationship projection predecessor

Status: PROPOSED, NOT SOURCE GO. Root requested this documentation only. Fresh independent Sol medium plan review and explicit root ratification precede any Luna implementation. No source implementation, tests, database operations, native grant, collection, runtime evidence admission, installer execution, generation or adoption is authorized by this document.

## Source and evidence basis

The implementation base is verified relationship source `950e1a258bd05fbfafd27eb3454172d951a858c5`, with its inherited runtime dependencies pinned to `2cd585f953f0ece5a73b8095004550f55f396dfd`. Root must verify the eventual isolated checkout contains these exact dependencies and report relevant integration drift before source GO. Existing runtime binding source a470 and the inherited binding implementation are diagnostic context, not an authorization to change their contracts.

The relationship receipt for run `prefixrels-20261026-203309-root1` has independently reviewed index byte SHA256 `88b6a4a59bd6f5f6d2790c86f083e8f02cecfa11e493206dd85d442e85939fa1`. Its raw root is `/workspace/slowlane-metadata-reference-relationships-cloud-20261026/apps/web/scripts/recovery/.work/canonical-runtime-relationship-evidence/prefixrels-20261026-203309-root1`. There are fourteen complete P2/supplemental/relationship datasets, prefixes -1 through 12. Receipt PASS establishes observed evidence integrity, not metadata approval.

Actual `canonical-catalog-binding.ts` currently has two distinct problems: `assertSupplementalP2Joins` requires each supplemental trigger to exist in P2 although P2 excludes internal triggers; `portableSupplement` removes OID fields while retaining internal trigger names and definitions containing allocation-specific names. Existing `RuntimeEvidenceManifest.catalogReferences` carries inventory, supplemental and receipt references, but no relationship sidecar reference. This package must not bypass those checks or pretend the current runtime protocol accepts sidecars.

## Exact source allowlist

Exactly three NEW files under `apps/web/scripts/recovery/`:

1. `canonical-relationship-projection.ts`
2. `canonical-relationship-projection.test.ts`
3. `vitest.canonical-relationship-projection.config.ts`

No existing file changes. In particular, P2 and supplemental collectors, relationship SQL/validators/native fixture, runtime evidence loader, catalog binding, installer, canonical SQL/history, snapshots/journal, grants and StageB's separately owned four files remain unchanged. The new config discovers only the new pure test file; it must not activate any native fixture. No database, driver, filesystem, environment, process or provider access in the projection module. Tests use explicitly synthetic in-memory data and do not load cached artifacts by default.

## Diagnostic interfaces

The module exports `deriveCanonicalRelationshipProjection({ inventory, supplemental, relationships })` and `compareCanonicalRelationshipProjections(left, right)`.

The input uses the actual P2 `CompleteCatalogInventoryV2`, `SupplementalCatalogInventory` and relationship inventory contracts. Validate runtime input before derivation: use the actual exported P2 assertion, relationship shape validator and `assertCanonicalReferenceRelationshipClosure`. Strictly validate consumed supplemental/P2 application-trigger fields and their coverage; inaccessible private binding helpers do not justify weakening checks. Unknown consumed fields or an unsupported shape must HOLD rather than disappear from output.

The output is a separately named, unbranded diagnostic structure. It is not `CatalogProjection`, `LoadedRuntimeEvidence`, a runtime reference, a projection approval or an installer proof. Do not construct acceptance/approval classes, success booleans or an evidence-loader-compatible envelope. Comparison returns separate semantic differences and raw/local-evidence differences, with unresolved/unsupported input yielding an explicit diagnostic HOLD or rejection. Semantic agreement alone never means complete catalog equivalence. No caller-provided fingerprint or assertion becomes authority.

## Derivation and preservation contracts

1. Run the existing complete relationship closure before constructing any portable internal-trigger identity. This includes the direct local trigger-to-FK OID edge, bidirectional P2/supplemental FK coverage, four-role matrix, exact pinned PG18 builtin function identity/OID profile and exact dependency closure. Unknown versions/profiles, inheritance/partition cases, missing/extra rows or unresolved handles HOLD. No fallback to name matching.
2. Application triggers must have an exact bidirectional P2/supplemental counterpart, joined by local OID and checked against qualified routine identity and all common properties. Preserve application trigger names and raw definitions exactly. Internal sidecar coverage does not excuse an unmatched application trigger, application routine or extra supplemental trigger.
3. An internal trigger's derived identity is the qualified FK identity plus its typed role, not an OID-bearing trigger name. Bind the qualified child table and constraint name, qualified parent table, ordered local/referenced columns and exact role. Repeated table pairs and self-FKs remain distinct. No joining by table pair alone, RI name suffix, guessed OID or array position.
4. Preserve all semantic attributes. FK data includes constraint kind/name, ordered paired columns, match/update/delete actions, validation, deferrability/initial deferral, locality/inheritance flags, qualified relation identities/kinds and qualified supporting-index identity. Trigger data includes event bits, enabled/internal flags, arguments and count, update columns, WHEN expression, transition tables, deferral, parent/related relation information and qualified function kind/signature/language. No sorting within ordered columns or argument data. Ordinary collection ordering may be made deterministic only by unambiguous structured identities.
5. Resolve dependency handles structurally to qualified FK, table, column and supporting-index identities. Preserve dependency kind, source/reference catalog, subobject/attnum associations and ordered-column information. Local attnums remain in local evidence as well as their validated column-name resolution; do not silently discard a changed ordinal. Keep the exact allowed absence of ordinary builtin function dependency edges; reject fabricated extra edges. Builtin identity comes from the accepted pinned PG18 profile, not a public lookalike or guessed normal dependency.
6. Retain every raw input row/property, local OID, attnum, internal name, definition and dependency in accompanying local physical evidence or an exact lossless association with the original input. Do not mutate input objects. Raw names and deparsed definitions are not rewritten, parsed into normalized SQL or regex-replaced. The derived semantic component is a new diagnostic representation; raw physical differences remain separately visible. Any property not safely represented remains visible as unresolved, never silently treated as equivalent.
7. A raw internal name/definition difference may coexist with matching derived relationship components. The comparison must report that fact without declaring full equivalence. A future independently reviewed projection specification must decide which local physical properties can be treated as allocation-specific and prove that all relevant semantics are retained. This package grants no such approval.

## Pure control matrix

Use distinct synthetic local allocation maps, explicitly labelled synthetic, while preserving the actual pinned builtin function OIDs. Cover at least:

- Determinism and input immutability; all raw/local attributes survive in diagnostic evidence.
- Distinct repeated-table-pair FKs and self-FKs, with four distinct typed roles per FK.
- Ordered local/target column swaps, changed column attnums, actions, match type, validation, locality, deferral and qualified supporting-index identity.
- Missing/duplicate/unexpected roles, trigger-to-wrong-FK substitution, cross-FK swaps and unresolved handles.
- Wrong builtin OID, function name/schema/kind/signature/language, public lookalikes, unknown PG/profile and unsupported inheritance/partition cases.
- Missing/extra FK column/support-index dependencies, wrong dependency kind/subobject and fabricated trigger-to-builtin normal edges; legitimate pinned builtin no-edge case remains positive.
- Missing/extra/changed application triggers and routine counterparts; exact names, definitions, WHEN, arguments and transition data remain significant.
- Unknown consumed fields/shapes, extra supplemental internal/application rows and absent sidecars HOLD.
- Synthetic OID remapping can leave derived semantic relationships equal while raw physical evidence differs; comparison reports both categories and never emits complete-equivalence or approval authority.
- A semantic mutation always appears as a semantic difference or rejection, not merely as an ignored raw difference. Changed raw definitions remain visible even where structured catalog fields agree.

Synthetic remapping proves algorithm behavior only. It is not a native collection, proof of cross-database equivalence or approval of a runtime reference.

## Root-held cached evidence analysis

After independent SOURCE PASS, root separately schedules read-only analysis against all fourteen actual cached triples. This is not permission for the implementation author to run it now. Bind the exact receipt index SHA256 above and verify the full original index/file hashes before and after analysis. No original artifact, collector output, receipt or index is overwritten. Any analysis report is a new diagnostic artifact in a separately root-selected location and does not become an approved reference.

Independently enumerate expected FK, internal role, application-trigger and dependency sets from the raw datasets, rather than checking only counts or calling the same derivation twice. Compare those independently obtained sets with the new module's result for every prefix -1 through 12. Validate exact role/function/parent bindings, ordered columns, dependency kinds/attnums, qualified supporting-index identities, raw evidence retention and no unmatched rows. Prefix 12 must retain all 223 FKs, 892 internal triggers and 5 application triggers; these counts supplement, not replace, exact set comparison. Preserve empty/prefix profiles and all raw provenance. Report any unsupported profile as HOLD.

The older StageA artifacts lack these relationship sidecars. Do not invent their missing trigger-to-FK associations or retrofit their immutable raw files. Actual cross-database same-prefix relationship comparison requires a separate root-granted collection with complete sidecars and independent receipt review. Neither the single native collection nor synthetic OID remapping establishes that acceptance gate.

## Subsequent gates and Policy B boundaries

A later separately planned runtime/reference protocol amendment must add mandatory hash-bound relationship references, validate them in the loader, bind source/dependency/profile pins and use an independently approved projection specification. Existing missing-proof and root-review gates remain fail-closed. Wiring the new module into catalog binding, constructing complete portable catalog comparisons or producing approved references is outside this package.

StageB bootstrap acceptance, exact installer-infrastructure evidence, transaction-admissibility proofs, native cross-database collection, runtime source-pin updates and any metadata admission remain separate gates. No factory, installer execution, Kit invocation, generation, schema adoption, applied marker or ledger write follows from this package.

Selected Policy B preserves canonical 0000-0012 SQL, inherited snapshots/journal and original diagnostic evidence. Retain the known historical seven CHECK/two FK omissions and users physical-column-order discrepancy. Do not normalize away FK target/unique-column order or opclass extraction defects. Four declared-versus-realized overlong names require their own reviewed mapping, not general truncation equivalence. Final prospective model/catalog/tool parity, unsupported SQL preservation and generation/adoption acceptance remain open. Relationship diagnostics do not waive any of these obligations.

## Delivery and approval boundary

Luna may implement only after independent Sol plan PASS and root's exact three-file source GO. Return source pin, precise three-file diff, pure check results and unresolved properties without claiming native execution or full equivalence. Independent source review precedes root's separately scheduled cached analysis. Root remains sole integration and execution owner. This document itself records a proposal only; no implementation or execution has occurred.
