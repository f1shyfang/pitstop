# Stage C root execution-input checklist — proposed, 2026-10-28

**CHECKLIST FOR ROOT REVIEW, NOT AN EXECUTION GRANT.** Implements no new policy or source behavior. Governing plan remains SHA256 `14572a2f35d4534812c0ce37fd6ca9857de4c2b7570b031363fdfcfd3577690b`. This document does not create a target, authorize a connection/SQL, issue a grant, approve evidence or change the runtime. Root must independently recompute all pins and resolve the explicitly identified external-receipt choices before using it.

Source: published/verified fixture `897464a20c905dfc0eab45fa0d94a053fb195ddd`, inherited950. Root reports21 pure PASS,1 native SKIP and proper Next typegen/tsc PASS; independent source PASS. Those are source gates, not campaign execution. Root reports Stage B positive preservation and all four actual fault-trial receipts independently accepted; select the actual closure receipt bytes below. Metadata stays separate from application integration. Intelligence/native work retains its exclusive window; this checklist schedules nothing.

## 1. Freeze and independently check inputs before grants

- Require clean exact897 isolated checkout, with only the four NEW allowed files relative to950. Do not run the campaign from application master or a later unreviewed commit. Preserve the actual HOME and tool environment; do not override HOME, install dependencies, mutate the store or derive tool versions from an unpinned fallback.
- Root independently reproduces committed `git show <commit>:<path>` raw-byte hashes and matches checked-out bytes. The source observer also verifies950 ancestry, the exact four-path delta, P2/P4 historical dependency trees and the reviewed sole P4 Vitest include-list delta. No claim that897's full Git tree equals a four-file digest.
- `sourceCommit` is the40-character commit above. `sourceFiles` is the FOUR-item array below IN DECLARED ORDER. `sourceTreeSha256 = SHA256(UTF8(stableJson(sourceFiles)))`, not git tree SHA, not hashing this table, not a newline-terminated file. Static read-only recomputation here gives `e874a38bb0db080c0e245318e282545bfd29f4f79068b8086042da57bb19ab70`.
- `dependencyFiles` is the20-item array below, paths sorted lexically, deduplicated union of exported `RUNTIME_BINDING_PATHS` and `WHOLEFILE_EXTRA_DEPENDENCY_PATHS`, excluding owned source paths. Root independently recomputes the exact array; no omissions of test/config/lockfile dependencies.
- Required runtime object has EXACT keys `nodeVersion,pnpmVersion,postgresVersion,drizzleKitVersion,drizzleOrmVersion,lockfileSha256`: values `24.22.1,12.14.0,3.4.9,0.31.11,0.44.7,3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd` respectively. Here postgresVersion means postgres-js, while target.serverVersionNum is PostgreSQL180006. These are required pins, not observations newly executed by this checklist.
- Historical P4 source a8c049a56552fcd388fa590eef567178251853ed/tree c21444c880cb7e8f9c55cd7a33acb447fb94ecdc0f960f2da89aae34a2f25637; P2 source4a6c5f6d690f967f17295c635b9b20a250b76150/tree d3a8683dcd05ca22bacd5d2538ed567530531bfa39fe4ea2bb69433cb50b4271. The897 observer's actual finite path inventories and exception control these checks. `runtime.files/treeSha256` in source observation is a DIFFERENT inventory from Stage C's four sourceFiles/sourceTreeSha256; do not substitute it into the grant.

Source pin rows:

| path | sha256 |
| --- | --- |
| apps/web/scripts/recovery/canonical-wholefile-fixture.ts | b1cdd5764eeaa89961212f2313f0e7241ae6d49cd54b6ceb6e0f814ad46a5336 |
| apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts | 0dd7e63a9ae7d37b6d488047364389ae071b55dc6efa098e04648b2197306daa |
| apps/web/scripts/recovery/canonical-wholefile.postgres.integration.test.ts | aaa5dd8cb4c320c64d3c63b9489e5f9c69d92c5280a84b9d95b2b1d08d827257 |
| apps/web/scripts/recovery/vitest.canonical-wholefile.config.ts | 72eabd0350729bf25fe29dbcd120e25fb1d2f1d5ec87cea319719cf62a5dbc60 |

Dependency pin rows:

| path | sha256 |
| --- | --- |
| apps/web/scripts/recovery/canonical-catalog-binding.test.ts | 840fe234c232072ecd3565f77e556bb06096786d3e1f70a197973c33ebd48095 |
| apps/web/scripts/recovery/canonical-catalog-binding.ts | 540eb763e44fcb59dcfc752aafe695eaa45f4ffde554e19190e656e5c7b3ae69 |
| apps/web/scripts/recovery/canonical-driver.ts | b96b25d6a6fc160988712efaafc03756f7a05a0acabd1bb0e55b367a3d0b8dfa |
| apps/web/scripts/recovery/canonical-installer.ts | 9304daf03dbc0a03280810c413b7fc9bbf8feab121b8360aafee70f3792ebe5a |
| apps/web/scripts/recovery/canonical-ledger-reader.test.ts | a1fd755da0dbf6bed7ddcc81ff833b31e34dc4bda0a5a88574837eef3b9f8051 |
| apps/web/scripts/recovery/canonical-ledger-reader.ts | 1159355822cb60c3938e7539dba64331d2291ae33364c593485ad8e91e7b2173 |
| apps/web/scripts/recovery/canonical-protocol.ts | 29f2619adb5f4e0c5e773cf02e6c9db4ec2e646a0e1186912f5b116e31bd3933 |
| apps/web/scripts/recovery/canonical-reference-fixture.ts | b85af10805f6a52f08551f6cbd0bcb8975e04ca6cb13f2090acfc0d92aabb51c |
| apps/web/scripts/recovery/canonical-reference-relationships.ts | b1ef1d04d9195c2b41aa4f9eda9fb1cc2f0dd1e1306970d6ea3471d76caf5f8a |
| apps/web/scripts/recovery/canonical-runtime-cli.test.ts | 246cbb5d314e7d084bf08637f748dc6e8ce1c51afa131bcafa41a282208427bc |
| apps/web/scripts/recovery/canonical-runtime-cli.ts | 3da737d80c76c3d346580940b34bb88f6e57a92d6141c64c95b7c1d6328cc53d |
| apps/web/scripts/recovery/canonical-runtime-evidence.test.ts | c1a0ab88dddbc3225ed73b76ef624c2745d96ebf90c7bdf86b8b13a38036f167 |
| apps/web/scripts/recovery/canonical-runtime-evidence.ts | c5e61fb4607ca09530551a16522920c3c1d1ceed1fd6ff0015b05cce537572d7 |
| apps/web/scripts/recovery/canonical-runtime.test.ts | 21abbc5256464337f5102120c2694233e5fae6232aa0774acded4425ee388e77 |
| apps/web/scripts/recovery/canonical-runtime.ts | 3c5f62b82ef499474e792b7f1b6683073e18d679e72fb76e83fc4a535913d294 |
| apps/web/scripts/recovery/catalog.ts | ae4e91c614dfd1bd3b94d49ad0f317ca9495b2f7ddd184afa4f09c6e35697a2f |
| apps/web/scripts/recovery/manifest.ts | f40405c87fa0358f09ecdf1c8c141060b654b1f73810c4d06662d2e38cc1be8b |
| apps/web/scripts/recovery/unsupported-semantics.ts | 6039267d3fe15e29fe913bf1b165ad193c3b9c4383813a06780f672e878dfecd |
| apps/web/scripts/recovery/vitest.config.ts | 44cad753974c51280a60f72cf77b83edd9de51749296a383df58c51037249b91 |
| pnpm-lock.yaml | 3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd |

## 2. Immutable canonical and inherited inputs

`canonicalInputs` is EXACTLY the following13 rows, in ordinal order, each object with keys ordinal,filename,sha256 and no path key. Hash raw original SQL bytes. No qualifier adaptation, trimming, breakpoint splitting, concatenation, appended stimulus or UTF-8 loss is permitted.

| ordinal | filename | sha256 |
| --- | --- | --- |
| 0 | 0000_create_users.sql | f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f |
| 1 | 0001_sudden_salo.sql | 7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070 |
| 2 | 0002_identity_foundation.sql | cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e |
| 3 | 0003_brand.sql | 0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea |
| 4 | 0004_intelligence.sql | 8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b |
| 5 | 0005_planning.sql | 82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330 |
| 6 | 0006_creative.sql | 562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749 |
| 7 | 0007_publishing.sql | 563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef |
| 8 | 0008_advertising.sql | 2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4 |
| 9 | 0009_performance.sql | fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3 |
| 10 | 0010_billing.sql | a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce |
| 11 | 0011_provisioning.sql | 6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe |
| 12 | 0012_billing_resource_allocation_workspace_id_unique.sql | 643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de |

`canonicalManifestSha256 = SHA256(UTF8(stableJson({protocol:1,source:"5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98",files:canonicalInputs})))`; static recomputation gives `9f7dc740db40e26a57f37f8ce5d6cbe6a7b4daeb641825f3f3e0e28f37bfe3c6`.

`inheritedInputs` is EXACTLY these four path/hash rows IN THIS ORDER (Object.entries order from manifest), not sorted to a different order:

| path | sha256 |
| --- | --- |
| apps/web/drizzle/meta/0000_snapshot.json | 1198d4ac892c648c4ce137060ce0c8908ec12b1fc9a6a1e1c497cc8d02c9b8eb |
| apps/web/drizzle/meta/0001_snapshot.json | b9aab7062f6272c139da1affb126e9f0d3f24594bc762ccfc6a656877c2de602 |
| apps/web/drizzle/meta/0002_snapshot.json | ca6a8cd9f9d53f9ec3b3b1a7e419e9e2d3470bae8fcf78a8814827ce92216d8e |
| apps/web/drizzle/meta/_journal.json | a497cd30c33f01914c9e5e87e483cb6e6833a0c0888012f2c7a7cf22d8d90a1b |

Set unitCount63 and unitInventorySha256 `938f2d27a72cde13e003c56ed19172118f2680d16b23fa7efc4263f54dad98af`. Counts by file `[1,1,51,1,1,1,1,1,1,1,1,1,1]` describe prior literal-marker-split provenance ONLY. Every new construction/candidate dispatch is one UNTRIMMED original file string through the actual reserved postgres-js handle. Result-array length is not statement-count evidence. Publishing0013 remains excluded; no0014 or metadata generation.

## 3. Fifteen fixed targets, ordered phases and grant separation

Root alone verifies absence and reserves/creates each fresh dedicated database. An existing name is HOLD, not implicit drop/reset/recreate permission. These date-bearing names remain EXACT despite today's date. Every row requires its own newly observed positive OID and target identity; no OID from old fixtures is reused.

| targetId | databaseName | candidate | predecessor | construction file count |
| --- | --- | --- | --- | --- |
| candidate-00 | slowlane_metadata_wholefile_20261026_00 | 0 | -1 | 0 |
| candidate-01 | slowlane_metadata_wholefile_20261026_01 | 1 | 0 | 1 |
| candidate-02 | slowlane_metadata_wholefile_20261026_02 | 2 | 1 | 2 |
| candidate-03 | slowlane_metadata_wholefile_20261026_03 | 3 | 2 | 3 |
| candidate-04 | slowlane_metadata_wholefile_20261026_04 | 4 | 3 | 4 |
| candidate-05 | slowlane_metadata_wholefile_20261026_05 | 5 | 4 | 5 |
| candidate-06 | slowlane_metadata_wholefile_20261026_06 | 6 | 5 | 6 |
| candidate-07 | slowlane_metadata_wholefile_20261026_07 | 7 | 6 | 7 |
| candidate-08 | slowlane_metadata_wholefile_20261026_08 | 8 | 7 | 8 |
| candidate-09 | slowlane_metadata_wholefile_20261026_09 | 9 | 8 | 9 |
| candidate-10 | slowlane_metadata_wholefile_20261026_10 | 10 | 9 | 10 |
| candidate-11 | slowlane_metadata_wholefile_20261026_11 | 11 | 10 | 11 |
| candidate-12 | slowlane_metadata_wholefile_20261026_12 | 12 | 11 | 12 |
| control-post-file-error-0002 | slowlane_metadata_wholefile_error_20261026_02 | 2 | 1 | 2 |
| control-pgcrypto-present-before-0009 | slowlane_metadata_wholefile_extension_20261026_09 | 9 | 8 | 9 |

All15 construction grants begin with actual empty/plpgsql-only/pgcrypto-absent baselines. For each target:

1. Root independently attests the new empty target on a separate bounded read-only session and closes/ACKs it; no concurrent target session may remain. Issue ONLY its construction grant, unique run ID/output.
2. Invoke construction once. It commits original whole files0…n−1, one BEGIN/file/COMMIT per prerequisite; n=0 commits nothing. Require constructed-prefix terminal, exact receipts/counts/PID and actual shutdown ACK. No installation/Drizzle marker is written. Any HOLD stops this target/campaign continuation pending root review.
3. After fixture closure, independently capture the observed same-target predecessor with full eight-hash coverage. Preserve the construction terminal/index and root inspection receipt. Construction observation alone does not attest intended-schema equivalence.
4. For a positive target, issue a NEW rollback-observation grant binding that independently captured baseline, construction terminal byte SHA and same OID/history. Execute candidate n once with BEGIN/whole original file/ROLLBACK, then require separate root post-disposal inspection and exact before/after coverage equality.
5. For the error target, issue its NEW negative-control grant at prefix1; exact controlKind post-file-error-0002. It runs original0002, completes in-transaction capture, then separate fixed SELECT1/0, requires actual SQLSTATE22012 and full rollback/restoration. No extra candidate commit.
6. For the wrong-extension target, independently inspect its prefix8 first. Root alone must obtain the plan's SEPARATE bounded preparation authorization permitting exactly BEGIN / `CREATE EXTENSION pgcrypto WITH SCHEMA public VERSION '1.4'` / COMMIT for that exact OID. Record SQL hash/host+role provenance/PID/ACKs and close. Independently capture the deliberately wrong baseline with actual public pgcrypto1.4, then issue the distinct NEW negative-control grant. It must reach actual shared0009 absence predicate and deny BEFORE candidate BEGIN, candidate dispatch0, commit0, fixture DDL0; read-only precondition SQL is expected. Preserve that wrong baseline afterward; fixture never drops/repairs the extension.

Totals if complete:30 fixture invocations/grants =15 construction +13 positives +2 negatives.89 canonical construction commits =78 positives +2 error-target prerequisites +9 extension-target prerequisites. One separately authorized root-only noncanonical extension-preparation commit. Candidate execution totals14 whole-file dispatches and14 candidate rollbacks =13 positive +1 post-file error; wrong-extension observation has0 candidate dispatch/BEGIN. Overall canonical whole-file dispatch total103, including duplicated prerequisite runs, NOT103 distinct files or63 unit acknowledgements. Root independent read-only transaction counts are separate. Never count expected denial/error-control observation as positive candidate success.

## 4. Exact grant shape and private routing

Every grant's common keys are EXACT:
`protocol,issuedBy,runId,issuedAt,expiresAt,cleanupExpiresAt,planSha256,stageBRootReceiptSha256,sourceCommit,sourceTreeSha256,sourceFiles,dependencyFiles,canonicalInputs,inheritedInputs,canonicalManifestSha256,unitCount,unitInventorySha256,runtime,budgets,target,extensionProvenance,allowedPhases`.
Set protocol1,issuedBy root, planSha256 to14572a… above. Unique runId must match `[A-Za-z0-9][A-Za-z0-9._-]{7,79}`; no reuse. Timestamps are exact ISO UTC `.toISOString()` strings, issued≤now<expires, cleanupExpires>expires and difference≤20000ms. Work window expires−issued≤budgets.overallMs. Do not issue before independent baseline capture/close or let a grant expire while waiting for another native window.

Phase additions and exact values:

| phase | purpose | additions/allowedPhases |
| --- | --- | --- |
| prefix-construction | slowlane-metadata-wholefile-prefix-construction | phase,targetKind,candidateOrdinal,constructionFileCount; controlKind ONLY for a control target; allowedPhases=["prefix-construction"] |
| rollback-observation | slowlane-metadata-wholefile-rollback-observation | phase,targetKind="candidate",candidateOrdinal,constructionReceiptSha256; allowedPhases=["rollback-observation"] |
| negative-control | slowlane-metadata-wholefile-negative-control | phase,targetKind="control",controlKind,candidateOrdinal,constructionReceiptSha256,controlPreparationReceiptSha256; allowedPhases=["negative-control"] |

controlPreparationReceiptSha256 MUST be null for post-file-error-0002; MUST be actual root preparation-receipt hash for pgcrypto-present-before-0009. Do not add controlKind:null to positive grants or leave constructionFileCount on trial grants: exact-key parser rejects them. constructionFileCount equals candidateOrdinal from fixed mapping, even for controls. The15 construction grants authorize only prerequisites; no construction grant can authorize candidate commit.

budgets EXACT keys and maxima, positive safe integer milliseconds: connectMs10000,lockMs3000,statementMs90000,fileMs90000,captureMs30000,artifactMs10000,overallMs600000 for construction or180000 for observations/controls,cleanupMs20000. Root may reduce; retain sufficient actual time for reads/artifacts/cleanup and independently review any revised maxima rather than increase them ad hoc. Cleanup is one original window with reserved close/terminal time, not a new allowance per retry. postgres-js end timeout is seconds; leave897 conversion untouched.

Grant location is isolated897 repo `apps/web/scripts/recovery/.work/canonical-wholefile-grants/<runId>.json`, exact private owned nonsymlink regular file and physical containing directory; directory0700/file0600. Persist EXACT `stableJson(grant)+"\n"` bytes. `grantSha256` is SHA256 of THOSE persisted bytes including newline, computed by actual reader, not a field added to the grant. No active-run pointer is consumed by this fixture. Root may retain its own private coordination record; revoked old grants are never reused. Evidence run directory must not already exist.

Actual native invocation inputs under a later root execution grant: `SLOWLANE_WHOLEFILE_NATIVE_MODE=root-issued-single-phase`, `SLOWLANE_WHOLEFILE_GRANT_PATH=<exact private grant path>`, `SLOWLANE_WHOLEFILE_CONNECTION_URL=<exact passwordless URL>`. The native config is `scripts/recovery/vitest.canonical-wholefile.config.ts`; pinned root tooling invokes only that reviewed config/phase. This checklist executes no command. Native harness reads the grant to choose the entry point and entry point reads it again; revoke only after settlement/artifact preservation. No arbitrary callbacks/SQL/installer mode.

## 5. Exact target/identity profile — collect afresh after restart

`target` EXACT keys: targetId,databaseName,databaseOid,host,port,role,databaseOwner,serverAddress,serverPort,serverVersionNum,postmasterStart,identityAttestationSha256,predecessorThroughOrdinal,baseline,pgcryptoInstalledVersion,pgcryptoSchema,plpgsqlVersion.

Fixed client host127.0.0.1,port55432; role/databaseOwner slowlane_test; serverVersionNum STRING180006; databaseOid positive decimal STRING; plpgsqlVersion STRING1.0; schema public when pgcrypto present. URL is exact `postgres://slowlane_test@127.0.0.1:55432/<mappedName>` or postgresql equivalent, no password/query/fragment/encoded ambiguity. Client selector and raw server NAT identity are separate.

Independently observe live database name/OID/owner, session_user/current_user, raw inet_server_addr()::text, inet_server_port(), raw pg_postmaster_start_time()::text and version; retain original text representations. Do NOT copy the pre-restart postmaster time/address or derive an ISO-normalized substitute. serverPort is safe integer. Profile includes actual roleIsSuperuser/databaseCreate and pgcrypto availability/trusted/superuser/requires facts. No target-session concurrency. Root session closes before fixture collection; no blanket observer exemption.

Phase pgcryptoInstalledVersion/pgcryptoSchema values: ALL construction targets null/null; positive observations0…9 null/null; positives10…12 "1.4"/"public"; error control null/null; wrong-extension observation "1.4"/"public" after root prep. Candidate9 in-transaction becomes present and rollback returns absent; later candidates preserve actual preexisting closure. Never lie about live role or extension flags to pass admission.

## 6. Independent baseline capture: exact eight semantic-object hashes

Define `SJ = canonical-protocol.stableJson`: recursively sort OBJECT keys, retain ARRAY order, encode Date as valid ISO; JSON.stringify with no indentation/newline. Define `H(x)=SHA256(UTF8(SJ(x)))`. Raw file/index hashes are different: SHA256 of actual persisted bytes, including formatting/newline. Do not sha256sum a pretty-printed catalog file and substitute it for H(parsed catalog).

| baseline field | exact input to H |
| --- | --- |
| catalogSha256 | full real P2 V2 inventory object |
| supplementalSha256 | full real supplemental object including raw target fields |
| relationshipsSha256 | full950 relationship inventory, via canonicalReferenceRelationshipSha256 (same H) |
| originalLedgerSha256 | actual reader return `{schemaSha256,rows}`; not only schemaSha256 or old runtime original-ledger fingerprint function |
| installationLedgerSha256 | actual installation reader result, required null for this fixture |
| tablesSha256 | ordered array `{schema,name,kind}` from897 PROFILE_SQL.applicationTables |
| rowCountsSha256 | ordered array `{schema,name,count}` with count PostgreSQL decimal TEXT, all "0" |
| sequencesSha256 | object `{sequences:<raw sequence rows>,defaults:<raw identity/default rows>}`, both arrays must be empty |

Root requires a fresh dedicated reserved postgres-js3.4.9 session for each independent read-only capture, actual target identity/role checks, bounded queries/lifecycle and ACKed closure. Use a genuine read-only transaction on that single PID, unchanged actual collectors/queries, raw triples and ledger/coverage objects, before another fixture connection starts. Retain the independently observed table identity set and match P2 table coverage; count ALL ordinary in-scope tables, including unexpected/extension relations rather than sampling. Nonempty rows, any sequence/identity/default dependency, unexpected schemas, existing drizzle/slowlane_install objects or unsupported collector profile are HOLD, not repairs or omissions. Absence must be observed; no fabricated absent-ledger JSON.

Existing950 exports usable under a future separate root read-only grant: catalog.ts captureCompleteCatalog/assertCompleteCatalogV2; canonical-catalog-binding.ts captureSupplementalCatalog; canonical-reference-relationships.ts captureCanonicalReferenceRelationships/assertCanonicalReferenceRelationshipClosure/assertIndependentCanonicalReferenceRelationships/canonicalReferenceRelationshipSha256; canonical-ledger-reader.ts createCanonicalLedgerReaders({expectedOwner:"slowlane_test"}). Its actual readOriginalLedger and readInstallationLedger operate through the same real query closure. Preserve routine bodies, internal triggers/dependencies and exact PG18 profile; no comparator normalization or derived projection here.

Historical external script `/workspace/slowlane-private-metadata-relationships-20261026/attest-empty-389557-root2.mjs` demonstrates the separate read-only collector pattern only. It HARDCODES an OLD target/OID/postmaster/output, checks empty-only relationships and emits only the triple/target: DO NOT run it unchanged, reuse its baseline hashes or claim it produces all8 Stage C inputs. `captureWholefileSnapshot`, `snapshotHashes`, PROFILE_SQL and readIdentity are PRIVATE897 functions, not exportable APIs. Before first grant, root must prepare/review its own private read-only attestation script using the actual public collectors/readers plus the EXACT897 PROFILE_SQL applicationTables/sequences/sequenceDefaults/identity/extension/otherSessions queries and counting behavior. Bind that script/query hash and unchanged950/897 dependency bytes in the independent receipt. This is external root evidence work under a future read-only authority; no source API change or granted script execution follows from this checklist. If no reviewed8-hash attestor exists, grant issuance is HOLD.

Reader detail: absent original ledger returns schemaSha256 derived from `H({protocol:1,namespacePresent,shape})`, plus rows[]; use reader output rather than guessing empty namespace shape. Installation absence returns null. No inserted applied rows. Table order is schema/name SQL order; do not reorder column/FK/enum arrays or coerce decimal strings. Both original and after snapshots must retain same-target raw identity, closure, coverage and object hashes; cross-database historical prefix hashes cannot supply same-target expectations.

## 7. External extension and receipt inputs: unresolved choices must stop grants

extensionProvenance EXACT keys: extensionName="pgcrypto",version="1.4",schema="public",extensionControlFileSha256,installationScriptSha256,binaryPackageSha256,privilegeReviewId,privilegeProfile. privilegeProfile EXACT keys: roleIsSuperuser,databaseCreate,extensionRequiresSuperuser,extensionTrusted (all actual booleans), extensionRequires (actual string array, sorted/unique lowercase identifier names).

Root must independently attest actual installed pgcrypto.control bytes, actual installation SQL script bytes for1.4 (including dependency/install-chain provenance if applicable), actual supplying binary-package artifact and relation to installed shared library, package version/architecture/server/container provenance and role privileges. `pg_available_extensions`/`pg_available_extension_versions` supply availability and control facts, not host file/package hashes. Fixture compares live role/availability flags to root grant but does NOT independently read host files or validate an external review repository. Do not substitute canonical0009 SQL hash, package NAME, Docker image label, fake zeros or a JSON success boolean for any host byte digest. Do not install/change packages or elevate roles to fit the profile. Current helper's exact source predicate controls supported privilege combinations; if actual role/flags are rejected, HOLD rather than falsify them or assume a different trusted-extension rule.

Explicit schema/selection boundaries requiring ROOT resolution before grants (not filled by this document):

- stageBRootReceiptSha256 is syntactically a SHA256 only.897 does not define a closure-document format or choose one receipt among positive/fault receipts. Root must select the ACTUAL independently reviewed closure receipt artifact binding positive preservation and all four classified T1–T4 receipts, record its path/exact byte hash and source/review linkage; do not self-emit an approved boolean to fill this field.
- identityAttestationSha256 likewise has no mandated computation/loader beyond hash shape. Do not assume runtimeDatabaseIdentitySha256(target) or an old950 formula is the required value. Root must identify its concrete current identity-attestation artifact and independently reviewed byte-hash convention, including raw postmaster/server/current-session identity and this new OID, before issuance.
- binaryPackageSha256 and installationScriptSha256 have NO path/package-artifact schema in897. Root must identify which genuine installed supplying package bytes and exact install script bytes the existing reviewed host receipt attests. A shared-library hash alone cannot be silently relabeled a package-artifact hash. Missing actual bytes or ambiguous chain is HOLD pending root evidence clarification, not code changes or invented provenance. privilegeReviewId must identify that genuine external review (8…128 allowed `[A-Za-z0-9._:-]` characters with alphanumeric first); no generated test ID.
- constructionReceiptSha256/controlPreparationReceiptSha256 are only checked as hashes in code, with no receipt loader. Root must concretely select the actual persisted construction terminal receipt bytes and actual root-only preparation receipt bytes, independently verify their indexed hashes and exact OID/prefix/source/ACK linkage, and record that selection. Successful fixture self-output is not the independent baseline authority. No arbitrary hash substitute because parser accepts one.

These are external root evidence bindings, not new approval rules or permission to alter897 grant schema. Stop if root cannot identify the exact already-reviewed evidence meaning. The checklist does not approve a host, identity, closure or receipt merely by enumerating fields.

## 8. Artifact review and preservation per phase

Fixture root is exact ignored path `apps/web/scripts/recovery/.work/canonical-wholefile-evidence/<runId>` under isolated897 repo, unique private write-once directory. Expect inputs.json; before/ with catalog.json,supplemental.json,relationships.json,original-ledger.json,installation-ledger.json,table-row-coverage.json,sequence-coverage.json,identity.json,hashes.json; construction/file-NNNN/ same capture set and file-NNNN-receipt.json for each committed prerequisite; observations in-transaction/ and after-rollback/ same capture sets; wrong control after-precondition-denial/; terminal.json,index.json (and failure.json for applicable pre-session failures). Some HOLDs intentionally lack later phases; never backfill them as success.

Independently verify index hashes/byte lengths of actual persisted files, terminal crosslink and no index self-hash; terminal artifacts list is a copied earlier inventory, not proof of later mutations. Check exact canonical dispatch/BEGIN/COMMIT/ROLLBACK counts, one PID continuity, matching target identity, full row/sequence coverage and before/after object hashes. For construction compare actual sequential receipts and expected final predecessor before issuing the next grant. For post-file control check22012 came AFTER actual unchanged0002 query/capture and rollback; for wrong extension check shared absence predicate reached and no candidate BEGIN/dispatch. Any missed ACK/expired budget/unsettled promise/partial artifact/unknown outcome is HOLD; independently restored emptiness cannot retroactively grant a lost rollback ACK.

Root after-disposal independent inspection must record exact read-only script/source/tool/query pins, identity/new PID, absence of other sessions/old fixture PID, all8 hash inputs, closure and actual rollback/close ACKs, plus linkage to phase terminal/index/grant and prior independent baseline. That receipt's evidence is distinct from fixture self-capture. Revoke each consumed grant and preserve its bytes/hash/history, all target identities and raw attempts. No reset/drop/repair or automatic continuation after HOLD. Preserve original StageA72 files, both relationship86-file collections, old failed/bootstrap/fault artifacts and retained databases; no file rewrite/relabeling.

Root must review this checklist and independently compute its inputs before any campaign. Successful campaign observations remain observed-unreviewed/expected-control-observed-unreviewed with metadataAdmission:false/rootRatified:false. Finite independent whole-file admissibility review, approved full projection specification, mandatory relationship-sidecar runtime binding, intended-model parity, installer/adoption/generation and registered upgrade execution remain separate gates. No new source/schema policy, DB grant or approval is created here.
