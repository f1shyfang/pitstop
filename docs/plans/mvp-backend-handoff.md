# MVP backend implementation handoff — 11 December 2026

## READ THIS FIRST / resume pointer

This is the canonical continuation handoff for the autonomous MVP backend completion task. **The backend is NOT complete.** PRs [130](https://github.com/f1shyfang/pitstop/pull/130) and [131](https://github.com/f1shyfang/pitstop/pull/131) are merged. [PR132](https://github.com/f1shyfang/pitstop/pull/132) is an independently reviewed retention increment with all three workflow-level CI results now successful; final job/head/main/thread checks still required. The next generated-content revision increment is unfinished and deliberately preserved with known failing tests. Do not merge that unfinished checkpoint.

**First action:** recheck PR132's actual head, both native jobs, current main and unresolved review threads on GitHub, then read the [implementation handoff](mvp-backend-handoff-assets-20261211/backend-w06-dcr-implementation-handoff-20261211.md) and [native-test handoff](mvp-backend-handoff-assets-20261211/backend-w06-dcr-native-handoff-20261211.md). Reconcile current main before any merge. Resume the distribution-content revision work in `/Users/mf/.codex/worktrees/distribution-content-revision-20261211/fastlane-proj`, branch `MichaelF/distribution-content-revision-20261211`. Do not work in the original user checkout or a stale sibling.

Snapshot observations were collected at **2026-12-11 12:41 UTC / 23:41 Australia/Sydney**, with later handoff additions explicitly described below. Live GitHub/agent/process/disk states must be re-derived at use time. Source line references below describe the handoff tree; use symbols if lines drift. All27 changed source/schema/test files are preserved in unfinished checkpoint **06f07157c5b179184daaf26ab775f25426b460eb**, followed by a documentation-only handoff commit. The generated Drizzle snapshot accounts for most of the43479 added lines. This checkpoint is not verified or merge-ready. Find the documentation commit with `git log -3 --oneline`; both exact hashes are also written to the external continuation checkpoint.

Companion authorities:

- Current finite backlog: `docs/slowlane/backend-completion-20261211/backlog.json`; prefer PR132's version after merge because it reconciles current main92f9 and retention. The DCR worktree initially inherits PR131's older metadata. Do not mistake that historical wording for live GitHub state.
- Original scope: `docs/slowlane/recovery/mvp-journey-manifest-20261029.json` and the `mvp-*-journey-inventory-20261029.md` files. Original inventory source pin d6633fbc; implementation inventory itself records 40bf2b62.
- Existing durable operational history: `/Users/mf/.codex/verification/backend-planning-20261211/active-continuation.md`. A historical copy is preserved with assets; this document supersedes its stale last paragraph.
- Current DCR contract: assets `backend-w06-generated-dcr-contract-20261211.md`; independent design and SQL-impact reports beside it. Design approval is not final implementation approval.
- All original verification/evidence artifacts remain in `docs/slowlane/backend-completion-20261211/` and `/Users/mf/.codex/verification/backend-planning-20261211/`.

## Mission and explicit authorization

Complete the entire already-approved MVP backend plan through coherent reviewable increments, independent verification, CI and merges. Reconcile requirements against actual source, migrations, callers, tests and open PRs; retain one finite backlog with dependencies and acceptance evidence. Advance complete workflows, reproduce defects before repair, and verify authorization, tenant isolation, persistence, retries and relevant failure handling. Continue after each merge instead of stopping at a milestone.

The user's standing instructions include: “Merge subsequent verified PRs”; “Do not stop merely because a PR was opened, a milestone passed, or one increment finished”; “Skipped tests, mocks, and unavailable external integrations must remain explicit verification limits.” On scope ambiguity the user explicitly answered **“Keep the later MVP deferrals.”** They requested **“6.1 sol medium subagents for implementation”** and parallel work where possible. The immediate request is to create this handoff; implementation was paused for a stable transfer.

Locked deferrals: commercial payments/plans/subscriptions/credit purchases/invoices/referrals and supplier funding/settlement; supplier catalogue/offers/purchase/order/delivery/stock/assignment/purchase-origin handoff; advanced Identity including invitations/delivery, advanced roles and profile/security/admin/activity administration; separate rich Brand Kit and LinkedIn outbound workstreams. Do not reintroduce these via broad criterion references. Basic current membership, tenant isolation and retained Identity timezone remain in scope. Existing provider/new-sharing/Advertising activation gates remain; no deployment or live external provider activation is authorized merely by implementation approval.

## Progress so far / actual Git state

Repository GitHub identity is `f1shyfang/pitstop`. Local origin still uses `https://github.com/f1shyfang/fastlane-proj.git` and resolves to this repository; do not rename it unnecessarily. `git ls-remote origin refs/heads/main` at snapshot returned **92f9a6960bfdbd65997a6257287999baa4c7ec9c**.

### Merged #130: connected-account pagination

- Reviewed head **194dac1cbf1e274465f8cd9928f99dbd2b3afa3c**.
- All current-head workflows succeeded: image48776859973, quality48776860078, native48776859978.
- Independent exact-head report `backend-pr130-194dac-final-head-attestation-20261211.md` and integrity JSON are preserved in handoff assets.
- Head's entire tree equaled earlier independently reviewed95027; the intervening integration was ancestry-only. Actual head/base/main708 and zero unresolved threads were checked before readiness+squash.
- Merge commit **4827ac70aafaf04f8029d83e1bfcf807a02a6c43**. Actual main tree equaled reviewed194/950.

### Merged #131: saved generated drafts through publication

- Original reviewed head5f58 had all three CI workflows and both native jobs pass.
- Integrated actual130main via ancestry-only commit **503c0a9126fc539fef05fe12a1c2b0a12dd7f3b0**; entire tree was verified equal to reviewed5f58. This was justified by actual source/tree equality and ancestry, not a blanket conflict policy.
- Five metadata/review files committed as **eb82fd9f39de17655b5f9df9d8a66edd26be1f3b** and PR retargeted to actual main4827.
- Independent final exact-head report `backend-pr131-eb82-final-head-attestation-20261211.md` plus integrity JSON preserved.
- Final CI workflows: image48779840010, quality48779840027, native48779840084 all SUCCESS. Both native jobs149965088864 and149965089316 SUCCESS.
- Actual head/base/main4827 and zero unresolved threads checked; merged **92f9a6960bfdbd65997a6257287999baa4c7ec9c**. Fetched main's entire tree equals eb82.

### Open draft #132: content/ordinary-receipt retention

Worktree `/Users/mf/.codex/worktrees/content-retention-20261211/fastlane-proj`; branch `MichaelF/content-retention-20261211`, clean head **e0adae37338025ea796ee89b411738e761f56a54**. Commits: **6ecb0dab** reviewed retention implementation/evidence; **ced78622** integrated actual main92; **e0adae37** reconciled four metadata files to current source/base and CI hash.

Integration required squash-ancestry conflict resolution. Publishing and Creative were restored exactly from actualmain92 because retention owns neither. Backlog preserved actualmain plus retention candidate; CI equals actualmain plus one retention native-suite entry. Exactly ten non-documentation files changed: nine Intelligence source/tests and the CI workflow. No SQL/model/migration changes. Independent exact-integrated-head attestation PASS: `backend-pr132-e0ad-final-head-attestation-20261211.md`, integrity JSON. It verified source hashes, unchanged81 old SQL/snapshot files, unchanged35-entry journal/baseline, all112 original obligation objects/order/counts/deferrals and134 criteria.

**Live CI snapshot at12:41UTC:** CI48782754256 in_progress; Dataset worker image48782754284 completed success; Brand Kit native PostgreSQL48782754368 completed success. PR132 draft/open/mergeable, head e0ad, base92f9. Recheck all actual jobs (including both native jobs), exact current head, main and unresolved review threads before ready+squash. No merge was done during handoff. A PR title/body saying final gates pending is historical wording, not evidence they passed.

### Historical merged increments

Earlier merged PRs/source pins retained by the backlog: #76 4eb13517; #119127df942; #123195a850c; #124e66d7a9f; #12579a4f26d; #126a413e2ca; #1275fcfd558; #128547c5932; #129708dbcff. #129 reviewed f92 and CI48773388061/48773388119/48773388072 succeeded. Consult committed evidence for their bounded behavior; do not add their overlapping test counts or promote them to current whole-backend verification.

Other open work last known: #113 head59393509256b3570df8aced0576dc6c82351ca23; #122 head4eb46ee87cdb38dfb5b3683a34709ecb588779d9. Recheck remotely before touching overlaps. Migration names0038–0043 remain reserved for other work; do not reuse them.

## Worktree map and preserved user changes

| Worktree suffix under `/Users/mf/.codex/worktrees/` | Branch/head at handoff | Use |
|---|---|---|
|distribution-content-revision-20261211/fastlane-proj|MichaelF/distribution-content-revision-20261211, startedeb82 then unfinished checkpoint|ACTIVE DCR; source/tests/schema partially implemented|
|content-retention-20261211/fastlane-proj|MichaelF/content-retention-20261211 e0ad|PR132 exact reviewed candidate; preserve clean|
|linked-draft-workflow-20261211/fastlane-proj|MichaelF/linked-draft-workflow-20261211 eb82|Merged131 evidence/dependencies|
|account-list-pagination-20261211/fastlane-proj|MichaelF/account-list-pagination-20261211 194|Merged130; dependencies removed after completion|

The old `existing-account-workflow-20261211/fastlane-proj` path **does not exist**: its clean merged129 checkout was moved/reused as DCR, switched to a fresh MichaelF branch at eb82, and attached to the chat. Old scripts importing that path must be adapted. Do not re-create a stale parallel source tree accidentally.

Original user checkout `/Users/mf/dev/fastlane-proj`: branch `MichaelF/post-library-drafting-evals`, HEADfd432d8f. Four pre-existing tracked deletions were reconfirmed and preserved:

```
 D output/pitstop-f1-film-assets.zip
 D vods_to_process/Linkedin.mp4
 D vods_to_process/X.mp4
 D vods_to_process/X_posts_only.mp4
```

Do not restore, stage, commit or delete other user work. No worktree pruning was performed. Unrelated worktrees are not part of this task.

## Active increment: immutable generated Distribution Content Revision (DCR)

Authority: `docs/slowlane/feature-planning/creative/technical-spec.md`, D7 around lines100–115. PR131 exposed an actual gap: the same verified generated bytes could be linked only with the original generation caption. A later annotation did not permit publishing a new caption without a new generation. Native reproduction used the actual route and actual captured financial/generation originals: original-caption creation200; same-variant annotationPATCH; second original-caption creation200; new-caption linkedPATCH400 where200 was required. Existing generation jobs/quotes/receipts/media/Pilot actions/bytes/reservations/usage stayed unchanged; no extra generation provider call/PUT and video usage remained1. Raw report is preserved as `backend-w06-generated-dcr-native-red-20261211.md`; raw native logs remain in the verification directory.

### Selected bounded contract (approved for implementation, not yet verified)

- First slice is generated-only YouTube caption revision over the **same verified bytes**. No new generation/AI charge; fresh review and normal existing publication charge required.
- Optional DCR references are added to linked payload and review. Original job/quote/quoted annotation remain separate from selected immutable caption annotation.
- Explicitly selected same-variant annotation may be an older immutable revision; never silently substitute the latest head. Validate exact selected revision and current readiness/policy.
- New strict POST `/api/workspaces/:workspaceId/creative/distribution-revisions` accepts only `{requestKey,creativeVersionId,mediaId,assetVersion,annotationRevisionId}`. No caller caption, digest, provenance tag, disclosure policy, object coordinates or financial fields.
- GET exact ID returns safe DTO. Same workspace/actor/requestKey + requestDigest supports replay after checking current membership **before optional media/config requirements**. Changed intent conflicts.
- Immutable DCR ID+digest are bound into publication snapshots and retention rows, and passed through the actual effect/media-reader path. Legacy absent-DCR canonical JSON/digests must remain byte-exact unchanged.
- DCR is a locator, not a permanent byte hold. Actual review/confirmed publication retentions remain the holds. Archive/deletion deny fresh review while legitimate original terminal financial reconciliation/replay remains possible.
- Existing Instagram/TikTok legacy original paths remain. Other provider DCR modes are explicitly unsupported in this increment; they remain unfinished local backlog, **not a new user deferral**. Custom/local_render source tags remain unsupported until actual proof producer exists. Advertising's separate image CreativeAssetPort stays unchanged; do not add global video/DCR requirements or enable activation.

### Source ownership and all unfinished edits

Root owns typed models, SQL/migration/meta, baseline/parity/history, CI, evidence and backlog. Implementation agent B owns Creative/Publishing application/adapter/routes and portable tests. Native agent C owns exactly two new native files. They share the DCR worktree and must not revert one another.

Root's source edits:

1. `apps/web/src/modules/creative/infrastructure/schema.ts:1235` adds `creativeDistributionContentRevisions` with29 required fields, primary/composite foreign keys, immutable-policy checks, request/audit uniqueness. Fields: id,workspaceId,createdBy,requestKey,requestDigest,protocol,provenanceTag,creativeVersionId,mediaId,mediaVersion,annotationRevisionId,annotationRevision,caption,sourceJobId,executionApprovalId,originalAnnotationRevisionId,originalSourceRevision,originalApprovalDigest,objectKey,objectVersion,checksumSha256,byteSize,contentType,mandatoryFacts,mandatoryDisclosures,policyRevision,contentDigest,birthAuditId,createdAt.
2. Same model adds nullable `distributionRevisionId`/`distributionContentDigest` pair and composite FK to `creativeDistributionRetentions` around1293. Pair check requires BOTH NULL or BOTH explicitly nonnull and valid digest. SQL CHECK permits UNKNOWN, so do not omit explicit nonnull tests.
3. `apps/web/src/modules/publishing/infrastructure/schema.ts` adds same pair/FK to placement snapshots; nonnull requires youtube_shorts.
4. `apps/web/drizzle/0049_generated_distribution_content_revision.sql` and generated `meta/0035_snapshot.json`; journal appends idx35/tag0049,36 total entries. Guarded generator initially named SQL0035; root renamed only newly generated SQL/tag to0049 because older0038–43 are reserved. Snapshot ordinal0035 is correct. Existing migrations are untouched.
5. Current-prefix expectations only: `creative/infrastructure/generated-output-deletion.native-fixture.ts` expects36/last0049; `intelligence/infrastructure/pilot-research-protocol.postgres.integration.test.ts` title/count36. Historical32/34/35 fixtures must remain historical.
6. `apps/web/drizzle-native-baseline.json` **still records35**. Fresh36 canonical/model parity, complete history, baseline recording and guarded no-op generation are outstanding; do not blindly hand-edit it.

Implementation agent source edits (unfinished; see its handoff report for latest exact state):

- NEW Creative application/distribution-content-revisions.ts (strict input, protocol, types, request digest).
- NEW Creative infrastructure/postgres-distribution-content-repository.ts (exact-row load, safe projection, actual AppTx producer; use `appendAuditReturningId`, not void appendAudit).
- NEW Creative presentation/distribution-content-handlers.ts and two collection/item API routes (actual requireActor + workspace transaction/read boundaries, lazy media factory).
- Creative infrastructure/audit.ts adds safe birth action; distribution-media.ts resolves/validates DCR and generated source. Additional publishing-media.ts changes may be needed; inspect B report instead of assuming completion.
- Publishing contracts.ts and scheduling-contracts.ts add optional locator; application/ports.ts, linked-drafts.ts, scheduling.ts wire source and review; domain/approval.ts includes optional digest fields without changing legacy canonical payload; infrastructure/repository.ts persists snapshot/retention fields; infrastructure/pilot-publication-repository.ts maps them in actual effect snapshots; composition.ts/presentation handlers wire paths.
- At initial handoff status18 existing tracked source/meta files were modified, eight new source/schema path groups appeared. The exact complete checkpoint diff, not this count, is authoritative. No production behavior pass has been established for these edits.

Native agent C owns NEW `apps/web/src/modules/publishing/infrastructure/generated-content-revision.postgres.integration.test.ts` and `generated-content-revision.test-fixture.ts`. It drafted positive actual publication and negative cases but has **not run the final new workflow**. Cases cover same bytes/new caption/new post without new generation, audit rollback/replay/config loss/membership removal, strict fields/references/unsupported modes, archive/delete/fresh-review denial/original replay/no hidden hold, SQL birth/mutation/binding pairs. Exact current test count is in its report; do not infer passing tests from case definitions.

### SQL guard mechanics / review outstanding

In0049:

- `creative_dcr_content_digest` builds canonical server-side SHA256 from JSONB array of protocol/tag/workspace/row/source/selected annotation/caption/original provenance/object/facts/policy fields, excluding request/audit/time/digest. Adapter omits content_digest; BEFORE INSERT computes it and rejects a supplied wrong value23514.
- `creative_dcr_assert_generated` checks actual variant/creative/media/job/quote/selected+original annotations, output_verified/captured, approved consumed quote, equal input snapshots/hashes, actual generated-output coordinates and result manifest. Current-readiness variant additionally checks not archived/deleted, media ready/version/quota/upload completion and no0045 deletion record. Policy is1 with exact generated/syntheticMedia facts and synthetic_media disclosure.
- Deferred birth trigger checks current member and genuine matching birth audit in the same transaction (`audit.xmin` modulo transaction ID), plus generated readiness. This same-transaction mechanism still needs independent review/native edge proof; nested savepoints may matter.
- DCR UPDATE/DELETE/TRUNCATE deny55000. Wrong birth:23514 `Distribution content requires current generated proof, member and original audit`; wrong supplied digest:23514 `Distribution content digest mismatch`.
- `creative_dcr_snapshot_matches` around134 checks exact DCR binding/caption/bytes/original provenance/policy/disclosures. It deliberately excludes mutable readiness/member checks so terminal financial reconciliation remains possible after archive/key loss.
- Snapshot INSERT checks exact binding plus current readiness; DCR snapshots cannot mutate/delete/truncate; legacy null-pair behavior remains. Wrong binding23514 `Snapshot content revision binding mismatch`.
- Retention INSERT matches DCR+snapshot+original source, unreleased hold and readiness. Binding mutations denied; DCR retained rows otherwise immutable except released_at NULL→timestamp, which remains allowed. Wrong binding23514 `Retention content revision binding mismatch`; pair constraints `creative_retention_dcr_pair_ck`, `publishing_snapshot_dcr_pair_ck`.
- `publishing_post_assert_admission` around208 retains actual0033 dispatcher and adds exact snapshot/active DCR retention pairing. `publishing_post_assert_bound` around214 retains dispatcher and exact immutable snapshot binding, without adding active-hold/current-readiness requirements to terminal financial originals.
- Need independent review of actual0049/model implementation, actual effect-reader coverage, audit semantics and legacy paths. Only design/impact review passed so far.

### Current verification, known failures and NOT-completion claims

1. Guarded generation PASS (`backend-w06-dcr-schema-generation-20261211.log`). This establishes generator admission only.
2. Root canonical migration smoke session48178 was polled at handoff and **exited0**. Raw `w06-dcr-migration36-first.log`: actual PostgreSQL17, actual36 migrations fresh+rereun PASS, namespace removed. **1 passed,9 deliberately not selected**, duration2.14s.0049 SHA78e02b7697fe0690b32568e90a82343e4cd7fd37715ed686e2c1fc256d2eee74 at this run. It is not model parity or DCR workflow proof.
3. B first portable run **42 failed,9 passed,3 files,6.70s**. Observed42703: minimal PGlite fixture `publishing_placement_snapshots` lacks newly typed `distribution_revision_id`/digest columns. Preserve failure and update correct test fixture schema; do not remove real persistence fields or bypass production guards to make it green. Other failures need classification, not blanket dismissal.
4. B first full TypeScript attempt reports missing RouteContext across existing Intelligence routes because this recycled checkout lacks Next generated route types. Run proper `next typegen` before typecheck; do not edit unrelated routes just to silence it. No full types PASS yet.
5. No final DCR native, production build, model parity, native history, final source review or CI pass. No DCR PR exists. Checkpoint is intentionally unfinished.
6. Pending additional native fault strategy approved: invoke actual route/AppTx so it produces genuine audit/row; instrument same transaction to remove membership, then SET CONSTRAINTS ALL IMMEDIATE, expect exact23514 deferred birth guard and complete audit/row/membership rollback. Do not manufacture a positive financial/audit original. This was approved as bounded fault injection but not yet implemented/run at stop.

## Retention132 behavior and evidence to preserve

The worker enforces a conservative365-day maximum: evidence uses oldest retained revision captured_at (a fresh correction cannot renew older content); independent insights use created_at, never status updated_at. Evidence expiry reuses actual all-revision erasure/suppression, original financial cancellation intent and real Planning invalidation delivery. Insight expiry scrubs own text/provider metadata and exact own ordinary receipt data while preserving healthy cited evidence.

Exact ordinary receipt allowlist: competitor.update; audiences.replace; evidence.create/correct/redact; insight.create/edit/accept/archive; opportunity.create/revalidate/archive. Protect competitor.create/archive/restore, research.create/cancel and every unknown operation regardless of expiry/state. No financial original deletion. Separate caps10 content and10 ordinary receipts; workspace→state→row locks with SKIP LOCKED; truthful due counts and content-free same-AppTx audits.

Actual reproduced defect: missing active erasure key made default worker503 before legitimate unknown Research cancellation could reconcile. Repair preflights only owning typed IntelligenceError(unavailable,erasure_keyring_unavailable) outside SQL, skips evidence expiry with due counts preserved, permits independent maintenance/original reconciliation. No broad SQL/audit swallowing; source erasure and new ingestion remain fail-closed.

Final evidence (bounded, overlapping runs never summed):

- Initial3 genuine REDs; later key-loss RED1.
- Final focused portable51PASS4files6.07s; full types and production build PASS.
- Refined new native13PASS16.60s.
- First broad144PASS/1FAIL119.27s: prior privacy regex matched legitimate new numeric counter field names. Narrow assertion repair checks every value number|boolean and applies content regex to serialized values; count/age/delivery assertions unchanged. Reviewed native file hash3f737285cd774784e47ce6a95c306cee2b890aecc69ac773e7ceba55bb87902a.
- Affected retry11+new13=24PASS29.76s.
- Next broad144PASS/1ENVFAIL121.01s: PostgreSQL53100 disk-full while creating fixture before test. Preserve as environmental failed gate, not pass.
- After only owned cache/archive-verified scratch cleanup, **145/145PASS12files108.05s**; exact source unchanged. `w03-content-retention-native-disk-recovered-final.log` SHA69769ff27b300a694b09db0ee3971f3cc6a0b1d5877b2310f531a1df7533ccf8.
- Final exact native suite SHA45a633b8f37892bce80581cd0c76a790851556962d23c909c252b18ff929c127; helper1f27da7c234ca318c1f26d8e5d5a900d1af2dd8248a945e2916c09f32637493b.
- Cleanup attested exact server/OID/extensions, zero owned namespaces/other clients, own connection closed.
- Retention evidence package contains18 native raw gzip and7 portable raw gzip logs with raw/compressed hash manifests, source hashes, contract/source/native/package independent reviews. Exact PR132 source review PASS; still verify current hosted CI.

Explicit limits: controlled provider transports and Planning prerequisites are not live provider proof; earlier licensing deadlines are not inferred from a policy hash or secret age; deployed key custody/retention, real scheduled invocation, backup restoration/suppression remain operational verification limits. No whole W03 acceptance from this increment.

## Finite backlog / data census

At handoff, backlog counts read from source:90 original included groups +13 supplemental leaves +9 Creative family rows =112 finite obligations;134 criteria;46 catalog slugs;9 workflow units. Current whole-obligation accepted=0. This is deliberately conservative all-clause acceptance, not a claim that no implementation exists. Original objects/order/deferrals must remain intact; record bounded implementation and verification separately.

Current workflow priority ordering is W03,W02,W04,W06,W08,W05,W07,W01,W09. Reassess after every increment; do not invent endless cleanup or displace actual unfinished workflows with small local improvements. Read each current_overlay/current_next and dependency in backlog. Known remaining areas include:

- W03 earlier licensing/deployed keys/backup restoration and retained sharing gates; independent deterministic gaps still proceed.
- W06 active DCR; undated Planning queue, Identity timezone, owner automation and review cleanup remain unfinished.
- W05 non-AI formats and46-family catalog semantics remain; do not invent renderers/prices or count family aliases as actual supported formats.
- W08 consent purge/learning handoff remain.
- W04 browser/live OAuth evidence remains unverified, even though bounded server/account increments merged.

Readonly next-calendar audit is preserved. Actual Publishing dated month projection/paging already exists; `coverage.plannedDrafts` is literally unavailable. Client defaults device timezone rather than persisted Identity actor.timezone/preferenceVersion. Planning GETcalendar falls back503; GETreview-queue uses25 default/max100 with no cursor and full brief snapshot. Planning readMonth port already exists. No calendar/automation implementation has started; no new Advertising dates or automation was authorized. These are candidate existing-scope next seams after DCR, not a replacement backlog.

## Agents / ownership at transfer

Existing agents are GPT-6.1 Sol medium as explicitly requested. Root plus three agents use all four slots. Old agents with completed status can be resumed using followup_task; running agents receive send_message. If a new session cannot access them, spawn new isolated-role agents with available model matching user preference and provide this handoff/ownership. Do not silently choose an unavailable exact model.

- `/root/planning_runtime_integration` (B): implementation scope above. Asked to pause and write `backend-w06-dcr-implementation-handoff-20261211.md`; its preserved report is authoritative for current file-level state.
- `/root/current_scope_audit` (C): only two new DCR native files. Asked to pause and write `backend-w06-dcr-native-handoff-20261211.md`. No native lease at stop.
- `/root/creative_cleanup_audit` (A): independent read-only reviewer; most recent final132e0ad PASS. No actual0049 implementation review yet. Can review source/SQL independently after resume.
- Root: schema/SQL/parity/baseline/CI/docs/integration/merges. Root last native migration-smoke lease has completed and fixture cleanup passed. No active native test process remains at initial handoff collection. Recheck sessions/agents before starting one.

## Environment, native safety and exact commands

Node executable `/opt/homebrew/opt/node@24/bin/node` (24.23). Run direct local binaries; `pnpm exec` in these worktrees can trigger unwanted dependency auto-install/disk consumption. Run apps/web commands from the active worktree, not original checkout. Read repository AGENTS.md, docs/issue-tracking.md, docs/development.md, apps/web/AGENTS.md. For Next changes read installed Next docs first. Relevant skills already used: figure-it-out, project pstack adapter; browser verification requires project verify-slowlane skill and feature map. All newly created branches **MichaelF/**, user override of default codex/. New worktrees under `/Users/mf/.codex/worktrees/<name>/fastlane-proj`, attach to chat. Default new PRs draft; do not merge without independent review/current CI.

Dedicated local PostgreSQL17.12 remains running. Bin `/opt/homebrew/opt/postgresql@17/bin`; data `/Users/mf/.codex/verification/backend-planning-20261211/data17`; host127.0.0.1 port55486; test-only rolebackend_test, local trust; vector0.8.7 andpgcrypto1.3. Not production. Required allocation manifest `/Users/mf/.codex/verification/backend-planning-20261211/allocation17.json` records exact allocated DB OIDs. Never change server configuration/reset a shared stack/reuse historical ledgers without contract.

Current allocations (snapshot; re-attest with manifest and actual server):

```
test_planning_workflow_20261211 16384
test_planning_canonical_20261211 16750
test_planning_model_20261211 17116
test_creative_canonical_20261211 427182
test_creative_final_20261211 620256
test_creative_upgrade_20261211 1027333
test_research_retry_canonical_20261211 2042214
test_research_retry_model_20261211 2042580
test_research_erasure_canonical_20261211 2637808
test_research_erasure_model_20261211 2638174
test_w04_routing_canonical_20261211 4284868
test_w04_routing_model_20261211 4284869
```

No fresh36 canonical/model databases have been allocated. Use preserved w04 allocation/history/cleanup scripts as reviewed patterns, adapting old worktree paths and NEW database identities; do not run unchanged. Inspect actual `src/lib/db/schema-parity.postgres.integration.test.ts`, schema-parity-history-audit/reconstruction/probe and generation-guard; do not invent a nonexistent schema-parity-native-cli.ts.

**Verified migration-smoke command** (cwd active apps/web; only one case selected):

```sh
env -i HOME=/Users/mf PATH=/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/bin:/bin TMPDIR=/tmp \
 NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST=/Users/mf/.codex/verification/backend-planning-20261211/allocation17.json \
 PILOT_RESEARCH_NATIVE_REQUIRED=true \
 PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55486/test_creative_final_20261211 \
 /opt/homebrew/opt/node@24/bin/node node_modules/vitest/vitest.mjs run \
 src/modules/intelligence/infrastructure/pilot-research-protocol.postgres.integration.test.ts \
 -t 'installs 36 migrations' --maxWorkers=1 --no-file-parallelism
```

For DCR native workflow use C's exact documented environment and suite, not the above Research env by assumption. Its fixture inherits actual generated-output native allocation requirements; inspect it first. Serialize native files/agents: prior parallel suites hit PostgreSQL53200 shared-memory limits. A lease means one owner running native tests against this dedicated server, not a DB lock implementation. Always attest server/db/OID/extensions and cleanup zero owned namespaces/clients.

Typecheck procedure: direct Node local Next binary `node_modules/next/dist/bin/next typegen`, then `node_modules/typescript/bin/tsc --noEmit`; supply required harmless local build environment per existing scripts/earlier logs. Production build requires existing creative-decoder build script plus Next; do not claim `next typegen` is production build. Scope Biome to actual changed files. No live provider configuration is needed for portable/build proofs.

Disk snapshot23:4xSydney: only~1.6Gi available on APFS; avoid heavy build/dependency copying concurrently with native suites. Previous cleanup removed ONLY completed owned caches: W06/retention .next except generated types; archived history34/35 scratch after every archived path/byte matched; completed pagination root+four workspace node_modules. Its checkout therefore cannot run tests without restoring dependencies. Historical archive files remain committed, receipt `owned-scratch-cleanup-20261211.json` preserved. Never delete PostgreSQL data, migration history, evidence, user media or arbitrary other worktrees. APFS free space fluctuates; df before broad runs.

No scheduled automation/cron was created for this work. No external messages, live deployment or provider activation occurred. The local test server should not be restarted casually.

## Ordered continuation and gates

1. Read this file and both B/C handoff reports; inspect git status/log and actual main/PR132. Preserve checkpoint edits. Resume agents with same non-overlapping ownership.
2. Finish132: all current-head required workflows/jobs success, independent e0ad report still matches, current head/base/main and unresolved threads rechecked. Mark ready and squash expected-head only. Record actual merge SHA and evidence, fetch actualmain, update backlog. If CI fails reproduce/fix owning cause, new exact review and CI. Do not poll a stale SHA and merge a changed one.
3. DCR source/SQL review: ask A to inspect actual0049/model/producer/consumer guards. Resolve substantive findings; verify no unreviewed adapter seam or audit/retention bypass. Current migration installation alone is insufficient.
4. Finish portable fixture repair and real route types; classify every failed test. Preserve original failed logs. Finish B source, minimal needed tests and exact hashes. Do not weaken real-model persistence merely to fit old minimal test schemas.
5. Root fresh36 canonical/model/history rehearsal, baseline record and guarded no-op generation using existing established contracts. Preserve all old SQL/snapshots/journal entries. Change only new0049/snapshot if review requires; rerun installation after changes. Allocate fresh DBs and record exact OIDs, never overwrite existing admitted history.
6. Freeze source and hand sole native lease to C. Run actual DCR workflow and negative matrix: tenant/authorization, immutable birth+audit rollback, selected annotation vs original financial proof, same bytes/no generation charge, fresh review/new post charge, failure/retry/idempotency/config loss/membership removal/archive/delete, no hidden byte hold, SQL pairs/mutations, actual effect-reader DCR binding, legacy YouTube/IG/TikTok and cancellation reconciliation.
7. Fix reproduced defects with owner and independent reviewer, rerun appropriate changed tests plus affected regression set. Full types/build/scoped lint. Record skipped cases/mocks/provider limits honestly. Add DCR suites to actual CI only after working locally; ensure both native jobs remain correctly scoped.
8. Integrate actualmain: DCR beganeb82 whose entiretree==main92; no retention132 source yet. Do not blanket use ours; prove equivalence for ancestry-only decisions and merge independent retention/backlog/CI changes carefully. Final exact head review and fresh CI required.
9. Open draft coherent DCR PR with exact acceptance/evidence/limits, resolve findings/failures, merge only verified current head. Reassess all nine workflows and finite backlog, continue highest-priority unfinished existing requirement. Do not declare wholeD7/W06 or backend complete from this YouTube-only slice.
10. If an actual external dependency prevents remaining dependent work, finish every independent requirement first, then identify exact blocker and smallest external action. No hypothetical missing-credential blocker or invented scope.

## Trap catalog / decisions that must not regress

- Migration36 smoke PASS is one selected case; nine not selected. Never report ten pass or behavior verified.
- Design approval is not source review; source review is not CI; local controlled transports are not live provider proof.
- Immutable DCR cannot replace original generation quote/financial provenance. Selected caption and original quoted annotation are different facts.
- Current membership gates creation/replay reads; terminal original financial reconciliation must not require a still-current author or active media hold.
- No hidden indefinite byte hold from a mere DCR row. Actual retention guards control holds; release must remain possible.
- Legacy null optional fields must not silently enter canonical digests or break IG/TikTok; explicit serializer tests matter.
- SQL CHECK accepts NULL/UNKNOWN; pair constraints must explicitly require both nonnull.
- appendAudit returns void; actual birth uses appendAuditReturningId and same AppTx. Do not fabricate genuine originals in tests.
- The current35 baseline is intentionally stale relative to WIP36; do not generate additional migrations without native baseline reconciliation.
- Current main has moved beyond inherited backlog prose. Prefer actual GitHub/source and latest reconciled metadata; historical pins are historical.
- Broad failed runs remain evidence even after same-source pass; don't erase disk-full or false-positive assertion history.
- A field name containing “evidence” is not private-content leakage when all values are verified numbers/booleans.
- Only exact ordinary receipt allowlist is safe. Prefix/state-based blanket cleanup risks original financial proof.
- Missing active erasure keys must keep due evidence pending while allowing independent/original reconciliation; don't swallow arbitrary DB/audit failures.
- Do not reuse0038–43, auto-install dependencies, run concurrent native suites, delete evidence to reclaim disk, or touch original user's four deletions.
- User approved implementation/verified merges, not arbitrary deployment/provider activation/external messages/recurring work.

## File/artifact index and glossary

Key production/test anchors at handoff tree: Creative schema1235 (DCR),1293(retention pair); new Creative application file4(protocol)/6(input); new repository47(load)/57(project)/92(create); new handlers24(POST)/42(GET); new native test146(first actual publication),341(audit/replay),402(strict input),620(SQL binding cases).0049 functions and line ranges documented above. Re-resolve symbols after edits.

`docs/plans/mvp-backend-handoff-assets-20261211/sha256.json` inventories rescued temporary artifacts, including original design/source/review reports, relevant failure logs, SQL invariant draft, migration-smoke log, allocation manifest snapshot and historical continuation text. These are evidence of their dated source pins, not replacement production inputs. The actual migration file is authoritative over its earlier SQL draft. PR132 full native/portable logs live in its committed evidence package; checkout that branch/main after merge when absent from DCR's older ancestor. Runtime allocation manifest remains external and may advance.

Glossary: DCR=Distribution Content Revision, immutable caption/provenance over existing bytes. AppTx=actual application transaction/authorization boundary. Pilot=existing retained free-pilot quota/admission/financial-original protocols, not commercial payments. Native=real dedicated PostgreSQL17 fixture with canonical migrations. Portable=PGlite/unit/component tests with explicit controlled boundaries. W01–W09=finite backlog workflow units, not completion claims. A/B/C=independent reviewer/implementation/native-test owners above. Lease=exclusive coordination of native tests on owned local server. “Original”=persisted admission/quote/audit/financial evidence, not a test-invented positive row. Accepted=all original retained criterion clauses implemented and verified, not merely some tests green.

No open product-scope question requires user clarification at handoff. Implementation details need source/native review, not renewed permission for already-authorized work.

## Final agent stop reports

Both implementation and native agents stopped with no active processes. B's report explicitly identifies partial propagation, possible policy import cycle, retention replay checks and missing legacy fixture columns; read it before restarting native tests. C's six authored cases are all unrun. The native suite/helper SHA256 values are3a5ca755fb767044b6dbbd2ca6a5830b0fbfa63bf2f2d6cfd67beff98b5110fc and7fc26e10a8b3bb713d7dee306f9099d294455fe6b02a70e05d41ca8da1f18409. Their reports' references to untracked files and HEADeb82 describe their pre-checkpoint snapshot; root subsequently commits those exact WIP files for handoff. Reports are preserved unmodified.

The exact native DCR test invocation uses `CREATIVE_DELETION_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55486/test_creative_final_20261211`, `CREATIVE_DELETION_NATIVE_REQUIRED=true`, and the existing allocation manifest, then direct Node/Vitest on `src/modules/publishing/infrastructure/generated-content-revision.postgres.integration.test.ts --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept` from active apps/web. Perform fresh native preflight and source-stability checks first.

## Latest PR132 CI update during handoff

A second live GitHub query during handoff returned all three current-e0ad workflow results completed SUCCESS: CI48782754256, image48782754284, native48782754368. This supersedes the12:41 running-CI snapshot above. PR132 has not been merged during the handoff. The successor should inspect both native jobs and recheck actual head/main/threads, then perform the already-authorized verified merge if unchanged.

## Handoff audit

A fresh GPT-6.1 Sol medium reviewer, given only this document and its cited files, confirmed a successor can start within five minutes, spot-checked five source anchors/command paths and validated preserved asset hashes. Its one minor test-count wording correction and navigation suggestion were applied. Report: [independent handoff review](mvp-backend-handoff-assets-20261211/backend-handoff-fresh-review-20261211.md). This audits handoff usability and accuracy, not unfinished DCR production correctness.
