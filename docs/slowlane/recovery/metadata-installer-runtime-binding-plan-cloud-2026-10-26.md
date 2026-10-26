# P4 real runtime composition — proposed exact plan

Status: Sol docs-only plan for fresh independent Sol review, 2026-10-26. Existing P4 source `a8c049a56552fcd388fa590eef567178251853ed` is independently SOURCE PASS, root109pure tests PASS and publication verified. That does not mean its real runtime is composed: CLI default remains null and prefix/infrastructure/admissibility bindings are absent. This plan is not source GO, native grant, generation, adoption or installer admission. Only this document was written; no source/tests/DB/Kit/grants/network/provider/install work occurred.

## Exact real inputs and missing implementations

Read actual accepted P2 `9e7596b8b7fc98a5e02c37d4d0886f80593d12ca`, P4a8 interfaces and the separate `metadata-catalog-v2-native-plan-cloud-2026-10-26.md`.

- P2 really exports `captureCompleteCatalog(query)`, `assertCompleteCatalogV2(value)` and `CompleteCatalogInventoryV2` with `formatVersion:2/sections`. It captures legacy structural sections plus qualified routines, trigger→routine joins and extension membership. Use these exact exports; do not invent `assertCanonicalPrefix`, installer ownership or fresh-empty exports in P2.
- P2 `assertCatalogMatchesUnion` checks table/enum identity, not complete field parity. `assertDrizzleInfrastructure` recognizes the three usual Drizzle relations, not complete namespace definitions, old ledger rows or extra routines. Neither is a sufficient P4 validator alone.
- P4 `CanonicalCatalogBinding` requires six methods: captureCompleteCatalog, assertCompleteCatalogV2, assertCanonicalPrefix, assertInstallerInfrastructure, assertFreshTargetEmpty and assertCanonicalFileAdmissible. Only the first two have real P2 producers. Remaining methods must be implemented from bound independent evidence and pure exact comparisons; no callback returning true is a real binding.
- P4 `CanonicalInstallerConfig` additionally requires actual `readInstallationLedger`/`readOriginalLedger`; current engine only receives these callbacks. Bind them to fixed catalog/SELECT queries, not supplied JSON. P4 CLI's `sourceIdentity()` must inspect the real frozen checkout instead of returning grant strings.
- Real connection helper is `acquirePostgresJsReservedSession` with exact target, version and factory. Installed locked postgres is **3.4.9**; Node24.22.1/pnpm12.14.0/Kit0.31.11/ORM0.44.7 remain pinned. No pg fallback or driver substitution in this package.

Before GO root chooses a new isolated follow-up base containing exact reviewed P4a8/P29e source and freezes dependency/source hashes. No overlapping writer may edit the same metadata worktree; wait for the original owner’s bounded completion/handoff, then reserve this follow-up explicitly. Existing refs/worktrees/artifacts remain preserved. Do not replay old private drafts.

## Independently required evidence before real write modes

No currently inspected artifact supplies all required reference truth. The old A2 catalogs are V1; final B1 is a diagnostic, not a reference authority. The separate P2 native fixture plan proves real collector query/control behavior on a fresh canonical0–12 fixture and restores its added controls; it does **not** produce all V2prefixes or installer-owned infrastructure evidence, nor final/prospective admission.

Write-mode composition must remain unavailable until root separately obtains/reviews:

1. A native P2 query/controls receipt at the exact admitted collector pin, real pgcrypto/plpgsql membership closure and qualified routine/trigger evidence. No pure fixture result may substitute.
2. New genuine V2reference captures for **empty prefix-1 and each canonical prefix0..12**, without installer infrastructure, on a separately granted canonical replay target. Every capture is tied to actual sequential canonicalSQLfile hashes/order, actual server/role/owner/endpoint/OID, collector/query/source hashes and successful collection. These are reference observations made now, not reconstructed historical snapshot metadata. Final12 alone cannot prove0..11. Read-only collection of retained final A2database can supply final evidence only under its own grant; it cannot supply earlier V2prefixes.
3. A separately reviewed disposable installer-infrastructure fixture: execute exact exported P4a8 `INSTALLER_BOOTSTRAP_DDL` on an attested empty target using a single pinned session, capture its full V2catalog plus supplemental ownership/namespace inventory, and independently verify each definition against the frozenDDL. Bootstrap fixture creates **no installation-origin/execution/adoption rows** and claims no applied canonical migration. Native immutability/control evidence remains separately recorded. This resolves bootstrap validation without trusting the installer under test to invent its own expected catalog.
4. A finite13-entry transaction-admissibility record, independently reviewed, binding every exact canonical file/hash to permitted whole-file transactional execution and required preconditions. Explicitly record canonical0009 extension privilege/absence/identity assumptions, canonical function bodies versus top-level transaction controls and every dependency prefix. A self-generated prefixhash or mere SQLsuccess is not admissibility proof. Changed hash, unknown file,0013, unsupported top-level transaction control/nontransactional operation stops.
5. Root evidence-bundle ratification binding actual raw artifact hashes/receipt links and exact permitted roles/version/projections. No generated baselineSQL/snapshot or invented expected row may enter it. Outstanding unsupported behavioral proofs remain explicit; any rule requiring their acceptance stays blocked until its separately reviewed receipt exists.

These collections/fixtures require their own exact plans, source reviews, database reservations and grants; this runtime source package neither creates their artifacts nor widens the pending P2native grant. Implementation of passive loaders/validators is independently possible beforehand, but missing evidence prevents real connection/write-mode availability. Root need not invent evidence to get a source PASS.

## Root-bound runtime grant and evidence bundle

Preserve P4v1grant and its original12-source-path identity. Add a distinct strict **runtime-binding envelope** in the new files; do not reinterpret v1 `allowedPaths` as including new runtime source. The envelope binds purpose/version, original canonical grant digest/mode, exact follow-up runtime commit/tree/path-hash inventory, P4a8/P29e dependency hashes, lock/tool versions, complete evidence-bundle digest, exact observed target identity record+digest and explicit per-mode authority/expiry/budgets. An envelope authorizes no mode its nested v1grant lacks. Both must validate independently before driver construction. Raw target fields must agree with nested grant and P4identity encoding, not merely be supplied as mutually matching arbitrary hashes.

Target record includes literal client loopback endpoint, exact database/positiveOID, session_user/current_user/owner and server version_num/observed address/port, with root-attested server identity. HostNATport55432 is separate from actual serverport. No DATABASE_URLfallback, .envloading, localhost alias expansion, URLquery/fragment/socket/service/options redirection, ambiguous encoding, mismatched role/db or ungranted remote endpoint. Do not print URLs/credential bytes. Recreated same-name DB failsOID; copied/restored target needs a new identity attestation.

Evidence bundle contains a strict path/hash manifest and immutable raw receipt/catalog references, not caller truth booleans: canonical17-input inventory; P2native receipt; empty+13prefix V2captures; installer-DDLhash/native reference; per-file admissibility record and independent review identity; projection specification version/hash. Validate exact bytes before parsing and exact receipt linkage/source/server/type identities. Verify rooted realpaths and reject traversal/symlink escape, extra/missing files, output collisions, unknown format/categories/fields, stale dependency/source hash or inconsistent prefix. Hash agreement between two caller strings is insufficient. Bundle root/digest must be independently specified by the runtime envelope; never discover latest files from .work or evaluate emittedTypeScript.

No existing evidence/report is rewritten. New artifacts are retained in separately root-reserved unique ignored directories, with original source paths/hashes retained. No generated snapshot, UUIDchain, migration marker or ledger adoption is produced by the passive loader.

## Concrete real driver and CLI composition

Add a separate lazy wrapper entrypoint; leave original `canonical-cli.ts:main` null/fail-closed. The new wrapper accepts exact paths/digests for canonical grant and runtime envelope, rejects duplicate/unknown flags and validates source/evidence/target/budget contracts before importing the installed postgres implementation or constructing a client. It then supplies a concrete `CanonicalCliRuntime` to existing `runCanonicalCli` with canonical arguments. Do not monkeypatch installed modules or accept a runtime-module filename/envfactory.

`sourceIdentity()` inspects actual committed follow-up checkout, full relevant dependency tree/file hashes and frozen canonical/inherited metadata, rejects source/untracked drift except explicit ignored grant/evidence/output roots, and returns observed identities. Do not echo expectedgrant values as observedsource. Read-only Git inspection is permitted only in that later code/runtime grant; no package install or network fetch.

Use actual installed postgres module's default factory passed to `acquirePostgresJsReservedSession`, with verified3.4.9package resolution. All identity, advisorylock, setup, collector, ledger and canonicalSQL goes through the one reservedhandle's `CanonicalSession`. Retain P4explicitBEGIN/COMMIT/ROLLBACK/PID/deadline behavior; never call rootclient.begin or trust max1alone. The runtime installs real captured query/reader closures, never custom authorization booleans. An absent/incomplete verified evidence bundle returns unavailable **before driver construction**.

Proposal mode uses an explicit read-only transaction/limited query wrapper and performs only actual ledger/catalog inventory plus proposal validation; no bootstrap/origin/execution/schema write. Fresh/upgrade/resume/adopt invoke `runCanonicalInstaller` only under matching nested grant/envelope and verified references. An adoption attestation is loaded only by its exact root-granted hash from a fixed evidence root and validated against observed ledger/catalog; no arbitrary JSONskip/mark-applied path.

The wrapper runs noSQL on import. Cancellation/deadlines use existing P4clock/session boundary and a single effective envelope+nestedgrant remainingbudget. Unsupported/not-yet-composed recovery and actual-native acceptance stayHOLD; do not emit recoveredcommitted or rollbackproof merely because a callback returned. Futuremigration execution is excluded: pure boundary validation remains nonexecutable and0013 stays reserved/excluded.

## Real read-only ledger readers

`readOriginalLedger(query)` first inspects qualified `drizzle.__drizzle_migrations` existence and exact table/column/PK/default/sequence/namespace shape, not only to_regclass or relation count. Absent ledger is a distinct stable absent-schema fingerprint with zero rows; present-empty is a different fingerprint. Query rows using exact qualified identifiers, deterministic primary-keyID order and `created_at::text` to preserve PostgreSQLBIGINT epoch strings/nulls. Preserve the raw capture and schema fingerprint; no Dateconversion, millisecondtimestamp invention, update, delete, resequence or backfill. Duplicate IDs/hashes/ambiguous ordinal mapping or unexpected schema/ledger objects stop. Existing P4prefix validator maps exact canonical hashes; unknown/incomplete provenance remains adoptionblocked.

`readInstallationLedger(query)` similarly distinguishes absent infrastructure, approved bootstrap-only infrastructure with zero origin rows, exactly one installation origin and its ordered execution rows. Read every origin, reject multiple installations rather than chooseLIMIT1. Load exact fields, preserve safeinteger ordinal/PID conversion only after validation, validate immutable origin/record chain through P4actual functions and verify originalledger digest each resume/rerun. Rowabsence does not override mismatching catalog; orphan bootstrap remains a documentedHOLD unless separately authorized recovery is implemented, never a fabricated origin. No read path writes markers.

Readers accept only the engine-supplied query closure; no new connection, raw transactionfacade cast or parallelpool queries. Bound each entire multiquery ledgerinspection to one effectiveinspectiondeadline, not a reset per query. Root-bound raw query/source hashes and actual field projections remain part of evidence.

## Exact catalog validators — no caller assertion substitute

### Capture and supplemental evidence

The real binding's capture method calls actual P2 `captureCompleteCatalog(query)` and `assertCompleteCatalogV2`. It performs additional fixed read-only catalog queries, through the same query/deadline, for P2gaps needed by this protocol: relation/namespace ownership and ACL, plus exhaustive object inventory inside **both** reserved namespaces `slowlane_install` and `drizzle`. P2routine rows already expose routineowner/ACL; do not pretend it exposes tableowner. No invented P2export or mutation to its V2shape.

Store supplemental raw evidence in a binding-private sidecar associated with the exact freshly captured inventory object (for example a privateWeakMap); public assertion methods reject an object without the real capture's sidecar. Keep P2rawV2 and supplement separately hash-bound, not additional unknown V2sections/fields. Pure helpertests may use explicitly synthetic input pairs; those are not runtime capture receipts. Runtime capture stores observed data only, never expected-data booleans. Mutable testcallbacks are not installed in the real factory.

Supplemental namespace inventory must enumerate relations/indexes/sequences, composite/array types automatically owned by known tables, constraints including PG18NOTNULL, routines/triggers, policies and ACL/dependency classes needed to reject extra objects. Qualified object identity+definition/dependency/owner is checked, not merely a list of names. If a category cannot be enumerated with reviewed queries it remains missingcoverage and prevents binding, rather than ignoring the namespace. New reads supplement accepted P2; a P2query defect is reported to its owner under a separate repair plan, not silently corrected here.

### Fresh-empty

`assertFreshTargetEmpty` compares actual P2raw+supplement against the genuine emptyreference for the same reviewed server/version/role/environment profile. Require defaultpublic/plpgsql and independently observed plpgsqlmemberclosure; no pgcryptobefore its canonicalintroduction, application tables, custom routine/trigger/type, policies, extra schemas or unexpected reservednamespace objects. Systeminfrastructure exclusions must be explicit and reviewed. No claim that anyV2object with emptytables is fresh.

### Installer-owned projection

`assertInstallerInfrastructure(inventory,present)` uses actual native reference of exact P4bootstrapDDLhash plus independent definition matrix. `present:false` requires no installer schema/object. `present:true` requires **exact** expected columns/order/types/defaults/nullability, constraint kinds/names/pairings/actions, indexes/ownership, functionbody/language/security/search_path, enabled rowmutation and TRUNCATEtriggers, dependency closure, owner/ACL and no extraobject. P4`INSTALLER_INFRASTRUCTURE_OBJECTS` is useful expectedidentities, not a complete definition proof; PG18automaticNOTNULL and tabletypes must be accounted for from the native reference, never guessed absent.

Only after all installer properties pass may application comparison subtract those exact records across every affected section and the explicitly owned supplementaldependency records. Retain fullrawcatalog/hash. A foreignobject with the installer schema/name, changedtriggerbody, disabledtrigger or unknownchilddependency fails beforeprojection; never `filter(schema!=='slowlane_install')` as validation. The same rule applies to originalDrizzleinfrastructure: inspect and verify exact structure/owner/rawrows separately, not omit every object in`drizzle`. No whole-schema ignore.

### Canonical prefix

`assertCanonicalPrefix` compares remaining actual application structure with the **separately verified genuine V2reference for that exact prefix**, using a pure deterministic, versioned projection. Forprefix-1 use emptyreference+allowed verified installer infrastructure; do not fall through on a negativeordinal. Preserve fullcategory inventories, orderedcolumns/type/default/nullability, enums, PK/unique/check/FK/indexdefinitions, pairings/actions/deferrability, sequences/options/ownership, views/policies/RLS, routine/triggerdefinition/properties and extensionclosure. Counts/table-enum union/SQLhash alone are insufficient.

Only portable OID join handles may be re-expressed after actual P2crossjoinvalidation: routineOID→qualifiedkind/signature; trigger/function/parenttriggerOID→exact corresponding capturedqualifiedidentity; extensionmemberOID→class+qualifiedobjectidentity+subobject. Preserve rawOIDvalues in receipts; unresolved/duplicate/mismatched mappings fail. Never sort orderedkey/column/enum arrays. Stable rowsets can be sorted by exact qualified identity for deterministic comparison without equating different contents.

All other rawdifferences, including expressiondeparse/ACL/owner/collation/defaultopclass, stayFAIL/UNPROVED unless a separately approved evidence-backed rule explicitly covers the exact property. P1snapshot↔catalog representation candidates do not automatically authorize crosscatalog equality here. InternalOIDbearing expressiontrees need explicit portableproof; do not strip them or broadly normalize SQL. A harmless-looking difference can therefore block a target; report it rather than weaken the comparator. Full source/prospective metadata parity and unsupported behavioral proofs remain separate acceptance gates beyond reference-equality.

### Per-file SQL admissibility

`assertCanonicalFileAdmissible` validates the bound13-entry independent reviewrecord and exact ordinal/file/rawhash/predecessorprefix/runtime/server/extensionpreconditions. It is a finite approved filemanifest, not a SQLparser granting arbitraryqueries. Reject missing review/precondition/evidence, modifiedSQL,0013, filegap or a nontransactional command needing a differentprotocol. Native fixtureSQLsuccess alone cannot fill missingadmissibilityreview. No impliedIFNOTEXISTSpermission for preexistingwrongextension/objects; expectedpreprefixcatalog controls that.

## Pure implementation versus later proof gates

| Deliverable | Can be implemented/tested purely now after source GO | Cannot be claimed without future actual evidence |
|---|---|---|
| Root-envelope/passive artifact validation | Strictshape/rawhash/path/link/source/target/mode/budget controls and missingbundle rejection | Actualnativecollector result or prefixtruth. |
| Portable projection and structural guards | Explicitly synthetic fixture mutations and coverage failures | Actual routine/extension/query completeness or inferred normalization. |
| Ledger readers | Fixed SQL/contracts with injected returned rows and malformed/rawBIGINTcontrols | Real installed ledger shape/transaction/readprivilege behavior. |
| Reserveddriver/lazyfactory composition | Prove realfactory is constructed only after validatedevidence; rejectedinputs callfactory0 | Actual samePID/cancel/rollback/COMMIT/targetidentity behavior. |
| Fresh/infrastructure/prefix/admissibility validators | Missing reference/review→unavailable; complete syntheticfixtures test actualpredicates and wrongfield failures | Genuine V2prefix/empty/installer referencecaptures, unsupportedbehavior, install/adoption success. |

No fakepositive nativeproof is required to complete source implementation. Runtime availability is determined by actual root-bound evidence; no specialtestproductionflag or affirmative fallback.

## Exact proposed follow-up source allowlist

All under `apps/web/scripts/recovery/`, exactly11files:

1. New `canonical-runtime.ts` — lazy realpostgres/P2/engine composition, actualcheckout/packageidentity, realledgerreader wiring and effectivebudgets.
2. New `canonical-runtime.test.ts` — source/factory/admission/deadline/no-defaultbinding controls using explicit synthetic data only.
3. New `canonical-runtime-evidence.ts` — strict runtimeenvelope/evidencepack/admissibility loader and path/hash/provenance contracts.
4. New `canonical-runtime-evidence.test.ts` — tamper/missingprefix/forgedreceipt/source/path/mode/oldgrantnegative controls.
5. New `canonical-catalog-binding.ts` — actualP2capture+fixedsupplementalqueries/privatecapture association and pureexact validators/projection.
6. New `canonical-catalog-binding.test.ts` — completecategory/identity/definition/ownership/OIDjoin/unknownobject/no-whole-schema-ignore controls.
7. New `canonical-ledger-reader.ts` — fixed read-only original/installation namespace/schema/rowreaders with rawepochhandling.
8. New `canonical-ledger-reader.test.ts` — absentversusempty/duplicate/multipleorigin/rawBIGINT/drift/qualifiedquery controls.
9. New `canonical-runtime-cli.ts` — explicitlazy wrapper around existingCLI with paired runtime-envelope path/digestflags, no executiononimport.
10. New `canonical-runtime-cli.test.ts` — argument/missingevidence/factory0/read-onlyproposal/noenvfallback controls.
11. Existing `vitest.config.ts` — add exactly the five new pure testfiles while preserving current9explicitpurefiles; no native discovery.

No changes to originalP4canonical-*files, acceptedP2catalog/controls/unsupportedassessors, P1, nativecollectorfixture/grants, oldCLI/registered/replay/history, applicationconfig, packages/lock, canonicalSQL/inheritedmetadata, producer/domainsource or generatedbaseline. If an interface or P2supplement requires an originalfilechange, stop for amended exactownership review. No nativefixturefile is silently added.

Imports use actual committed exports only. New runtimeenvelope is validated in newfiles so originalv1grant/source12pathcontract remains unchanged; nestedgrant and follow-upenvelope must both pass. No overlappingwrite on vitestconfig until previousownerfollowup is complete/reserved. Writer reports exactstaleness/dependencyhashes before changes.

## Meaningful source tests and later runtime acceptance

Require negativecontrols for missinggenuineprefix1..11 despitevalidfinal12, V1insteadV2, tamperedcatalogbytes/receiptlinks, unreviewedadmissibility, wrongBOOTSTRAPDDLhash, fakeexpectedhash, sourcecheckoutdrift/0013, wrongtargetOID/owner/version/URL, expiredmodeenvelope, otherledgerrows and unexpectedreservednamespaceobjects. Each rejection constructs driver0 and performsSQL0 where rejection is preconnection.

Structural controls mutate one exactfield in otherwiseexplicitlysyntheticvalidreference: missingFK/check, swappedpairing/order, changedopclass, extraindex/type/routine, wrongownership/ACL, altered/disabledtrigger, forgedroutinejoin/extensionmember, falsefreshpublictable. Assert failurebeforeprojection. No passingfixture is labeled actualprefix/infrastructureproof. Add actualcollectorcallrouting tests confirming querycapability is the supplied pinnedclosure and sidecarcannot be attached to an uncapturedobject.

After source GO root may run only focused puretests/typechecking/scopedformatting at exactsource; tests/commands/counts are futureevidence, not executed here. Fresh independent Sol sourcereview precedes rootpure/publication. It may approve source while actualevidencebundle/defaultavailability remains blocked.

Later, separately planned/granted nativecomposition validation must prove actual empty/prefix/infrastructure evidencebinding, targetguard, singlePID/advisorylock/wholefileSQL+rowatomicity, originalledgerpreservation, fresh/idempotent/upgrade/adoption/restart/uncertainCOMMIT/deadline behavior and noSQLbeforefailedproof. Rootreserves dedicated disposable metadata targets, never Billing summaryDB/application/combined/A2retainedtargets by implication. No native/Clerk/provider/network or productionoperation is authorized by this source plan.

Completion claim is **real composition source implemented with fail-closed evidence gates**, not installer/adoption/runtimeacceptance or fullP4completion. Original12-file sourceapproval/root109purepass remains accurately scoped; missinggenuineV2prefix/infrastructure/admissibility and nativeproof stay explicit until independently supplied and reviewed.
