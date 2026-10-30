# Metadata final/prospective baseline policy proposal

Status: Sol docs-only recommendation for fresh independent Sol review, then explicit root policy ratification, 2026-10-26. This document does **not** select an active baseline, admit metadata, authorize source implementation, generation, Kit, database/grants, registered migration, production adoption or deployment. Root's combined round3 remains separately owned and undisturbed. Only this document was written; no source/tests/schema/native/provider/network operations occurred.

## Recommendation

Ratify documented **Policy B: a new final-state, prospective generation baseline**, subject to the staged proof gates below. Explicitly abandon the requirement to recover a passing historical snapshot for every0000–0012 prefix while retaining inherited0000–0002 bytes unchanged. Preserve historical SQL, snapshots, journal, applied-ledger evidence and every diagnostic artifact. Do not edit inherited metadata to manufacture Policy A, and do not append synthetic0003–0012 snapshots/journal rows or relabel a final snapshot as those missing historical states.

Policy B changes the metadata recovery goal, not the canonical installed schema. It does not forgive supported-field defects in the **new final/prospective model**. Final catalog/model/tool parity and unsupported SQL behavior remain mandatory before the prospective baseline is admitted. Existing databases need individually verified ledger/schema adoption; no automatic marking-applied is authorized.

## Inspected evidence and exact limits

Read the transferred recovery plan (Options A/B/C), current metadata parity/native diagnostic plans, root recovery ledger and independent diagnostic summary. Inspected actual JSON/Markdown at `/workspace/slowlane-metadata-corrections/apps/web/scripts/recovery/.work/parity-report-yBqt9y` and root's preserved `transfer-evidence/cloud-metadata-parity-diagnostic-2026-10-26.json`. These are historical artifacts, not a fresh database query.

- Reporter `bbb8620cc4c519ab3eff063f441af7eca614caba`; A2 native harness `ab6ffa51b9960de98124d1fa72997f611d85edb6`; application/canonical input pin `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98`.
- JSON SHA256 `6d7235507f8b341da7f4bd08e817aeeb443f145adb6eb72eb64b692f712e0a7c`; report labels evidence **VALID**, parity **FAIL**, admission **NOT AN ADMISSION OR POLICY DECISION**. Independent root summary says **PASS as diagnostic evidence only; strict historical-parity admission FAIL**,151 verified input hashes and root44 pure tests/3files passed.
- Native artifact identity: PostgreSQL18.6, driverpostgres, Kit0.31.11, ORM0.44.7, preserved local metadata-prefix databaseOID50821/roleslowlane_test. A2 controls and13 prefix catalogs/pulls exist; active grant was revoked. No current native authority follows from preserved target/artifacts.
- Prefix0 inherited and pull each:39matches,0differences,4coverage gaps, **INCOMPLETE**. Prefix1 each:38matches,1raw difference,4gaps, **FAIL**. Prefix2 inherited:873matches,66differences,66gaps, **FAIL**; fresh pull:945matches,58differences,67gaps, **FAIL**.

The66/58 differences are not66/58 distinct structural defects: they include raw representations and lack of reviewed normalization. Conversely0differences at prefix0 is not acceptance with4coverage gaps. Historical root ledger text saying independent report review pending is superseded only for diagnostic review by the later preserved summary; no policy/admission review is inferred.

## Why unchanged strict Policy A cannot pass

Frozen inherited0002 lacks seven representable CHECKs present in canonical SQL, independent catalog and pull: `identity_audit_actor_kind_check`, `identity_invitation_attempt_status_check`, `identity_invitation_attempt_sequence_positive`, `identity_invitations_status_check`, `identity_invitations_delivery_status_check`, `identity_invitations_attempt_sequence_nonnegative`, and `identity_preferences_version_positive`.

It also lacks the structural FKs `identity_workspaces_owner_membership_fk` and `identity_member_preferences_membership_fk`. The former's unsupported deferred flags do not make the **whole FK structure** an allowable omission. Strict supported-field prefix parity plus unchanged inherited bytes is therefore contradictory on the actual evidence. Even perfect formatting normalization or a fixed pull cannot add these missing objects without violating inherited-byte preservation.

Four declared/frozen FK names exceed PostgreSQL's63byte identifier limit and differ from realized catalog names. They remain exact recorded differences; any declared-versus-realized name policy needs per-object canonical/catalog proof and must never erase unrelated constraint renames. Their resolution alone cannot fix missing CHECK/FK structures.

Reject Policy C (copy final/empty metadata under historical names, append fabricated journal rows or custom no-op migrations standing in for structural history). A genuine zero-delta custom entry cannot be used to hide representable differences.

## Defect classification retained under Policy B

| Class | Established facts | Required disposition |
|---|---|---|
| Historical supported metadata omissions | Seven CHECKs/two structural FKs missing from inherited0002 | Preserve originals and failed diagnostic. They are historical metadata defects, not grounds to change canonical SQL or claim past parity. New final baseline must contain their supported structures. |
| Tool extraction structural defects | Fresh0002 pull reverses tenant-invite FK target order, unique-column order and assigns incorrect index opclasses (including timestamptz_ops on UUID keys) | Never normalize away. Correct the independently reviewed extraction/declaration/tool path or use complete canonical-conforming typed source as baseline producer and prove its exact output. No hand-edited snapshot or unreviewed installed-package patch. |
| Name-realization discrepancies | Four overlong declared/frozen names versus actual63byte catalog names | Preserve both names and provenance. Review a narrow declared→realized mapping separately; general rename/truncation equivalence is forbidden. |
| Representation candidates, not yet approved equality | Prefix1 `varchar(254)` versus `character varying(254)`; casted string defaults; JSON numeric/boolean versus SQL expression defaults; omitted public schema/default opclass; expression deparsing/empty internal metadata | Individually prove type/value/context equivalence with original and normalized forms retained. No regex cast/quote/parenthesis stripping. Default opclass requires type+method-specific proof. Unknown cases remain FAIL/INCOMPLETE. |
| Coverage gaps | Collation, forceRLSfalse, implicit single-column PK name, omitted/default index fields and other recorded gaps | Explicit per-property coverage/representation policy and evidence. Do not count raw gap totals as database faults or silently ignore a category. |
| Unsupported SQL-only semantics/evidence | Two deferred FKs; planning JSON canonicalizer; advertising mutation routine/four triggers; pgcrypto; Billing append-only routine/trigger | Preserve canonical SQL authority, exact inventory and future preservation checks. A2 lacks full routine bodies/qualified trigger function identity/extension membership and all behavioral proofs. Catalog presence alone does not close behavior. |
| Final source/model structural parity | Historical Brand/Pub prerequisite packages identify source kind/check/FK corrections; later corrections may already be present | Recheck exact **current** source union against final0012 catalog. Do not blindly reapply old Brand/Pub deltas or claim their historic review establishes complete present final parity. Missing supported objects/kind/order/actions/defaults remain blockers under B. |

This proposal does not classify canonical functions/triggers as disposable unsupported exceptions. Unsupported **metadata representation** requires stronger SQL/catalog/behavior preservation, not removal of those objects. An inherited/report mismatch is not automatically a canonical database structural defect.

## Frozen history and distinct prospective lineage

Freeze canonical0000–0012 hashes, including reviewed0012, plus inherited snapshots0000–0002 and original journal bytes/IDs/timestamps. Preserve all transferred refs/plans/manifests, raw A2/B1 artifacts, failed attempts, diagnostic database and old applied-ledger captures. Never rewrite an old receipt to describe a new run.

Reserved Publishing0013 remains excluded from source union, canonical manifest, final catalog target and baseline. No0013 file, migration numbering, metadata or domain source is authorized here. Future numbered migrations require root's separate reservation and integration decision; a prospective tool counter is not permission to use canonical0013.

Proposed artifact layout, to be reviewed before generation:

- Historical canonical execution remains `apps/web/drizzle/` plus immutable evidence; original journal is preserved, not repaired in place.
- New **generation-only** prospective lineage lives at a distinct proposed `apps/web/drizzle-prospective/` location after source/generation approval. Its genuine tool snapshot/journal/IDs/timestamps describe baseline creation **now**, not historic migrations. Any tool-emitted baseline CREATE SQL is a reviewed **nonexecutable proposal artifact**, never a replacement installer or a claimed executed migration.
- A separate versioned baseline manifest binds canonical0000–0012 hashes, complete source union/pins, final catalog hash, tool/driver versions, approved normalizations, SQL-only semantics ledger, generated artifact hashes and review decision. It declares `generationOnly`/not-applied semantics. No fake baseline migration ledger record is needed merely to seed generation.
- Dedicated generation config can use that prospective lineage only after review. Existing application migration config must not be pointed at a generation-only journal/proposal. Installed migrator reading this directory is forbidden until an explicit future execution protocol exists.

The exact file layout and installed Kit behavior need file-only proof. If Kit requires baseline SQL beside its metadata, retain the generated SQL in the isolated generation lineage with an enforced nonexecution guard; do not omit required files and call an invalid migration directory executable. No hand-synthesized IDs, timestamps or snapshot JSON. Never mix candidate generation history into original canonical history.

## Fresh installation procedure — policy, no execution GO

1. Root freezes reviewed source/canonical input and separately reserves a disposable verification database. Verify target identity, empty state, owner/role and installed driver/toolchain under a fresh reviewed grant. Neither old A2 target nor round3 application database is implicitly available.
2. Execute exact canonical0000–0012 SQL in order using a separately reviewed **canonical installer/manifest-driven execution path**, including routines/triggers/extensions/deferred constraints. The original incomplete journal is not falsely treated as a complete registered history; prospective baseline CREATE proposal is never executed instead.
3. Record actual canonical file/hash/order/transaction/ledger outcomes truthfully. The canonical installer ledger must be specified/tested before use; do not synthesize Drizzle timestamps or write records saying the baseline proposal ran. Failures/partial transactions retain accurate restart evidence.
4. Independently capture full final schema and SQL-only properties/behavior, compare with canonical replay, complete source union and prospective supported baseline; reject any unexplained supported mismatch, extra object or missing evidence. Re-run installer to prove safe idempotence using its actual ledger.
5. Only after all gates pass may that database be attested as matching baseline boundary. Future migration execution needs a separately reviewed boundary-aware runner which executes only post-boundary actual migrations and checks canonical/baseline identity first. It must never execute the generation-only baseline SQL.

This does not authorize a production installer, fresh native run or changing current deployment commands. Until installer/ledger protocol is independently proven, Policy B is a selected recovery strategy with execution acceptance pending.

## Existing-database adoption procedure — no ledger rewriting

1. Read-only inventory current schema and **actual** applied ledger(s), including hashes/timestamps/ordering, driver/schema/table identity and known canonical prefix. Preserve raw original records. Git's missing snapshots do not imply unapplied migrations; timestamps alone do not prove canonical file identity.
2. An exact final0000–0012 database with fully reconciled ledger/schema and SQL-only proof may receive a separate immutable **adoption attestation**, binding database identity and exact existing records to baseline manifest. This attestation is not a fabricated migration execution row. Baseline generation time never becomes an old applied migration time.
3. A verified earlier prefix requires a separately reviewed canonical upgrade mapping that preserves existing records and executes only genuinely missing canonical statements/files. Prove fresh and representative later-prefix upgrade paths before adoption. Do not rerun a canonical file merely because its snapshot is absent, or skip it merely because some ledger timestamp is later.
4. Unknown/duplicate/conflicting ledger hashes, manually altered schema, partial migration effects or unexpected structural objects block automatic adoption. Produce a discrepancy report and database-specific remediation plan; no blanket mark-all-applied, ledger delete/update, schema reset or production “repair.” Existing deployed ledgers are never rewritten by this policy.
5. Future execution checks the adoption/canonical boundary and exact next migration identity before writes. A later schema change invalidates an unverified baseline attestation until reconciled. Production adoption always needs a separate concrete reviewed plan and authorized execution; none is supplied here.

## Staged later packages and exact allowlists

These are proposed package boundaries for later review/source GO, not permission to implement now. No stage may silently grow into baseline generation/native/source-domain work. Root preserves active ownership and round3 schedule.

**P0 — policy review/ratification (now):** only this document and a later independent review artifact `docs/slowlane/recovery/metadata-baseline-policy-review-cloud-2026-10-26.md`. Root records explicit ratification in `docs/slowlane/recovery/cloud-master-2026-10-26.md`. No script/config/artifact/ledger changes. Rejection or amendments return to planning.

**P1 — pure final-baseline policy/comparison controls:** exact source allowlist under `apps/web/scripts/recovery/`: existing `snapshot-parity.ts`, `snapshot-parity.test.ts`, `unsupported-semantics.ts`, `unsupported-semantics.test.ts`, `vitest.config.ts`; new `baseline-policy.ts`, `baseline-policy.test.ts`. Add only independently approved per-property projections/normalizations and policy manifest validation, preserving raw difference provenance and fail-closed gaps. Pure controls must reject missing CHECK/FK, swapped order, incorrect opclass, changed name/kind/default/null semantics and baseline-as-historical/adoption fraud. No native drivers, Kit calls, grants or generation. `catalog.ts`, installed packages and domain sources are excluded.

**P2 — catalog completeness collection source:** exact source allowlist `apps/web/scripts/recovery/catalog.ts`, `catalog-controls.ts`, `recovery.test.ts`, `unsupported-semantics.ts`, `unsupported-semantics.test.ts`. Add qualified routine signatures/definitions/attributes and pg_depend extension membership plus negative controls; do not mutate A2 data/receipts or claim final collection is per-prefix history. No grant/native execution merely from source PASS. Root later reserves a new capture output and explicit read-only collection target/grant; raw reports remain unique ignored `.work` artifacts.

**P3 — prospective candidate generator, file-only:** exact source allowlist new `apps/web/scripts/recovery/baseline-generate.ts`, `baseline-generate.test.ts`, `drizzle.prospective.config.ts`; existing `source-snapshot.ts`, `schema-union.ts`, `vitest.config.ts`. Pure tests/config changes first; subsequent installed Kit invocation is a separately authorized file-only step. Candidate outputs only a newly reserved ignored `.work/prospective-baseline-<unique-run>/` tree, never canonical `drizzle/` or committed historical metadata. No generation now. Source-union drift may block it; any domain typed-model correction needs its own exact owner-reviewed file matrix, not P3's blanket permission. Final promoted `drizzle-prospective` artifact inventory is frozen from actual tool output and separately reviewed before committing; no guessed output bytes/path hashes admitted now.

**P4 — canonical installer/adoption protocol design:** documents only: new `docs/slowlane/recovery/metadata-baseline-install-adoption-plan-cloud-2026-10-26.md` and independent review artifact. That plan must fix exact source allowlist, separate ledgers/attestation shape, installed-driver transaction semantics, failed/partial application/retry/upgrade rules and guard commands before any installer code/native grant. Existing `registered.ts`, `history.ts`, native CLI/grant logic and application `drizzle.config.ts` are excluded from P1–P3 and remain unchanged until P4's separately ratified implementation plan. Do not adapt Policy-A registered commands by silently bypassing their13-entry requirement.

Every package needs exact source/dependency pins, fresh independent Sol review and root's scope GO. Generation artifacts, native collection, behavioral proof and installer execution each need their own later concrete grant. Baseline decision is not a standing native permission.

## Admission proof gates retained

Before baseline metadata admission: complete supported final inventory/fields across all158tables and other categories (counts alone never suffice); exact source-union and genuine generated output; reviewed representation mappings; no supported structural omissions/order/kind/opclass errors; complete SQL-only ledger; routine/extension qualified evidence; deferred-FK, canonicalizer, append-only trigger and extension behavioral probes; future-generation preservation/negative mutation tests; normal no-change generation as supplemental only.

Before execution/adoption: actual canonical installer fresh/idempotent/partial-failure and verified existing-prefix upgrade evidence, original-ledger reconciliation, independent final catalog/unsupported semantics checks, separate attestation and future-only migration-boundary tests. No marker may skip unexecuted canonical SQL. Source/model no-op and Kit check alone do not establish any of these.

Policy B can therefore be ratified without falsely claiming historical parity or immediate metadata readiness. Its useful next step is reviewed pure policy/comparator controls and catalog-completeness source, while domain/application verification continues independently. No root policy ratification, generation, execution/adoption or production GO is claimed by this authored recommendation.


## Root policy ratification

Fresh independent GPT-6.1 Sol medium review PASS for docs-only strategy selection. Root selects Policy B as specified above: preserved canonical/history artifacts plus a distinct prospective final-model generation lineage. This supersedes strict historical-prefix snapshot recovery as a prerequisite for the new lineage; it does not assert historic parity. Carry the inherited0002 users-column-order discrepancy into P1 explicitly. No metadata admission, source implementation, generation, Kit/native/grant, installer, ledger adoption or production execution follows. Each staged plan requires fresh independent review and bounded source GO.
