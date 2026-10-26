# Second relationship collection and cross-database diagnostic comparison

Date: 2026-10-26. Independent GPT-6.1 Sol medium planning. **DRAFT pending root ratification.** This document grants no database rename/create/connect, source change, collection, test, provider, grant issuance or metadata admission now. All later administrative actions and execution belong to root. No commit accompanies this document.

## Reviewed source and bounded purpose

Inspected unchanged relationship collector `950e1a258bd05fbfafd27eb3454172d951a858c5` in `/workspace/slowlane-metadata-reference-relationships-cloud-20261026`, including `canonical-reference-fixture.ts`, native entry point and relationship closure. Inspected unchanged diagnostic projector `4147698c674844b213c2304cabb619a4a28f1898` in `/workspace/slowlane-metadata-relationship-projection-cloud-20261026`.

The collector produces raw P2, supplemental and relationship inventories for empty prefix -1 and committed prefixes 0–12, using thirteen exact canonical files/63 hash-pinned statement units. The projector derives `relationship-only-diagnostic` semantic and losslessly retained localPhysicalEvidence components. Its comparison returns separate semanticDifferences and localEvidenceDifferences, with an explicit limitation that complete catalog equivalence and approval are not assessed.

Proposed outcome: an independently reviewed observation of same-PG18 qualified relationship diagnostic portability across TWO distinct database OIDs at each matching canonical prefix. It is not full catalog equivalence, runtime evidence admission, approved projection specification, installer execution/admissibility, generation, adoption, ledger acceptance or all-domain approval. Policy B and all historical schema/model discrepancies remain unchanged.

## Preserved evidence and preflight rehash

Root must independently enumerate and rehash every physical artifact and every indexed exact byte-size/hash before any administrative action, then repeat after collection/comparison. Preserve original receipts and indexes without rewriting them.

- Stage A original run `prefixrefs-20261026-192145-root1`: 72 physical artifacts, index SHA256 `fc07db9d68ccc0862feb004e13ad025aaa0c2ee5dc0833488b895860578b8f74`, under `/workspace/slowlane-metadata-reference-fixture-cloud-20261026/apps/web/scripts/recovery/.work/canonical-runtime-evidence/`.
- First relationship run `prefixrels-20261026-203309-root1`: 86 physical files/85 indexed artifacts, index SHA256 `88b6a4a59bd6f5f6d2790c86f083e8f02cecfa11e493206dd85d442e85939fa1`, under `/workspace/slowlane-metadata-reference-relationships-cloud-20261026/apps/web/scripts/recovery/.work/canonical-runtime-relationship-evidence/`.
- Preserve the prior independently reviewed projector report `d99f2ad5905717502c4891b2f5c20a8487080fca5bbe0f0b5a6ae1ce2e7da7e1` at `/workspace/slowlane-private-metadata-projection-20261026/cached-4147698/report.json` and its linkage receipts.

This planning review read and confirmed the TWO index byte hashes above; it did not perform the future full artifact rehash or re-review all receipts. Stage A lacks relationship sidecars and is preserved evidence only, not one operand of the new relationship comparison. Never invent those missing associations or retrofit Stage A files.

## Root-only preservation rename contract

Root-supplied current target identity, requiring fresh independent verification before action:

- Fixed name `slowlane_metadata_prefix_relationships_20261026`, OID `366511`.
- Database owner and session/current role `slowlane_test`, PostgreSQL version_num `180006`.
- Raw server address/CIDR `172.17.0.2/32`, actual server port `5432` and postmaster start `2026-10-26 10:08:43.922847+00`.
- Literal client endpoint remains `127.0.0.1:55432`; raw server identity is never a connection selector.

These are parent-supplied expected facts, not independently observed live facts in this planning turn. Root must verify exact database/owner/OID/server identity, no active fixture grant/pointer and no sessions on that database, using independent read-only observations. Inspect/revoke any outstanding grant explicitly and preserve its bytes/status receipt before proceeding. No broad session termination is authorized by this proposal; unexpected sessions mean HOLD until root resolves ownership safely.

After ratification and fresh verification, root may preserve the old database by renaming it to `slowlane_metadata_prefix_relationships_hold_366511_20261026`. This name is **59 ASCII bytes**, below PostgreSQL's 63-byte identifier limit; neither name requires truncation. Verify the hold name does not already exist. Execute rename through a separately authorized maintenance connection to another database, outside a transaction block, not through the target-bound collector. Do not drop, reset, replay, migrate or overwrite OID366511. Do not broaden this operation into changing database privileges or connection settings without another root decision.

Create an append-only external ownership-history receipt binding this plan's SHA, root action/run identity, prior grant revocation, exact original database identity and original relationship receipt/index. Record the exact quoted ALTER DATABASE command, dispatch/acknowledgement times and independent catalog observations immediately before/after: SAME OID366511, same owner, original name absent and exact hold name present, server/postmaster identity and session state. The receipt explains historical name change; it does not modify the original receipt's target fields or assert raw catalog hash equality after renaming target metadata.

If rename acknowledgement is lost, either name/OID is unexpected or concurrent sessions appear, HOLD and independently inspect before any create. Do not retry an ambiguous rename blindly. Existing old receipts remain historical evidence of the original name at collection time.

## Fresh fixed-name target and source guard coupling

Root may then create a fresh empty database with the ORIGINAL exact fixed name and owner `slowlane_test`. Its observed OID must be positive and DISTINCT from366511 and other retained targets. Root records create dispatch/acknowledgement and independent name/OID/owner observations in a separate creation/identity receipt.

The unchanged collector's `REFERENCE_TARGET.databaseName` is fixed to `slowlane_metadata_prefix_relationships_20261026`. A different database name would fail its existing source guard; the hold target is therefore deliberately not a collector target. Do not change that source constant or repoint an old grant. The new grant supplies the independently observed NEW OID and new baseline hashes.

The collector also fixes `REFERENCE_FIXTURE_PLAN_SHA256` to `fe49795bc26c48a900838264b9f7ec08483f51d039dde01066a6ad15150a3739`. Retain that required protocol field unchanged. Root's separate authorization/ownership receipt binds THIS amendment's exact SHA and the new grant hash; do not insert new grant fields or replace the fixed plan hash with this document's hash. Validate canonical serialized grant bytes, private ownership/mode/path and fresh expiry using the existing validator. A new document does not bypass source/dependency/profile checks.

Before granting collection, root independently captures the new empty P2, supplemental and relationships inventories plus the independent native relationship audit. Use the actual exported collectors and correct argument order: `assertCanonicalReferenceRelationshipClosure(relationships, inventory, supplemental)` and the independently exported relationship audit contract. Preserve all raw captures, exact hashes, audit results and target identity outside the forthcoming collector output. Require the expected empty profile, genuine plpgsql1.0 closure, pgcrypto absent with available version1.4 attested, no original Drizzle ledger and no application/installer objects. No fixture-generated baseline may self-ratify the grant.

Recheck session/current role, owner, new database OID, version, raw CIDR/port and postmaster against root's attestation. Any changed server/profile fact is HOLD for explicit re-attestation/review; do not normalize it away or silently update an expected constant.

## Unchanged collector execution, later root grant only

Use the clean exact950e1 checkout with its six source paths, exact inherited dependency pins from2cd, canonical input hashes, statement inventory and relationship query hashes. Pin Node24.22.1, pnpm12.14.0 and existing reviewed driver/runtime prerequisites. No source edits, altered SQL, qualification rewrite, alternate collector, mock proof or regenerated canonical migration. The collector executes the actual thirteen canonical files/63 units under its established transaction protocol.

Choose a fresh collision-free run ID and output root using the existing grant/entry-point rules. Old run IDs, grant bytes, output directories and pointers are never reused. Root alone writes a fresh canonical private grant bound to exact source/dependencies/query/input hashes, new target OID/server identity and independent three-part empty baseline. Bind the grant hash externally to the rename/create/attestation receipts and this amendment SHA.

Retain existing hard caps: connect10s, lock3s, statement15s, canonical-file90s, capture30s, overall240s and separate cleanup20s. Use the unchanged native harness/config, whose enclosing timeout must accommodate work plus cleanup. No extension of caps, new unbounded observer, shared target or concurrent heavy/native work. UI/tool waits yield within60s so root can report progress. Reject non-target sockets/provider calls and preserve private grant/identity material without credential logging.

The new run must produce the expected fourteen captures and thirteen committed file receipts, all63 statement acknowledgements, independent relationship audits, original-ledger absence, target/source/input/baseline linkage and cleanup/discard receipts. Root revokes/preserves the grant and removes its active pointer after terminal completion or failure. A failed/uncertain run, unresolved owned sessions, missing acknowledgements or incomplete artifacts is HOLD; preserve both databases and every attempt, never reset/drop/retry automatically.

## Independent new-receipt gate

Before portability analysis, an independent receipt reviewer must enumerate physical output and verify the new index bytes, every indexed size/hash, terminal and file receipt cross-links, source/dependency/query/canonical hashes, fresh OID distinctness, baseline bindings, all fourteen captures and exact closure/native audit coverage. Verify cleanup/session facts independently; process exit alone is not proof. Compare with the accepted86-file layout as a diagnostic expectation, but report any real additional/missing artifacts rather than forcing a count or rewriting an index.

The new receipt is observed evidence, not an approved metadata reference. If receipt review fails, do not use a partial successful prefix to claim the planned all-prefix portability result. Preserve the failed data and return HOLD.

## Root-held private414 comparison

Only after receipt review, root separately schedules read-only comparison using exact unchanged4147698 projector and pinned inherited source/dependencies. Reverify BOTH relationship collections and indexes before/after; rehash Stage A and prior diagnostic report too. Read from immutable original paths; write only new private collision-free analysis artifacts, never modify raw inventories, indexes or receipts. No DB connection is needed for this phase.

For EACH matching ordinal -1,0,…,12, bind the exact first/new inventory, supplemental and relationship paths/hashes, source/query profile, canonical prefix receipt and distinct database OID. Never compare different ordinals or infer missing sidecars. Derive with actual `deriveCanonicalRelationshipProjection({ inventory, supplemental, relationships })`, then actual `compareCanonicalRelationshipProjections(left,right)`.

Require zero semanticDifferences for every pair to record the proposed portability observation. Retain full localEvidenceDifferences and both lossless localPhysicalEvidence inputs, including raw OIDs, attnums, names, definitions, target fields and allocation differences. Do not normalize raw data, regex-rewrite deparse, drop differing fields, substitute counts for set equality or declare ignored differences harmless. Independently enumerate qualified FK/column/support-index identities, all four RI roles, application trigger/routine counterparts and dependency kind/subobject sets as a cross-check against the module, rather than comparing the same derived result twice.

The private report binds this plan SHA, projector/source/dependency/tool pins, both reviewed receipt/index hashes, preservation/creation/attestation receipts and per-prefix raw/semantic/local-difference counts and report-file hashes. Keep the projector's exact diagnosticKind and limitation. Any unsupported profile, closure error, semantic difference, missing evidence or unaccounted field is HOLD, with concrete paths/differences retained. Do not loosen the projector or collector to obtain zero differences. Raw physical differences may remain with equal relationship semantics; they remain visible and unapproved.

Rehash original Stage A72, first relationship86, prior cached report and all new collection/analysis artifacts after analysis; independently review the comparison report and unchanged-source/raw evidence linkage. No claim of complete equality follows even if all14 relationship semantic comparisons are zero.

## Release boundary and remaining gates

This plan is feasible against the actual fixed-name950collector and414diagnostic API; the 59-byte hold name and external ownership-history receipt permit preservation without a source change. Its current status remains DRAFT until root ratifies the exact document SHA and separately grants administrative/collection/analysis actions in order.

The limited accepted observation, if every gate passes, is same-PG18 cross-database same-prefix QUALIFIED RELATIONSHIP diagnostic portability across these two particular collected OIDs. It does not establish full catalog equivalence, every server/version profile, approved projection specification, runtime protocol sidecar binding, installer infrastructure/admissibility, schema adoption/generation, applied markers or metadata approval. Keep Policy B's historical CHECK/FK omissions, physical column order, ordered FK/unique targets, opclass extraction and overlong-name mapping obligations open. Stage B and all provider/financial/application activation remain independent.

No live target facts were checked and no database/source/test action was performed in this planning turn. This action writes only this new draft plan in master and makes no commit.
