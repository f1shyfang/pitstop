# Final independent Brand backend review

**CURRENT GATE: PASS** — all six material findings are resolved. The controlling approval, exact source hashes and retained integration limits are in [Final independent backend gate — 2026-10-25 UTC](#final-independent-backend-gate--2026-10-25-utc) below. Earlier findings, gates and test results are preserved as historical evidence for their stated snapshots.

Reviewer: `/root/final_backend_review`, fresh independent task dispatched as `gpt-6.1-sol`, reasoning `medium`, 2026-10-24 UTC. This records dispatch provenance, not an independently measured runtime attestation. Repository HEAD `2c2942778dc8677e46ba41c8462d51193f33e45d`; review applies to the working-tree SHA-256 manifest below. No implementation code or Identity reference files were edited. This report is the sole repository write.

**Historical initial-snapshot gate: CHANGES REQUIRED.** At that initial snapshot, four material Brand findings remained open. Full-domain completion is also blocked by the separately identified Identity runtime defect, real Creative integration and native verification evidence. No P0 or tenant-escape finding was identified in this snapshot.

## Findings

| ID | Priority | Location | Finding, impact and required correction |
|---|---|---|---|
| BR-FINAL-1 | P1 | `apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.ts:89–92` | Every new media mutation interpolates a JavaScript `Date` directly in raw `sql` receipt cleanup. This bypasses the timestamp column encoder. The actual postgres.js transport rejects the bind with `ERR_INVALID_ARG_TYPE` before the command callback, so attach, classify, detach, order and audio mutation cannot commit. The new Drizzle-backed media tests reproduced this in all four cases. Use a typed timestamp predicate such as `lt(column, cutoff)` or an explicitly serialized timestamp parameter; rerun the real Drizzle tests. This is a production adapter defect, not a PGlite SQL limitation. |
| BR-FINAL-2 | P2 | `apps/web/src/modules/brand/infrastructure/refresh-jobs.ts:142–175,192–201` | An expired second attempt never reaches a terminal state. Claiming increments attempt count to 2, but both candidate discovery and claim require count <2. If the worker crashes after that claim, completion is fenced after lease expiry and all later invocations skip the row forever. The same permanent running state occurs when completion loses authorization on attempt two and membership is later restored. Add an authorized, workspace-locked reconciliation path that marks exhausted expired leases failed with a revision increment and cleared claim, without permitting stale completion. Test first-attempt reclaim, second-attempt expiry, and late completion fencing. |
| BR-FINAL-3 | P2 | `apps/web/src/modules/brand/infrastructure/refresh-jobs.ts:102–121`; `apps/web/src/app/api/brand/[workspaceId]/refresh/[jobId]/route.ts:65–77` | Refresh dismissal does not support expired-key reuse. `findReceipt` ignores a receipt older than 24 hours without removing it; unlike the main/media/enqueue mutation paths, `storeReceipt` then inserts the still-unique key without cleanup. Reuse an expired key from an earlier unrelated command to dismiss a current job: the unique constraint fails and the entire dismissal rolls back. Apply the shared expiration/serialization semantics before storing the receipt. Add a TTL regression through the dismissal route, including same-key conflicting payload behavior. |
| BR-FINAL-4 | P2 | `apps/web/src/app/api/brand/[workspaceId]/pronunciation/route.ts:32–38` | Pronunciation confirmation selects the receipt operation from current audio state before replay lookup. Confirm text-only with key K, attach audio using another key, then retry the original identical POST with K: it enters `pronunciation.confirm.audio`, finds K's `pronunciation.confirm` receipt and returns a conflict. Audio confirmation followed by detach has the inverse failure. A committed request must replay by stable request identity before state-dependent branching/readiness checks, without mutating the newer pronunciation. Unify confirmation command identity or check its original receipt before branching; test both transitions. |

BR-FINAL-2 through BR-FINAL-4 are source/constraint traces; no newly written regression test is claimed for them. They are independent of missing provider credentials. BR-FINAL-4 becomes reachable with the real Creative adapter; the current disabled adapter is not a reason to retain incorrect replay semantics.

## Reviewed contracts and assessment

Read program/domain brief, scratch `shared-contracts.md`, approved Brand PRD/specification/plan and their independent reviews, authorization addendum, initial core/extractor/media reviews, dispositions and integration blockers. Inspected Brand domain/application/infrastructure/presentation, all workspace Brand API routes, legacy unscoped closure and internal runner route, plus actual pinned Identity actor/workspace/job/error/DB entry points needed to assess the bridge. Client/UI changes and Creative byte lifecycle are excluded.

The lazy production composition is concrete: it uses shared `requireActor`, `withWorkspaceMutation`, `identityRoute`, `guardMutation`, `getDb`, a Drizzle repository, persisted refresh jobs, hardened extractor and real shared-capability runner. It does not depend on an uninstalled internal composition. The explicit install/reset functions are test overrides. The shared workspace lock precedes Brand aggregate, receipt and job work; reads also take this lock and pass the same AppTx through child/context queries. Standalone repository reads use repeatable read. The reviewed request paths therefore avoid the previously reported torn aggregate problem. Shared Identity currently exposes owner/member roles; no separate read-only role exists to test or invent.

Workspace predicates and composite parent/product FKs are present. Aggregate row locks plus revision checks enforce active-product/rule caps and stale-write rejection. Rule IDs remain stable. Archived rows persist while active aggregates stay bounded. Main/media/enqueue receipt paths remove expired matching rows and prune stale receipts; refresh dismissal is the remaining exception above. Product plus selected photos share the authorized transaction, so a failed readiness/association command rolls back product creation and its receipt. Photo replay exits before association effects. Context correctly selects products versus service text, excludes expired promotion, and derives effective audio confirmation from current usable references. Actual Identity has no workspace timezone field, so production explicitly falls back to UTC; the runtime currently passes literal UTC as if supplied workspace context, leaving `timezoneSource` labelled `workspace` in context. This is a minor metadata mismatch to correct when touching timezone integration, not a new material gate.

Media code retains dedicated audio/mirror transactions, revisioned receipts preceding readiness, authoritative asset versions, classification prohibition for pronunciation source/destination, exact attach cardinality, target collection quota and collision-free ordinal rewrites. Previously reviewed BR-MEDIA-1 through BR-MEDIA-4 remain resolved at this snapshot; BR-FINAL-1 prevents database execution. The production composition deliberately has no Creative ready-association adapter, so media/audio remain unavailable. The same-AppTx ready/revocation lock, measured MIME/size/duration, quota, real upload and private-preview contract must be verified against actual Creative exports before enablement; fake ports do not establish that integration.

Safe extraction pins validated public addresses, checks each redirect and downgrade, bounds DNS/request/total networking and bytes, rejects compressed responses, and extracts only bounded title/description suggestions with source metadata. Previous parser/address fixes remain present. Claim and completion separately reauthorize the initiator under workspace lock; fetch occurs outside transactions; completion uses token and unexpired lease fencing. Apply uses persisted suggestions, original website/base aggregate revision, a matching job revision and terminal transition in the same transaction. No new concrete extractor bypass was found. Lease exhaustion recovery remains BR-FINAL-2.

## Verification executed

Command from repository root:

```text
node /workspace/scratch/5f6d83cf0414/run-brand-pglite.mjs pnpm --filter @repo/web exec vitest run src/modules/brand/ --no-file-parallelism
```

Result: **43 passed, 4 failed; 7 files passed, 1 failed; exit 1.** The newly added `drizzle-brand-media-repository.test.ts` failed four tests at BR-FINAL-1's timestamp bind before their intended assertions. Existing seven files passed, including application, repository, safe extractor, refresh runner, client mutation helper and production bridge integration coverage. The client test ran because the command selected the module root, but this report does not approve client code. Test source hashes are included below. The new media test was added by its assigned worker during the review; production backend source remained frozen.

This is an embedded PostgreSQL engine through the postgres.js wire adapter, not native multi-connection concurrency evidence. No native PostgreSQL setup, production connection, live provider call, migration application, deployment or paid effect was performed. Reported prior root native evidence remains secondhand and is not promoted into this review's executed results. Native coordinator verification remains required after fixes.

## Separate integration/completion gates

- Pinned Identity reference `e835c14e1433015b1683f87c53844107c62e0c2b` still declares `capabilityTag` without a runtime initializer. Configured successful bearer/CLI capability creation references the erased binding and fails. This is upstream-owned, already recorded in `integration-blockers.md`, and must be fixed/tested by Identity before configured Brand dispatch can pass. Missing credentials do not explain or waive it.
- Real Creative readiness/revocation/private-preview and upload/audio integration remains absent from production composition. B4 audio and B7–B10 media completion cannot be claimed. Coordinator has assigned final demo/audio policy and is arranging actual exports; that future agreement is not evidence in this snapshot.
- Coordinator has scheduled canonical migration placement at `apps/web/drizzle/0003_brand.sql` and removal of the private duplicate after this frozen review. The manifest records the presently reviewed private SQL; this report does not approve the future move or claim it has happened. Shared journal integration and native migration tests remain coordinator work.
- UI acceptance evidence and downstream snapshot DTO agreement are outside this backend review. Passing corrected backend tests alone will not establish B1–B10 completion.

## Exact reviewed source manifest

SHA-256, relative to repository root. Changes after these hashes require the appropriate recheck.

```text
725913978facef4bdc268d09bd7f8dc73cbe0cc59af896b08fb779d4aaab2dd1  apps/web/src/app/api/brand/[workspaceId]/context/route.ts
639e533868b21b3811de5331c5136093db3419335ca9e4ef8b1c0abb64b68dba  apps/web/src/app/api/brand/[workspaceId]/media/[linkId]/route.ts
34e3958b5c4ca7aa61aa1feb67b529f897d79519321b5f00c124fcb9d29e348c  apps/web/src/app/api/brand/[workspaceId]/media/order/route.ts
2092b25963f387fc1f17823574387c89ea89e00cfa8901778160bb5d7fec4c97  apps/web/src/app/api/brand/[workspaceId]/media/route.ts
10f052bdd487a53423f7799d11b70b9080f985ccb48c0bd20df9a599f1e302c7  apps/web/src/app/api/brand/[workspaceId]/products/[productId]/route.ts
06d6a67aa258d3f35be1c09e60b110d8dabf2e89de2776723090103780fd5b87  apps/web/src/app/api/brand/[workspaceId]/products/route.ts
13f5d95f4efa253218b6e31dead58288717f711bd1bb7dd9beb8f654bf86b4de  apps/web/src/app/api/brand/[workspaceId]/profile/route.ts
9ba6fd4e84bfef9d771c9b3ae149ad2e1bb85dfa5da046ab2065e208e5b0b52b  apps/web/src/app/api/brand/[workspaceId]/promotion/route.ts
4bf185021730460553d7a8e9757bec360b2c4439f54ae15c61ea97d06417088a  apps/web/src/app/api/brand/[workspaceId]/pronunciation/route.ts
7dd5e937fb046b5de445cdcfde4a4ae84e0ae01aa90ecf3de4c89d82b7ed677e  apps/web/src/app/api/brand/[workspaceId]/refresh/[jobId]/route.ts
6a34f2c4f5214ec6f24b99d3b8f90b6816e2ffb46432078b2aee547a4f959d98  apps/web/src/app/api/brand/[workspaceId]/refresh/route.ts
ee343b41addf853a6b794c6e2b9085366fdadffe533b4bc424998d985a5656f1  apps/web/src/app/api/brand/[workspaceId]/rules/[ruleId]/route.ts
85257c14265a33bb81a021ce90dd5de77e79a874cf68a6c1cd7abbc09c9bdbd0  apps/web/src/app/api/brand/[workspaceId]/rules/route.ts
a5b23afbea1a91b977862e84d654695f42a5b2952bad3b6db7d2d7a9e78d9684  apps/web/src/app/api/brand/pronunciation/route.ts
bd85b9a895839af8e932bd6ad476c14da2f4089ef13ff148539518b545b01611  apps/web/src/app/api/internal/brand/refresh-jobs/route.ts
f610607d85d5a288907e1a4fcb2d728f1f7276bcb6651e41f549d3ac7893b88c  apps/web/src/modules/brand/application/brand-media-service.test.ts
5d2a0835f9203277284bfd559b7e94b87a9fdce4305afc651829c00aacd01a2c  apps/web/src/modules/brand/application/brand-media-service.ts
39f1c43a17f493119ab814aa64e9926cea471aef3274be15571efe23b3c73b14  apps/web/src/modules/brand/application/brand-repository.ts
8483f97f013067d89b0579e233d9a5e1ce152a74fd1f505c1bcf11e1416237eb  apps/web/src/modules/brand/application/brand-service.test.ts
e29b2f5a8cdc7f96f1304baa7c3a3e6f53762ba1c1c198c1cc3208a64974801f  apps/web/src/modules/brand/application/brand-service.ts
8bb0df322b84f0c56d6a8e6ec6c100f0c32bf5b3e2d716638be4ac2dbecac798  apps/web/src/modules/brand/domain/errors.ts
2573d076e0889e4616681c646a07ab31971101bdf5a67259047ae59aa4964673  apps/web/src/modules/brand/domain/media.ts
3c5a45dd1814b3a856aa91983f498e761a907679531b7eaacd1e65c70c07c890  apps/web/src/modules/brand/domain/model.ts
0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea  apps/web/src/modules/brand/infrastructure/0003_brand.sql
204cebcf3414d501e6edfdaa49694f6814469ceddbd5d54ea7f15106c8a4d184  apps/web/src/modules/brand/infrastructure/brand-refresh-runner.test.ts
991cb8a62599907a782347fa49b42d10f4766bfa5b9fdd316646cb0219f11018  apps/web/src/modules/brand/infrastructure/brand-refresh-runner.ts
158076be4c4baaa3c63387c814e1d776e57a4d51ddd3701be33bea40cd8774ec  apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.test.ts
956ba5489bab2324417c16ab63fa801c6d20c3a314d0a1421647a4d3b320dcd5  apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.ts
0813966fe9d8f7fd4389f347e35831690d4c7334540982310f2f28ff747d3cef  apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.test.ts
c83ab716d3811867cbc8aa98f572bafb577ae4b88cc2736d823782b632443ad3  apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.ts
37e31a9487d58e6d9df6ca61b0b85448e75f0e2ad13fbdef226f25f7881a8b95  apps/web/src/modules/brand/infrastructure/media-schema.ts
7d2d2a04785b2f2a478adb265e3e591cd12466ad7c16df96c7e1acacd81627a4  apps/web/src/modules/brand/infrastructure/refresh-jobs.ts
557948fc431328634c83630a44f7c326e9f3c37a440ad8aa15b0413169d89233  apps/web/src/modules/brand/infrastructure/safe-website-extractor.test.ts
1dfd1910a26f4080579c8239531bcd3bcb82ae7263ba50be2c3722b04c9a5b46  apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts
4a6fbc4f0bd40143e82f1b2a0dd8bd459790bd047044e8676d48e6c49e04ce0a  apps/web/src/modules/brand/infrastructure/schema.ts
8c0b73f0c339388704a385948b4ecd7cff935bd2d18d057b685f3c213ea8cd91  apps/web/src/modules/brand/presentation/brand-route.integration.test.ts
2bb36aaede19d5c31972e2a8645d749889213afdde772fc138e838fe93314ee2  apps/web/src/modules/brand/presentation/http.ts
a63b40fad699e2287ae31bc3766a794292515f101050764015dd8671b2ff507a  apps/web/src/modules/brand/presentation/runtime.ts
```

## Independent fix and audit recheck — 2026-10-25 UTC

Same independent reviewer `/root/final_backend_review`, retained dispatch `gpt-6.1-sol` medium. This is an intermediate recheck, not the final gate: the assigned media worker is still changing only media repository/service read bounds. No implementation code was edited by this reviewer. Historical findings and failed results above remain intact as historical evidence.

| Finding | Recheck disposition | Evidence |
|---|---|---|
| BR-FINAL-1 | Source correction present; final media execution recheck pending | Receipt cleanup uses typed `lt(timestampColumn, Date)` instead of raw Date interpolation. The coordinator/worker reported 54 passing tests; that is separate from this reviewer's focused execution below. |
| BR-FINAL-2 | Resolved in reviewed core snapshot | Candidate discovery includes expired exhausted attempts. Under the authorized runner transaction, claim atomically marks an expired count-two job failed, increments job revision, clears claim/lease and returns an expired result. Subsequent completion cannot match. Real repository test reclaims attempt one, terminalizes attempt two and rejects both stale completions. The runner performs this inside current service/initiator authorization and writes its system audit in that AppTx. |
| BR-FINAL-3 | Resolved in reviewed core snapshot | Refresh receipt lookup/store acquire the same advisory key lock, delete expired scoped receipts with typed cutoff predicates, and retain mismatch conflict behavior. Route integration reuses a 25-hour unrelated receipt key to dismiss, rejects mismatched reuse and replays without another audit. |
| BR-FINAL-4 | Resolved in reviewed core snapshot | Confirmation checks its workspace/actor/key receipt before reading current audio state. It validates the stored text/audio confirmation operation and request revision hash, then exits replayed without readiness or mutation. Integration covers text receipt after audio appears and audio receipt after audio disappears. The inverse case seeds a durable audio receipt; it is not evidence of a live Creative confirmation. |

New audit integration was inspected against actual Identity `2fe6c95ffe351c1887596164065e8cf0a925d120` reference semantics. Fourteen static Brand actions have empty metadata, so freeform knowledge, website, audio details and credentials do not enter audit events. Registration is once per actual shared registration function identity using a WeakSet, allowing a fresh shared registry to register after reload. Every supported user mutation is mapped centrally and fails before a write if no action is mapped. Audit append follows the command inside the same authorized AppTx; replay responses consistently carry `replayed:true`, including refresh apply/dismiss, and skip append. Audit failure rolls back business state and command receipt. The bound integration test injects a rejecting database constraint to demonstrate that rollback. Runner claim, exhausted-lease terminalization and successful fenced completion/failure append system events only for an actual state change inside their authorized AppTx. No new material audit defect was found.

Identity's current reference initializes the private capability symbol and validates purpose/marker. The historical e835 erased-symbol blocker is resolved at source level. Configured internal-route coverage now uses actual Identity capability validation, rejecting bad bearer/scope and accepting the configured bearer through a persisted job claim/failure. This does not approve Identity's whole implementation or replace native integration. Default Brand CRUD remains bound to real Identity and Drizzle without test installation. Refresh enqueue is unavailable when capability configuration is absent; corrected context exposes media availability/cursor and an explicit UTC fallback source.

All three Brand database test files now read `apps/web/drizzle/0003_brand.sql`; the former private SQL authority is removed. The canonical file is in the manifest below. The extractor additionally denies Azure WireServer `168.63.129.16`, including its IPv4-mapped IPv6 representation, with regression coverage.

Executed independently: focused serial embedded PostgreSQL run selecting presentation tests, repository, runner and safe extractor: **25/25 tests, 5 files passed, exit 0**. Command: `node /workspace/scratch/5f6d83cf0414/run-brand-pglite.mjs pnpm --filter @repo/web exec vitest run src/modules/brand/presentation src/modules/brand/infrastructure/drizzle-brand-repository.test.ts src/modules/brand/infrastructure/brand-refresh-runner.test.ts src/modules/brand/infrastructure/safe-website-extractor.test.ts --no-file-parallelism`. Independently executed `pnpm --filter @repo/web exec tsc --noEmit --pretty false`: **exit 0**. Full media/core suite and final gate await the stable media handoff. Embedded/native/provider evidence limitations remain unchanged.

Core/audit recheck SHA-256 manifest (Identity files are reference-only and excluded from Brand ownership/commit):

```text
0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea  apps/web/drizzle/0003_brand.sql
2367a0b488a81c5aff1cd9889170ff6151b3ade9da63cb0c732aa6146eb2931f  apps/web/src/modules/brand/presentation/audit.ts
9f69ddf382eb1ac7d64cb21ec51ab3fc25b97543f5a281e608e27358f08e7973  apps/web/src/modules/brand/presentation/audit.test.ts
1e990075613d8c1ed410fb30d036661fd532672b5c8e57588364d9217babe570  apps/web/src/modules/brand/presentation/http.ts
f5407228e62c9ba15432e8afc44013ce5177a1f6ca12c4dd2765071dcb0d23ca  apps/web/src/modules/brand/presentation/runtime.ts
9aa3e6b506c405cd862694ecf3d8bf13c6d3cf9b3a2c2c30dd7fdec0a2d23ed5  apps/web/src/modules/brand/presentation/brand-route.integration.test.ts
60f49959132b42e530dff2d2b38a91e0d577e7b28a39c868ed81bea796bfbe54  apps/web/src/modules/brand/infrastructure/refresh-jobs.ts
03e294b214ad5a3ab1277bf6ec3c91a2e677d5fd3450ae8725b4ba66f76f622e  apps/web/src/modules/brand/infrastructure/brand-refresh-runner.ts
6734a4706c706f7fc5a346f2c4b9c1c3ffa2854fd21e991e8a487ca6d48549ef  apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.ts
e47bc117c75d4605eed58d4881532c29752b11fc8d5c866ed2f7d1d1636c117a  apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.test.ts
446767acaf75fddb233e400e66957fd65a9cfb6f3297504c69b65e735ea9b6a8  apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts
502b9571db95bb76de52c77d34e30be19520b477a418342ba4632571e4aea5db  apps/web/src/modules/brand/infrastructure/safe-website-extractor.test.ts
594faf31c607e87a906fcdd6e44c8580cfe7a28e1ec1807a8bc7830b590a59ac  apps/web/src/app/api/brand/[workspaceId]/pronunciation/route.ts
a2e69cf97e939cad41dbfc63a79820cef6560a8c05ea6dbcc22dbe2787c8ca8e  apps/web/src/app/api/brand/[workspaceId]/refresh/[jobId]/route.ts
cacf1ee554c78749be33e52c035ec3e44a580029838602a052af9f964e7a02cf  apps/web/src/app/api/internal/brand/refresh-jobs/route.ts
d7d78edc5b9cdbbc18a579ed849dfd02fa929d34692e1acf1c684090e527b6f0  apps/web/src/lib/jobs/service.ts
57adb8478f6f1388b7997f89d96d6865c1a5663282309f9197fa44bc5c0971ce  apps/web/src/lib/audit.ts
```

## Final freeze recheck — additional filter finding

At the coordinator's final freeze against Identity reference `c5ebf852a48513bf55a01fa99ac0bacd9d36b148`, independently reran the full serial PGlite command: **55/55 tests, 9 files passed, exit 0**; full `tsc --noEmit --pretty false`: **exit 0**. BR-FINAL-1 is now resolved by typed timestamp binding and passing real Drizzle media mutations. Reviewed bounded SQL keyset pages, active-product filtering, per-product main candidates, collection-scoped quota/mutation reads, sparse detach, max-plus-one classification and unused temporary ordinal ranges. New database regressions exercise sparse/high ordinals and archived history without unbounded Creative inspection. No additional persistence or ordinal defect remains in this inspected snapshot.

**BR-FINAL-5 — P2, changes required before final approval:** `apps/web/src/app/api/brand/[workspaceId]/media/route.ts` normalizes query `productId=null` to JavaScript null, but `domain/media.ts:mediaListQuerySchema` accepts only a UUID or the literal string `"null"`. `BrandMediaService.list` revalidates the already-normalized object and rejects this valid non-product collection filter. Align the route and service schemas so null is accepted consistently, and add a regression spanning normalized filter input (preferably the route boundary). This matters when a real media adapter is enabled; current missing Creative integration does not waive the API defect. The 55-test pass does not cover this case. Parent was notified before final gate.

Final gate remains held for this narrow correction and recheck; no production/backend edits were made by this reviewer.

## Null filter fix recheck and queue liveness finding

BR-FINAL-5 is resolved: the domain schema now accepts JavaScript null as well as the serialized query string, and a new service regression proves the explicit-null filter returns only unassigned associations. Comparison against the previous frozen backend manifest showed only that schema and its test changed for this correction. Independently reran the full serial embedded PostgreSQL suite: **56/56 tests, 9 files passed, exit 0**, and full TypeScript validation: **exit 0**.

**BR-FINAL-6 — P2, changes required:** refresh candidate discovery sorts oldest eligible status/lease rows and takes exactly `maxJobs`, without checking whether the initiator is still a member. The runner catches failed authorization and deliberately leaves that row queued. With the default `maxJobs=1`, a permanently revoked initiator's oldest job is therefore returned on every scheduler invocation; every later authorized job is starved indefinitely. Ten revoked oldest rows reproduce the same outcome at the maximum batch size. This is cross-workspace queue liveness, not a provider-credential gap. Filter currently unauthorized initiators out of discovery (while retaining fresh under-lock authorization before claim/fetch), or implement a bounded cursor/fairness scan that advances beyond denied work. Add a persisted two-workspace regression where an older revoked job cannot block a later authorized candidate with limit one. Existing tests demonstrate safe rejection but do not test progress past such a row.

Hashes at this additional finding:

```text
2a4cf57e3c40b5ebbcb6720bf18fadea28e580b18c5611c8c4d31b0c896310c2  apps/web/src/modules/brand/domain/media.ts
6ffcd60fbc3094fdc77123f3320db47e8b5e3e6ce35a756ea0b9df5323951faa  apps/web/src/modules/brand/application/brand-media-service.test.ts
60f49959132b42e530dff2d2b38a91e0d577e7b28a39c868ed81bea796bfbe54  apps/web/src/modules/brand/infrastructure/refresh-jobs.ts
0f66f9300de90354b56b53c00374a4c55816c64303736ebcbd8f5feb9b200a4f  apps/web/src/modules/brand/infrastructure/brand-refresh-runner.ts
```

The final gate is still held pending BR-FINAL-6 correction and independent recheck.

## Final independent backend gate — 2026-10-25 UTC

Reviewer `/root/final_backend_review`, retained independent dispatch `gpt-6.1-sol`, reasoning `medium`. **PASS for the reviewed Brand backend code at the exact final hashes below. All six material findings BR-FINAL-1 through BR-FINAL-6 are resolved; no material disposition remains open.** This section supersedes earlier intermediate CHANGES REQUIRED gates for this source snapshot, while preserving their history and executed evidence. It does not declare full-domain/provider/native integration completion.

BR-FINAL-6 recheck: discovery now joins current shared Identity membership by both workspace and persisted initiator before ordering/limit. The runner still authenticates its purpose capability and freshly authorizes each claim/completion under the shared workspace lock. Discovery filtering is not treated as authorization. The persisted regression creates an older job without membership and a later member-authorized job in another workspace, selects with limit one and runs the runner with maxJobs one: only the later job is extracted/completed and the revoked job stays untouched. This removes the permanent revoked-head starvation while retaining authorization fences. The regression uses an injected authorization adapter; separate bound route tests exercise actual Identity capability/membership bindings.

Independent final verification:

- Full serial embedded PostgreSQL command `node /workspace/scratch/5f6d83cf0414/run-brand-pglite.mjs pnpm --filter @repo/web exec vitest run src/modules/brand/ --no-file-parallelism`: **57/57 tests, 9 files passed, exit 0**. Includes five actual Drizzle media tests, the six finding regressions, application/provider-boundary tests, safe transport tests and production binding/audit integration. An immediately preceding attempt exited 137 before assertion results; rerunning alone completed successfully. No cause is asserted for that process termination.
- `pnpm --filter @repo/web exec tsc --noEmit --pretty false`: **exit 0**.
- Verified final manifested backend hashes remained unchanged across the final run. UI files and their ongoing B8 work were excluded from this source approval. No implementation code was edited by the reviewer.

Media recheck additionally confirms page queries apply SQL limits before Creative work, cursors bind workspace/filter/revision, archived product associations stay out of active pages, and main fallback inspects only the relevant bounded product collections. Attach/classify/order use collection-scoped bounded reads and the actual Creative policy port; detach deletes one scoped association without scanning/compacting workspace history or inventing a fallback quota. Sparse detach is supported by max-plus-one append/classification. Reorder/compaction selects unused temporary ordinals rather than assuming a reserved range, and database regressions cover sparse targets and former temporary-range values. No prior pronunciation replay/association, cardinality, version or ordinal finding regressed.

Audit approval applies to the inspected Brand registration and same-AppTx user/system appends. The updated actual Identity reference is `c5ebf852a48513bf55a01fa99ac0bacd9d36b148`; its registration now also tolerates identical repeat definitions and rejects conflicts. Brand's WeakSet remains safe and keeps action registration tied to actual registry identity. Actual service helpers initialize the runtime capability marker and enforce configured bearer syntax, length, purpose and scope; configured bound worker tests pass. This source-level integration no longer has the historical erased-symbol blocker. Identity itself remains upstream-owned and outside the Brand commit.

Retained completion gates: real Creative adapter/upload/probe/private-preview and same-AppTx revocation proof; verified measured audio/demo policy enforcement; actual configured scheduler and live safe extraction evidence; native PostgreSQL multi-connection migration/concurrency verification; downstream consumer snapshot agreement; and independent UI/B1–B10 acceptance evidence. Production composition still truthfully leaves Creative media unavailable. This backend PASS authorizes its reviewed code to proceed through those integration gates, not a claim they have passed.

Canonical migration authority is `apps/web/drizzle/0003_brand.sql`; all three database test files read it. A physically present former private SQL copy was identified by the coordinator as an excluded ghost and is deliberately absent from the final approved manifest. That copy is not a second approved migration authority and must not be committed/applied as one.

### Final approved Brand backend SHA-256 manifest

```text
74592433a0a4ecdd04bc58bc56017abb94acc13c1152a774395d02273c643407  apps/web/src/app/api/brand/[workspaceId]/context/route.ts
def49d3397f95a12921a88394677b951158c9b2583a53c69cc7ba6b10b10288b  apps/web/src/app/api/brand/[workspaceId]/media/[linkId]/route.ts
eae5645f488dd0ae5fd63ffec70b2d5ee9548153ede57ad749acd51c0cad1131  apps/web/src/app/api/brand/[workspaceId]/media/order/route.ts
55b47d4cd04906198f6d3ede4ac9fbdfdcb6cf2e454753d5495c63de5eb2793a  apps/web/src/app/api/brand/[workspaceId]/media/route.ts
4cc6b91ca26e2c2dccaaf6d812afbd8b9a2013869b79590e165a979f56d8f20f  apps/web/src/app/api/brand/[workspaceId]/products/[productId]/route.ts
3cc3424bedefcc209a2e845a55cb936782bde83c9dd8c4b0f2aec3f11f20f553  apps/web/src/app/api/brand/[workspaceId]/products/route.ts
8e9db8514f2a936e92d39a2094051d4c91b90c4a426f742cf0586469847ee660  apps/web/src/app/api/brand/[workspaceId]/profile/route.ts
13598b67b63ab37355aa0fe0e5ac2b288e1b59b540d79e3f6578743a86a2f96e  apps/web/src/app/api/brand/[workspaceId]/promotion/route.ts
594faf31c607e87a906fcdd6e44c8580cfe7a28e1ec1807a8bc7830b590a59ac  apps/web/src/app/api/brand/[workspaceId]/pronunciation/route.ts
a2e69cf97e939cad41dbfc63a79820cef6560a8c05ea6dbcc22dbe2787c8ca8e  apps/web/src/app/api/brand/[workspaceId]/refresh/[jobId]/route.ts
6a84407df3fe3e7a454c7e2d38beaefaa2680754a7deace8745281e94dce1421  apps/web/src/app/api/brand/[workspaceId]/refresh/route.ts
048e2282ee634281938aa6b35af2d3142209b0aa7076103c32a353e71fdab0ab  apps/web/src/app/api/brand/[workspaceId]/rules/[ruleId]/route.ts
65582452df8956b7f473b603debdbdcd5b991110fe1c237636d5ea0e8b32d0d9  apps/web/src/app/api/brand/[workspaceId]/rules/route.ts
4917842e548daf6843cef9e4bdde96d1600e1101b45c786ad23602c8391014df  apps/web/src/app/api/brand/pronunciation/route.ts
cacf1ee554c78749be33e52c035ec3e44a580029838602a052af9f964e7a02cf  apps/web/src/app/api/internal/brand/refresh-jobs/route.ts
6ffcd60fbc3094fdc77123f3320db47e8b5e3e6ce35a756ea0b9df5323951faa  apps/web/src/modules/brand/application/brand-media-service.test.ts
ddc7bde0ad467471de6fe3599dcd6ada1aef6f46131ff8b087f970e4dfb3d7b2  apps/web/src/modules/brand/application/brand-media-service.ts
782629f018ef1d15294a754c665bdc88261467e993e87dac91e66cc700a85863  apps/web/src/modules/brand/application/brand-repository.ts
935a7c9006abb26291f8203354388e5ec0ebdc37ce97ff495aa926159145c779  apps/web/src/modules/brand/application/brand-service.test.ts
0691a97e4a0b9f87e4d5e3aa4d47f0d39dd8dec8807cfc2ce6aa6dba88865bb6  apps/web/src/modules/brand/application/brand-service.ts
ed1c7f95518afe1c33372a7d50864180ebb76fdff8fba83cabbb7ad4c707ac49  apps/web/src/modules/brand/domain/errors.ts
2a4cf57e3c40b5ebbcb6720bf18fadea28e580b18c5611c8c4d31b0c896310c2  apps/web/src/modules/brand/domain/media.ts
5ea37b2393e02d0be09c48b16e171f7f22004d4e31edfcbc2a33c0ee1d135353  apps/web/src/modules/brand/domain/model.ts
73aa53e126626151961f6a09fa3090909d4bee76653bd4ad12d8d7af48560338  apps/web/src/modules/brand/infrastructure/brand-refresh-runner.test.ts
0f66f9300de90354b56b53c00374a4c55816c64303736ebcbd8f5feb9b200a4f  apps/web/src/modules/brand/infrastructure/brand-refresh-runner.ts
c33c0f0abe8ee335db8cc5c7d42de61ebd93c9e7338e40a76e12062536b37d34  apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.test.ts
edad6cc3f6cddd53a56f90a274fe5adef394758c603f56d1708e62290e55af1d  apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.ts
7511442b991848542a452f11b6c666dce6b61b9ed6537921434e02eeca0488ae  apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.test.ts
6734a4706c706f7fc5a346f2c4b9c1c3ffa2854fd21e991e8a487ca6d48549ef  apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.ts
c7395120bbde6de1ce45048280eb5c3090e14dd902cc6c5aeb5e98f8c3948610  apps/web/src/modules/brand/infrastructure/media-schema.ts
b8beed7ec1be549e8da952dbf16adbbc2f193bbfa79f6b3e80707173bfbfc292  apps/web/src/modules/brand/infrastructure/refresh-jobs.ts
502b9571db95bb76de52c77d34e30be19520b477a418342ba4632571e4aea5db  apps/web/src/modules/brand/infrastructure/safe-website-extractor.test.ts
446767acaf75fddb233e400e66957fd65a9cfb6f3297504c69b65e735ea9b6a8  apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts
8a9b3fa6d354215cd1c638227e820df282b38da8fd57c7ce16016635c0931e1c  apps/web/src/modules/brand/infrastructure/schema.ts
9f69ddf382eb1ac7d64cb21ec51ab3fc25b97543f5a281e608e27358f08e7973  apps/web/src/modules/brand/presentation/audit.test.ts
2367a0b488a81c5aff1cd9889170ff6151b3ade9da63cb0c732aa6146eb2931f  apps/web/src/modules/brand/presentation/audit.ts
745b5f87534d98ca2aa6e0894c897490026e1e249349e2e7811fe0702557e079  apps/web/src/modules/brand/presentation/brand-route.integration.test.ts
1e990075613d8c1ed410fb30d036661fd532672b5c8e57588364d9217babe570  apps/web/src/modules/brand/presentation/http.ts
f5407228e62c9ba15432e8afc44013ce5177a1f6ca12c4dd2765071dcb0d23ca  apps/web/src/modules/brand/presentation/runtime.ts
0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea  apps/web/drizzle/0003_brand.sql
```

### Inspected upstream reference SHA-256 (excluded from Brand ownership)

```text
e9e37d7b451594df30df374f89b4052f4c62a94385ab97b99dd3bbb3bf7bf955  apps/web/src/lib/audit.ts
d3f83b0fe563824459ef4d0f03506d3f8036a55218c0718e1d90f53deebc932a  apps/web/src/lib/jobs/service.ts
fb9ef4baa3198be3081f939fbb92bdbc930087e0af866a5ca0b109ec2a52d596  apps/web/src/lib/auth/workspace.ts
252fdf101f9cd582e23ae786bfe96eac6f67d3aa78c6ce5e9c1fc1054316dcdb  apps/web/src/lib/api/validation.ts
```
