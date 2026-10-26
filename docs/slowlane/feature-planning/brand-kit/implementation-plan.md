# Brand Kit implementation plan

Planning-only, authored after spec round3 PASS; amended only after reopened spec round5 PASS. This document describes future implementation; no step is executed by this assignment. All BK1–BK13 remain runtime acceptance obligations. Closed source pins/coverage: coverage.md; frozen PRD/spec review evidence under reviews/. Do not interpret historical GO as new authorization.

## Preconditions and ownership

1. Future implementation owner re-fetches current published main, Brand/Identity/Creative and retained recovery refs, records exact source/test/runtime commits and diffs against this plan's pins. Start a separate `MichaelF/` feature branch from the then-approved integration source, never reuse the existing Brand implementation lane. Any changed contracts require re-review before adoption. Preserve all existing work.
2. Program coordinator admits only independently approved deltas from Identity/Brand/Creative, resolves current route-collision/schema/producer composition gaps (Planning source evidence pin fc38df12f8e94416da28f250dd8c30e0ff82cdc0 is additionally inspected, not wholesale approved) and records combined dependency SHAs. Current `main` alone lacks those APIs. Do not import entire recovery drafts or reconstruct inaccessible code. Read apps/web/AGENTS.md and installed Next.js16 guide before code; preserve PRODUCT visual design and local demo mode, never import its fixtures into tenant records.
3. Assign one writer for each file/region: Brand module and Profile/Rules/Products region → Brand feature owner; Creative module/MediaUpload region and locked-set extension → Creative owner; shared auth/API/client/schema/audit registry → Identity/root integration owner; Planning/Relay and Creative dispatch → respective consumers. Outbound owner receives optional DTO contract only; manual MVP is independent. Parallel read-only reviews allowed; never duplicate active source writers.
4. Root metadata owner allocates a fresh migration after verifying current ledger (0012 Billing/0013 Publishing reserved at evidence pin); keep0000–0011 immutable. Verify isolated PostgreSQL URL/schema and test-only auth/storage before any future run; default Neon production config is prohibited. No production migration, deployment or live generation/outreach/publication/purchase/spend is part of this plan's verification.

## Slice 1 — Durable knowledge history around existing profile editing

User-visible result: existing Profile edits still save/reload, now with honest raw history and conflict behavior. This slice is needed before any new override editor.

Files/interfaces:

- New `modules/brand/application/brand-kit-repository.ts` and infrastructure `brand-kit-schema.ts`, `drizzle-brand-kit-repository.ts`: additive workspace/product kits, product-only asset refs, raw revisions and snapshots; tenant-composite FKs/checks, bounded raw payload and metadata pagination.
- Existing `infrastructure/{drizzle-brand-repository,drizzle-brand-media-repository}.ts`: replace each independent revision increment with one shared knowledge finalizer. Do not wrap an increment with a second increment. Existing receipt locking/replay stays intact.
- New `application/brand-kit-service.ts`: finalizer/bootstrap/history commands on supplied AppTx; stable semantic diff; raw history excludes lifetime archived rows and retains current archive tombstone. One labelled baseline at current revision; older history unavailable. No mutation on GET; first capture/mutation creates revision0 baseline if necessary.
- Existing `presentation/{runtime,http,audit}.ts`, root `lib/audit.ts` registry and `lib/db/schema` exports: bind actual supplied AppTx, safe audit actions, shared error envelope,64KiB parser only for new kit commands. Legacy16KiB commands unchanged.
- New API history files under `app/api/brand/[workspaceId]/kit/revisions/{route.ts,[revision]/route.ts}` and new `client/brand-kit-history.tsx`, thin import from Brand Profile client. List metadata24/max50 and detail raw record, not an unbounded feed. Preserve full timestamp cursor precision.
- Migration allocated filename/journal/snapshot owned by metadata integrator; generated from actual schema, isolated dry-run only after review.

Mandatory mutation inventory to prove finalizer reachability:

| Existing path | Call-site responsibility |
|---|---|
| PATCH profile | BrandService.patchProfile → knowledge repo; all field/mode/website/service mutations. |
| POST rules; DELETE rules/[ruleId] | add/remove normalized rules → knowledge repo; new PUT rules/order will join same boundary. |
| PUT/DELETE promotion | save/clear exact promotion → knowledge repo. |
| PUT pronunciation; POST pronunciation confirm | text path → knowledge repo; audio set/remove/confirm → media service/repo; all use same finalizer. |
| POST products; DELETE products/[productId] | create/archive and atomic photos → knowledge/media paths as actual composition uses; one finalizer per combined command, archive tombstone. |
| POST media; PATCH/DELETE media/[linkId]; PUT media/order | attach/classify/detach/reorder → media repo. |
| POST refresh/[jobId] apply | BrandRefreshJobs persisted suggestion apply → BrandService.applyExtraction and knowledge finalizer; job-only queue/claim/status/dismiss do not increment knowledge. |
| New kit/product update/clear/capture | Knowledge-changing operations use finalizer; preview/history/capture never increment knowledge; capture has separate durable snapshot identity/audit. |

Inspect actual route/service call graph when implementing, including singular `/api/brand/pronunciation`: it is deliberately closed404 for all existing methods and must remain closed, never revived as an unscoped compatibility service. Record exact call-site coverage rather than relying on this table's anticipated names.

Acceptance/tests: BK1/BK12/BK13. New `infrastructure/brand-kit-history.postgres.integration.test.ts` executes actual Drizzle+postgres.js and generated migration: baseline exact existing revision/raw bytes, no invented prehistory/editor, mutation+history+audit rollback, no-op/replay no new revision, one combined media/product revision, chronological/full-precision pagination, archived-state boundedness, foreign composite FKs. Extend actual `brand-route.integration.test.ts` for every listed mutation history effect. Add Profile browser history/reload/Cancel/retained-error draft with two authenticated sessions. Initially no provider work needed. Source review before migration/integration; test counts/source hashes recorded, skips not pass.

Exit: all writers in combined source use finalizer; old processes cannot write tracked profiles. Coordinator chooses controlled all-writer cutover or approved DB enforcement before enabling history. Do not roll old bypassing writers back into service.

## Slice 2 — Workspace look, tone, pronunciation and product identity

User-visible result: optional palette and actual logo, rule ordering, truthful pronunciation clear/reconfirm and editable product details.

Files/interfaces:

- New `domain/brand-kit.ts` strict union/palette/provenance/name-bound fingerprints and raw DTOs. Extend actual `domain/model.ts` pronunciation matcher to reject legacy name-unbound fingerprints effectively, while leaving raw legacy values unchanged. New confirmations use represented name+text+audio version. Existing Brand field guidance remains text.
- Existing `application/{brand-service,brand-media-service}.ts` and repositories: product patch, workspace pronunciation clear and rule order through finalizer; rename invalidation is fingerprint mismatch, not unrelated record rewrite. `DELETE pronunciation` removes text/audio/legacy link atomically; removeAudio retains text. Palette has no media effect. Selected logo delegates to existing workspace media_links sole authority and existing ready association service.
- New `/kit/route.ts` GET/PATCH, extend `/products/[productId]/route.ts` PATCH, `/rules/order/route.ts` PUT and `/pronunciation/route.ts` DELETE. Strict64KiB kit command parser, expectedRevision/key, one group per command. Existing route methods remain compatible.
- Existing `client/{brand-client,brand-workspace}.tsx`, new `client/brand-kit-editor.tsx`: compact palette/selected-logo editor in Profile, reorder rule controls, clear pronunciation and reconfirm notice, product detail editor on Products. Use current workspace API generation fencing/mutation keys; do not close on failure. No new roles or fixture migration.

Acceptance/tests: BK1–BK5/BK7/BK12/BK13. Domain tests validate palette uniqueness/canonical uppercase/clear, preserved Navy guidance, normalized rule limit/order, inclusive promotion dates and UTC fallback, brand/product rename invalidation versus description-only preservation. Route tests reject missing/foreign/archive product, malformed/oversized/unknown body, forged provenance, stale key/payload/revision. Browser keyboard/mobile field editing, clear/cancel, service/product restore and reload. Native barrier races: same-revision two edits, concurrent cap24/ten rules, rename versus pronunciation confirm, exact replay; verify one winner and correct raw history. Exercise existing general media mutation and /kit logo selection/detach to prove one authoritative workspace store.

Exit: no copied workspace logo/general/demo store; legacy media screen changes inheritance immediately. Missing Creative composition shows unavailable and retains draft.

### Refresh reload recovery within slice 2

BK6 needs new implementation, not just reuse of known-ID lookup. Extend existing `app/api/brand/[workspaceId]/refresh/route.ts` with GET discovery; `infrastructure/refresh-jobs.ts` BrandRefreshJobs gains `listRecent(workspaceId,filter,cursor,limit,tx)` and presentation/runtime extraction port exposes it. New allocated migration adds `(workspace_id,created_at DESC,id DESC)` index; no change to canonical0003. Default5/max20, full-precision workspace-bound cursor, newest first, summaries only; suggestions/status via existing GET /refresh/[jobId]. `client/brand-client.tsx` discovers on initial load/reload/workspace change, defaults to newest nondismissed/nonapplied job for saved website, resumes queued/running polling and exposes recent-job selection with stale-base warning. Local new selection wins over delayed discovery; abort and selection/workspace-generation fences prevent late takeover. New jobs from simultaneous sessions sort deterministically by timestamp/UUID; older jobs remain selectable but apply still checks exact base/website/jobRevision. No auto-acceptance.

Extend actual `brand-refresh-runner.test.ts`, `safe-website-extractor.test.ts` and route tests with unavailable adapter/runner, failed/exhausted/fenced job, malicious destinations/redirects/content limits, source/time evidence, selective POST apply, DELETE dismiss, stale website/base rejection and membership removal. New browser recovery scenarios reload during queued/running and after succeeded results, recover actual persisted status/suggestions, switch between concurrent recent jobs, observe stale conflict, and preserve no-result/failed states. Native query tests prove tenant filtering and full timestamp paging. Discovery never launches extraction. BK6 release requires these scenarios, not just an existing GET-by-ID test.

## Slice 3 — Product override editor and deterministic preview

User-visible result: active product row offers Brand kit with inherit/value/clear, reset, origin labels and read-only effective preview.

Files/interfaces:

- `domain/brand-kit.ts` implements exact BK8 allowlist resolver; no implicit mapping from product name/description/price to marketing override. Each list replaces, no append merge; clear suppresses fallback. Workspace name/country/website/mode/service remain nonoverridable.
- `application/brand-kit-service.ts` + repositories persist modes/product-name pronunciation, enforce active tenant product and group bounds via supplied AppTx/finalizer. Product kit asset refs are product-only; existing media-schema constraints/indexes are unchanged.
- Add `products/[productId]/kit/route.ts` GET/PATCH and `kit/preview/route.ts` GET. Raw GET works in both selling modes; only explicit resolved preview/capture returns409 for product in service mode. Foreign/archive404; no fallback to another product. Preview never writes history or snapshots.
- New `client/brand-kit-editor.tsx` from Products row plus workspace wrapper: tabs/groups with current mode/value/origin, reset, selected product context, separate preview error state. Draft can save while service mode selected; preview explains switch requirement without discarding raw editor state. Existing product photo manager remains separate and uses first available ordered image.

Acceptance/tests: BK2–BK8/BK11–BK13. New `domain/brand-kit.test.ts` table-driven every allowlisted group × inherit/value/clear/reset and disallowed keys; workspace edits propagate to inheriting products but not overridden/cleared ones; unrelated save preserves modes. Native `brand-kit-overrides.postgres.integration.test.ts`: cross-tenant parent/ref denial, race with archive/mode switch, history contains saved modes. Browser covers raw editor in service mode, conflict reload/reapply, active product selection, back-navigation/Cancel and late request after workspace switch/signout. Snapshot consumer remains gated until slice5; preview is not saved consumer evidence.

Exit: all nonmedia overrides are usable end-to-end; unavailable media is explicit. Confirm full PRD trace before continuing.

## Slice 4 — Private assets, demo/pronunciation and locked media observations

User-visible result: kit workspace media and product selections can attach real ready assets, classify/detach/order with honest progress/availability. Media paths remain blocked until producer composition and storage acceptance exist.

Creative owner first implements/reviews proposed `withLockedKitReferences(tx,workspaceId,refs,persist)` in `modules/creative/infrastructure/brand-media.ts`, exported through existing Brand adapter. No duplicate readiness engine in Brand. Actual required behavior:<=400 tuples/unique IDs, identical tuple duplicates reject, same asset multiple usage tuples permitted, globally sorted unique UUID row locks acquired in chunks<=50 on one supplied AppTx and retained through callback. Validate every usage/version from locked authoritative rows, return ordered ready/unavailable observations. Optional unavailable omits with warnings; required unavailable aborts. No network under transaction. Current withReadyAssociation remains for <=50 new association commands. New media capture stays gated until this new export is genuinely published, reviewed and bound.

Brand owner extends `infrastructure/creative-ready-association-adapter.ts`, kit service/repository refs and selected-logo delegates, preserving current production factory. Creative owner binds `components/fastlane/brand.tsx` MediaUpload region to existing Brand media CRUD plus new product-selection component contract; preserve Competitors and Profile. `client/creative-media-upload.ts` already forwards begin/upload/finalize and stale-workspace cancellation; extend only if protocol inspection demonstrates need. Selected pending/failed files block combined submit until retry or explicit removal; never treat chosen file as uploaded. Product-name audio uses separate product pronunciation refs; workspace audio remains legacy pronunciation link/profile.

Policy checks use actual producer capability data and authoritative probe rows. Test MP4/MOV demo100MiB30s, audio supported MIME10MiB60s, image/general video family bounds, forged filename/MIME and expected version. Current image-past-ad gate remains disabled unless Creative/root ratifies and independently reviews family-specific policy; video past-ad support remains required. Do not widen generic single-family validator or add fake preview/AI classification.

Acceptance/tests: BK2/BK5/BK8–BK10/BK12. New Creative `brand-kit-locked-set.postgres.integration.test.ts` with independent sessions/barriers proves revocation before/after lock, global ordering across >50 IDs/shared usages, required versus optional unavailable, rollback when later chunk fails and no duplicate callback commit. Extend existing Brand association adapter tests using actual producer factory; native route tests inspect same AppTx and FK limits. Browser journeys with real configured nonproduction private storage/probe/quota test upload→ready→association→reload→preview, failure/retry/explicit removal, reclassification/detach, main fallback and revoked previews. Test bytes/probe directly; seeded ready rows are separate association evidence. No claims of real storage acceptance from mocks.

Exit: exact producer/consumer dependency pins and real storage/probe/quota acceptance recorded; otherwise criteria blocked and UI unavailable. No silent scope expansion into media engine ownership.

## Slice 5 — Immutable consumer captures and accessible histories

User-visible result: Preview remains nonpersistent; capture produces immutable schema2 resolved input and history entry before enabled consumers start work.

Files/interfaces:

- `application/brand-kit-service.ts`, repository and presentation runtime bind server-only BrandKitReader `preview/capture` as specification. Persist one snapshot per durable workspace/actor/requestKey for snapshot lifetime; hash binds schema/product/required refs/expectedRevision. Schema2 unsupported400; required asset conflict/nondisclosing404; unavailable503; optional locked omissions and unconfirmed pronunciation warnings captured.
- New APIs `kit/snapshots/route.ts` GET/POST and `kit/snapshots/[id]/route.ts` GET, plus revision detail/list from slice1. Snapshot capture locks/revalidates membership/profile/media, checks expectedRevision/product mode/archive, persists snapshot/receipt/audit together without knowledge increment. Retry after rollback same key, max3 transport attempts then explicit retry. Preview never gets persisted snapshotId.
- `client/brand-kit-history.tsx` provides separate Raw knowledge and Consumer inputs tabs, metadata pagination/detail; UI labels baseline/prehistory limitations, origins/clears, observation time/UTC fallback, warnings and ephemeral preview availability outside immutable JSON. History no restore. No signed URL stored in raw/snapshot/hash.
- Planning owner edits actual `modules/planning/infrastructure/identity-runtime.ts` inside its existing withWorkspaceMutation before toSqlConnection hides AppTx; new `application/brand-kit-adapter.ts` creates a closure over that actual tx/context. Extend `infrastructure/postgres-repository.ts` PlanningPostgresRepository.appendMessage with strict optional brandKit selector and server-only captureBrandKit callback. Hash original text/intent/selector, do existing claim/replay first, invoke callback once for a new command before thread/business locks and request writes. Exact replay never captures again. Persist snapshot ID/payload/hash in planning_requests.input and preserve it through the later UPDATE. `infrastructure/postgres-relay-store.ts` currently rebuilds chat input from message text/intent: change claim projection to merge persisted snapshot fields, then `application/relay-worker.ts` passes captured input unchanged. `infrastructure/relay-runtime.ts` binds current authority/required-media check before first dispatch, without re-resolving Brand text. Missing/foreign thread or later SQL error rolls back snapshot/message/request/receipt together. No AppTx cast from SQL connection.
- Creative owner edits actual `modules/creative/application/generation-jobs.ts` GenerationAccessPort.resolveAndAuthorize and GenerationRepository.saveQuote/consumeQuoteAndEnqueue; `infrastructure/generation-access.ts` currently rejects brandRef. Add new strict brandKit selector expectedRevision/productId/schemaVersion2/requestKey; do not trust client payload or reinterpret legacy brandRef. Add Creative-owned server-only Brand adapter, injected by `infrastructure/runtime.ts`; `infrastructure/shared-identity.ts` bindTransaction registers genuine AppTx/current context in internal closure/WeakMap before constructing SQL-only CreativeTransaction. `infrastructure/app-creative-sql.ts` registers actual service transaction for current-member dispatch revalidation; fabricated/unbound wrappers reject, never cast or open nested DB. Update `presentation/generation-handlers.ts` POSTQuote to use mutation scope for selected-Brand prepareQuote capture; issueQuote remains outside DB; persistQuote reauthorizes and stores same captured snapshot ID/payload/hash atomically with quote. Snapshot history may remain standalone if external quote issuance fails; no job/effect is claimed. Approval consumeQuoteAndEnqueue copies exact quoted snapshot into job in one transaction; recheck required media and current membership, never silently rebase. `generation-access.ts` revalidateBeforeDispatch uses captured refs/current policy rather than fresh Brand text. New snapshot requires new quote/approval. Consumer changes require source-owner approval and exact admission/worker pin adoption, not wholesale recovery-tree merge.
- Separate LinkedIn Outbound Generator receives client-safe schema2 and optional future adapter design; no mandatory implementation in this item and no outbound manual-MVP Brand call. No MCP/export/send workflow added.
- Identity/root coordinates workspace erasure with Brand and every enabled consumer copy: remove payloads and refs, prevent in-flight results from resurrecting erased content. Release blocked if this erasure contract is not actually implemented/tested. Archive never erases history.

Acceptance/tests: BK4/BK7–BK13. New `brand-kit-snapshot.postgres.integration.test.ts`: capture snapshot then edit workspace/product/promotion/date/asset; stored payload/hash unchanged, new capture differs; same-key retry after lost response returns exact original; key payload mismatch409; baseline FK/rollback; optional ref revoked before capture warns, required fails; no snapshot on producer outage. Test text-only capture with zero resolved refs versus producer unavailable with resolved media (must not silently omit). Barrier races capture versus archive/mode/rename/revoke/member removal; one atomic authorized result, no partial job or duplicate snapshot. New Planning `infrastructure/brand-kit-admission.postgres.integration.test.ts` and Creative `infrastructure/brand-kit-generation-admission.postgres.integration.test.ts` prove adapter receives the identical genuine AppTx (not SQL wrapper), same-workspace context, callback once only after new claim, no callback on lost-response replay, and rollback of snapshot/quote/request/job when later SQL fails. Verify Planning claim projection retains snapshot and Creative prepare/issue/persist/approve preserves exact captured hash despite later Brand edits. Reject forged/unbound wrappers and actor/workspace mismatch. Consumer contract tests use exact DTO/version, snapshot captured before queued job, explicit rebase generates new snapshot, required media unavailable before dispatch fails, delayed completion cannot resurrect erasure. Outbound tests verify manual entry works with Brand disabled/unavailable.

Browser: both history types reload/paging, origin/clear display, immutable past snapshot, missing bytes warning separate from stored payload, signed-out/nonmember/foreign snapshot denial and narrow-screen keyboard paths. No model provider invocation needed for snapshot boundary proof; actual enabled consumer generation acceptance remains separately recorded by consumer owner.

## Slice 6 — Integration, review and release evidence

Root integration owner combines only exact independently reviewed commits, runs appropriate focused checks once per changed risk, then final combined typecheck/lint/test/build and actual UI acceptance on verified isolated setup. Suggested focused commands after source adoption:

- `pnpm --filter @repo/web exec vitest run src/modules/brand --no-file-parallelism` with explicit isolated TEST_DATABASE_URL and native unpooled connection for race cases.
- `pnpm --filter @repo/web exec vitest run src/modules/creative/infrastructure/brand-kit-locked-set.postgres.integration.test.ts --no-file-parallelism` after that new file exists.
- `pnpm --filter @repo/web typecheck`, repo lint/test/build scripts confirmed from then-current package.json. Do not assume today's branch has future test files or that historical test passes cover them.

Native tests use random owned schemas, apply real allocated migration and approved canonical dependencies, clean only owned fixtures. Use actual postgres.js/Drizzle parameter path and independent connections/barriers; PGlite skips are not native passes. Coordinate sequential heavy test scheduling; do not kill other tasks' processes. Browser mocks verify component behavior, real Clerk TEST sessions verify current authenticated journeys; record each separately. No staging credentials/database were verified by this planning task.

Final evidence matrix requires one row per BK criterion/subscenario with source/dependency hashes, exact command, environment type, pass/fail/skip count, review identity and remaining gate. All confirmed findings fixed and independently re-reviewed before adoption. Missing internal composition is unfinished code, while missing live credentials is unverified live evidence; distinguish both. Measure content-free load/save p95 and 100% snapshot adoption for enabled consumer requests with sample size; no inferred production outcome.

Rollout decision for a future authorized task: additive reviewed migration and idempotent baseline backfill; controlled finalizer-enabled writer cutover; enable core/editor; enable media only after producer/storage gates; enable schema2 consumers after contract/erasure gates. Monitor conflicts/errors/latency/omissions and rollback to read-only kit UI on failure. Keep additive tables/history, never destructive down migration or re-enable bypassing writers. No deployment is executed or authorized by this document.

## Cross-document trace and completion rule

| PRD | Ordered slices / release checks |
|---|---|
| BK1 | 1,2: all15 fields/provenance, no fixtures, persistence/Cancel/errors. |
| BK2 | 2–4: structured palette versus legacy guidance, ready selected logo, clear/reset. |
| BK3 | 2,3:10-rule normalized/order limits and product replacement. |
| BK4 | 2,3,5: exact wording/date/fallback expiry and immutable capture. |
| BK5 | 2–5: name-bound confirmations, clear/removeAudio, product distinct name, revoked audio. |
| BK6 | 1,2,6: POST apply finalized, new persisted discovery/reload polling, selective accept/dismiss, unsafe fetch/failure/unavailable/stale/fenced regressions; PDF/broader extraction explicitly separate. |
| BK7 | 2,3,5: product edit/create/archive/cap24/mode/service, photos, service-mode explicit resolve conflict. |
| BK8 | 3,4: all allowlisted modes/origins, reset, separate identity and scoped media. |
| BK9 | 4: every legacy/kit association path, main ordering/fallback, private previews/failure. |
| BK10 | 4: decoded policies/boundaries/cleanup, image-past-ad optional gate. |
| BK11 | 5: schema2 opt-in, durable exact snapshot, current-use auth/media, optional outbound independence. |
| BK12 | all: member/owner, foreign IDs, revoked membership, key/revision/rollback, stale browser response. |
| BK13 | 1,5,6: distinct histories/truthful adoption, no-op/replay, capacity/erasure/rollout. |

This planning assignment ends after independent plan review reaches zero unresolved findings and full three-document consistency is checked. It does not execute any slice. Future implementation completion requires BK1–BK13 evidence and explicitly disabled optional image-past-ad/outbound integration; PDF onboarding remains separate #17 work. No domain is complete solely because these plans pass review.
