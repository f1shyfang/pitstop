# Metadata parity plan — 2026-10-26

Status: evidence-backed planning only. Fresh independent plan review and explicit root source GO are required before implementation. No code GO, generation, database grant, baseline-policy selection or metadata admission is supplied by this document. Only this requested document was written during planning.

## Inspected evidence and verdict

Inspected actual local files under `/workspace/slowlane-metadata-corrections/apps/web/scripts/recovery/.work/catalog-controls-9JJGOQ` and `prefix-run-Qhorgw`, against frozen committed SQL and inherited snapshots. Execution belongs to root; this planner performed file inspection, JSON comparisons and hash calculations only, without running tests, Kit, database queries or network operations.

Both runs bind application input pin `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98`, harness `ab6ffa51b9960de98124d1fa72997f611d85edb6`, `127.0.0.1:55432`, database `slowlane_metadata_prefix_20261026`, OID `50821`, current user/owner `slowlane_test`, PostgreSQL `18.6 (Debian 18.6-1.pgdg12+2)`, postgres driver, Kit 0.31.11 and ORM 0.44.7. No grant file or environment contents were read by this planner.

The controls receipt records 14 assertions, successful rollback, identical before/after baseline hashes, identical empty/after-rollback catalog hashes, and null failure fields. It establishes the exercised catalog controls, not complete inventory or parity.

All 13 prefix catalogs and 13 fresh pull directories exist. Each pull command receipt says `passed-output-checks`. File inspection verified all recorded output-file hashes and snapshot hashes, all prefix receipt bindings to root's run identity, each pull receipt's replay-receipt hash, and all 17 frozen input hashes in the start manifest. No mismatch was found in those checks. This proves diagnostic provenance/integrity within the inspected artifacts, not field equivalence or database state now.

Final 0012 sanity counts are 158 tables, four enums, 1696 columns, 2222 catalog constraints, 401 catalog indexes and five noninternal triggers. Prefix 0011 has 2221 constraints/400 indexes. PG18 NOT NULL rows contribute to catalog constraint counts. Counts must never serve as field-parity acceptance predicates.

**Decision: stop admission/chained generation at inherited 0002.** Its frozen snapshot demonstrably lacks representable canonical objects. The installed pull additionally misserializes some supported fields. Policy A, as originally written (unchanged inherited bytes plus strict parity for every prefix), cannot currently pass. Do not generate 0003 onward or conceal differences with normalizations, hand-edited snapshots, a custom no-op entry or an unsupported-semantics exception. Root must review the B1 report and explicitly choose a revised policy; no alternative baseline is selected here.

## Demonstrated differences: preserve exact facts

Raw structural comparison of inherited snapshots to corresponding fresh pull snapshots, excluding root `id`, `prevId` and `_meta`, finds only an added empty `internal.tables` object at prefixes 0000/0001. This is a narrow observation, not a completed catalog comparator or source-union proof. Prefix 0002 has 46 leaf/category differences under that comparison, including the following substantive cases.

### Frozen inherited snapshot omissions

The following seven named CHECKs exist in canonical `0002_identity_foundation.sql`, the independent 0002 catalog and fresh pull, but not in inherited `meta/0002_snapshot.json`:

- `identity_audit_actor_kind_check`.
- `identity_invitation_attempt_status_check`.
- `identity_invitation_attempt_sequence_positive`.
- `identity_invitations_status_check`.
- `identity_invitations_delivery_status_check`.
- `identity_invitations_attempt_sequence_nonnegative`.
- `identity_preferences_version_positive`.

The frozen snapshot also omits the representable FK structures `identity_workspaces_owner_membership_fk` and `identity_member_preferences_membership_fk`, canonically added at SQL lines 144 and 146. Deferrability of the former is unsupported, but its entire FK structure is not therefore an allowable omission. Classify the missing FK structure separately from its unsupported deferred flags.

### Actual constraint identifiers differ from frozen snapshot identifiers

Canonical SQL declares the longer names below; frozen 0002 records them. Actual 0002 catalog and fresh pull report the right-hand names. Retain both exact strings and their provenance. Do not silently truncate names in comparison or call them equal.

| Frozen/declared name | Actual catalog name |
| --- | --- |
| `identity_member_preferences_workspace_id_identity_workspaces_id_fk` (66 bytes) | `identity_member_preferences_workspace_id_identity_workspaces_id` |
| `identity_operations_result_workspace_id_identity_workspaces_id_fk` (65 bytes) | `identity_operations_result_workspace_id_identity_workspaces_id_` |
| `identity_preferences_selected_workspace_id_identity_workspaces_id_fk` (68 bytes) | `identity_preferences_selected_workspace_id_identity_workspaces_` |
| `identity_workspace_preferences_workspace_id_identity_workspaces_id_fk` (69 bytes) | `identity_workspace_preferences_workspace_id_identity_workspaces` |

The observed catalog names are 63-byte identifier realizations. An explicit future policy may distinguish declared logical names from realized PostgreSQL names with per-object evidence, but that decision must not erase these mismatches or permit general renaming. Missing supported checks/FKs remain an independent blocker even if name policy is resolved.

### Installed pull misserializes supported fields

For `identity_invitation_attempts_tenant_invite_fk`, canonical SQL and catalog agree on local `(workspace_id, invitation_id)` targeting `(workspace_id, id)`. Pull snapshot and extracted TypeScript instead target `(id, workspace_id)`. Do not reorder either side to conceal this difference.

Catalog/canonical unique column order is `(invitation_id, sequence)` for `identity_invitation_attempts_invitation_sequence_unique` and `(actor_user_id, operation_id)` for `identity_operations_actor_operation_unique`. Fresh pull snapshot and TypeScript reverse those orders. Preserve order in parity even when uniqueness of a set of rows could coincide.

Catalog `identity_audit_workspace_created_idx` has ordered operator classes `[uuid_ops, timestamptz_ops, uuid_ops]`. Pull snapshot and extracted `schema.ts:237` assign `timestamptz_ops` to all three keys, including UUID columns. Other observed examples include `identity_invitation_attempts_queue_idx` (catalog `[text_ops, timestamptz_ops]`, pull both `text_ops`) and `identity_memberships_user_joined_idx` (catalog `[uuid_ops, timestamptz_ops, uuid_ops]`, pull all `timestamptz_ops`). These are real extraction defects, not harmless default syntax or proof that canonical indexes are wrong.

Other raw differences include explicit versus omitted public FK target schema, expression deparsing, default operator-class annotations and empty internal metadata. B1 must enumerate and classify them individually; this plan does not approve their normalization. No installed-package patch, schema declaration rewrite or metadata alteration is authorized.

## B1: smallest next package — offline inherited parity and SQL-only inventory specification

Implement a pure, file-driven report/comparator first. It must run without any database connection, credentials, grant or Kit CLI command. Inputs are the exact frozen 0000–0002 snapshots/canonical hashes and root-preserved A2 catalog/pull receipts/artifacts. Root revokes the A2 execution grant after preserving evidence; B1 must not depend on an active grant.

Root's subsequent disposition: the A2 active grant has been revoked and archived outside Git; database OID 50821 remains preserved with canonical 0000–0012. Root saved a summary of all 13 command receipts and catalog hashes in master evidence. No current script has native execution authority, and B1 source GO has not been issued.

Source-write allowlist under `apps/web/scripts/recovery/`:

- NEW `snapshot-parity.ts`: typed field projections/comparisons for inherited 0000–0002, with exhaustive mismatch reporting and fail-closed unsupported/unknown cases.
- NEW `snapshot-parity.test.ts`: meaningful pure mutation controls and compact sanitized fixtures embedded in tests; no copied huge raw receipts, database clients or test environment credentials.
- NEW `parity-report.ts`: read-only artifact loader, receipt/hash/pin validation and uniquely named ignored JSON/Markdown reports. It must not mutate inputs or call generate/pull/migrate/push. A standalone entrypoint avoids changing native dispatch/grants.
- NEW `unsupported-semantics.ts`: precise SQL-only inventory specification and assertions over available artifacts, explicitly marking unavailable routine-definition evidence as missing. Do not claim the old catalog contains routine bodies.
- NEW `unsupported-semantics.test.ts`: canonical-introduction/hash/object classification controls and missing-evidence rejection.
- `vitest.config.ts`: extend its include list to exactly the existing `recovery.test.ts` and the new `snapshot-parity.test.ts` and `unsupported-semantics.test.ts`; do not broaden discovery to native or other application suites.

Documentation changes are limited to this plan and `metadata-recovery-harness-2026-10-26.md`. Existing `catalog.ts`, native grants/runners, `history.ts`, `generate.ts`, registered gate, source/domain schemas, SQL and committed metadata remain outside B1's source allowlist. If factoring existing ledger exports is needed, amend/review the exact small dependency change first. No package/lockfile or installed-tool changes. Root-owned evidence copies must be separately authorized; do not embed local credentials or grant files in reports.

### Passive artifact loader and evidence verdicts

The loader is passive: read JSON/text and calculate hashes only. Never import or evaluate emitted TypeScript, execute SQL, invoke Kit/native tools, read environment/grant/credential files, or execute commands embedded in artifacts. Treat embedded filenames/paths as untrusted data: resolve only beneath explicitly supplied evidence roots, reject traversal or symlink escape, and never follow arbitrary receipt paths. Create a unique ignored report directory, refuse any input/output collision or overlap, and never overwrite evidence or an earlier report.

Validate actual file bytes against recorded hashes, not just agreement between receipt strings. Verify frozen inherited and canonical hashes, exact prefix/file identities, replay-to-pull receipt links, snapshot/journal/output hash links and required artifact presence. Bind each accepted A2 input to its application pin, A2 harness pin, Kit/ORM versions, actual driver, server version, database name/OID/current-user/owner and connection-target identity. Validate consistency across the root-preserved summary and original receipts/catalogs. Preserve raw-byte hashes and the particular recorded JSON serialization used by a link; do not silently replace a recorded byte/hash contract with normalized JSON equivalence.

Record the B1 reporter's own reviewed source commit separately from A2 harness `ab6ffa51b9960de98124d1fa72997f611d85edb6`. A new reporter commit must not masquerade as the native harness that created A2 evidence. Distinguish original artifact paths from any authorized preserved copies and retain their content hashes/provenance.

Malformed, missing, inconsistent or tampered evidence produces `INVALID_EVIDENCE`, not equality, a harmless normalization or a parity conclusion. Only valid evidence enters field comparison. Valid actual inherited 0002 evidence must yield parity `FAIL` for the demonstrated supported mismatches. A report can be produced successfully with either diagnostic verdict; its top-level evidence-validity and parity outcomes must remain distinct, and the CLI must not announce admission or a passing parity result for either condition.

### Comparator requirements

Validate version/dialect/category shapes before comparison. Preserve exact original bytes/hashes and object paths in reports; output a list of matches, supported mismatches, unsupported properties with ledger references, and missing evidence. A diagnostic report may be successfully produced while its parity verdict is FAIL. Do not equate report completion with admission.

For all ten inherited tables/85 columns at 0002 and users at 0000/0001, compare qualified identity, column order/type/nullability/default/identity/generated properties; enum order; PK/unique/check/FK names/kinds/ordered columns/target/actions; index method/key order/include/expression/predicate/uniqueness/opclass/null placement/constraint ownership; sequences and any other present object categories. Use independent catalog as authority for observed database state, not the pull snapshot as a surrogate. Root snapshot chain/hash checks remain separate metadata integrity evidence.

Map PG18 NOT NULL representation explicitly to column nullability while retaining actual `contype=n` rows and names in a separate observed-catalog section. Do not double-count these as supported snapshot constraint entries or hide named canonical constraints. Derive implicit single-column PK names and default operator classes only from explicitly reviewed canonical/tool/catalog evidence; unknown derivations fail closed.

Any normalization must be named, narrowly scoped, reversible/auditable and independently reviewed. Candidates include omitted public schema, an omitted provider-default opclass with authoritative per-type/method proof, empty tool internals and equivalent expression syntax. Do not implement regex stripping of casts/quotes/parentheses as a general equivalence engine. Preserve differing constraint names, FK column pairings, unique/index order, null semantics and object kinds. Store original and normalized forms side by side if an exception is later approved.

Require pure controls that change exactly one field in an otherwise matching case: missing CHECK/FK, changed constraint name, swapped FK target columns, swapped unique columns, incorrect UUID opclass, changed index order/null placement/predicate, changed default/type/nullability and extra objects. Reports over actual A2 artifacts must reproduce the demonstrated supported mismatches and return FAIL for inherited 0002; a green result that drops those differences is itself a review failure. Tests may use compact synthetic valid fixtures to establish positive cases, without suggesting actual 0002 passes.

Add negative controls for unknown snapshot/catalog categories and unhandled field shapes, missing unsupported-property evidence, missing required artifacts, invalid JSON, altered raw bytes, inconsistent receipt links/prefixes/pins/database identity, path escape and input/output collision. Unknown categories must fail closed or produce an explicit missing-coverage verdict; they must never be silently ignored while parity passes. Missing evidence must remain distinguishable from a genuine structural mismatch.

### Focused verification gate

After root source GO, the authorized pure verification command, run from repository root, is exactly:

```text
pnpm --filter @repo/web exec vitest run --config scripts/recovery/vitest.config.ts scripts/recovery/recovery.test.ts scripts/recovery/snapshot-parity.test.ts scripts/recovery/unsupported-semantics.test.ts --maxWorkers=1
```

Require a nonzero executed-test count, all three intended files discovered, zero failures and no skipped substitute for the required controls. A command exiting successfully with no tests is a failed verification gate. Record actual file/test counts and exact reporter commit; do not claim this command has already run. Scope Biome to B1's allowed changed files. No native/full-suite/typecheck-heavy command or dependency installation is authorized by this focused gate; root separately owns broader verification.

### Complete SQL-only inventory specification

Audit all canonical statements 0000–0012 against what installed v7 metadata can represent; the current two-entry ledger covers only the two deferred-FK properties. The specification must include at least:

- 0002: deferred flags on `public.identity_workspaces.identity_workspaces_owner_membership_fk`, with structural FK parity still required.
- 0005: `public.planning_canonical_jsonb(jsonb)` routine, including exact body/language/immutable/parallel-safe semantics.
- 0007: deferred flags on `public.publishing_accounts.publishing_accounts_credential_fk`, including tenant-composite target/action enforcement.
- 0008: `public.advertising_reject_evidence_mutation()` routine and each of its four distinct immutable triggers: `advertising_audit_events_immutable`, `advertising_reviews_snapshot_immutable`, `advertising_operations_snapshot_immutable`, `advertising_operation_steps_request_immutable`. Preserve table, event/update-column set, timing, enabled mode and exact function target.
- 0009: installed `pgcrypto` extension (observed version 1.4 in public), its identity/version/schema and authoritative extension-owned object dependencies. Do not silently ignore all public routines or extension objects.
- 0010: `public.billing_reject_ledger_mutation()` routine and `billing_ledger_append_only` trigger.

Those listed objects/properties are a minimum established by source and A2 evidence, not a claimed exhaustive final count. `plpgsql` is observed default infrastructure and must remain explicitly distinguished from canonical-added pgcrypto. For every ledger entry record introduction prefix, canonical file/hash/exact statement, qualified object, unsupported property, exact catalog requirement, required future behavioral proof and preservation rule. Missing supported checks/FKs, pull order/opclass defects and identifier discrepancies are not SQL-only exceptions.

The existing final catalog contains five noninternal trigger definitions and extension identities but no routine definitions or extension-membership inventory. B1 must mark those evidence gaps, not fabricate proofs from trigger references or canonical SQL text. A later separately reviewed `catalog.ts`/controls/read-only collection package must capture routines by qualified signature/definition, return/argument types, language, volatility, parallel/security/configuration/ownership, and exact pg_depend extension membership. Do not change A2 receipts retrospectively. A collection from the final database proves final observed definitions only; per-prefix claims need a separately justified immutable provenance rule or new root-granted replay/capture. No such native collection is authorized by B1.

## Policy stop and later work

The original policy A requires strict inherited prefix parity and unchanged 0000–0002 artifacts. The concrete missing supported objects in inherited 0002 make those simultaneous requirements fail. B1's role is to formalize that evidence and fail closed. Freeze all original bytes and retain A2 outputs, database and histories.

After independent review, root may either define a separately reviewed compatibility/adoption policy that explicitly acknowledges historical metadata defects, or select the already documented alternative final-baseline policy B. A baseline would abandon complete historical snapshot recovery as originally specified; it must never be labeled recovered 0003–0012 prefix parity. Neither option may edit historical snapshots in place, change canonical SQL or silently relabel unsupported omissions. A demonstrated pull bug alone does not justify hand-patching snapshots; any future tool/declaration correction needs its own bounded plan, version/provenance controls and bidirectional/catalog proofs.

Do not implement either policy choice in this package. No chained generation, custom entry, complete-source no-op, migrator ledger adoption or registered migration execution is authorized. Registered commands stay unconditionally blocked.

Later gates remain complete object/source parity under the selected policy, independent routine/extension inventories, both deferred-FK behavioral proofs (including unresolved-at-commit and cross-tenant rejection), immutable-trigger/function behavior, actual-driver partial-failure/ledger rollback/retry proofs, strict candidate integrity and independently granted fresh/upgrade/idempotent migrator runs. Root alone schedules native work and resolves policy/admission. Preserve reserved Publishing 0013 and all production configuration.
