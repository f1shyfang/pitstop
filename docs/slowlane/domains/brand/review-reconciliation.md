# Brand independent review reconciliation — latest Planning re-review

Date: 2026-10-26 UTC. Reviewer: `/root/review_reconciliation`; no model substitution, implementation edits, or subagents.

**Latest Planning SOURCE verdict: PASS for the exact manifest below.** This supersedes the initial Planning source verdict retained in history. **Latest UI verdict: deferred pending the UI owner's freeze**; this re-review does not inspect or approve concurrent UI changes. Source PASS does not establish native database, real Brand adapter workflow, browser, provider, migration integration, delivery-step, or release acceptance.

All three initial Planning source findings are closed in the inspected bytes:

- Campaign service calls `replayCampaignReview` before reference verification/capture. Receipt lookup and write both hash only stable expected campaign version plus current-kit reference, scoped by workspace/actor/campaign operation/key. Receipt expiry filtering remains in place. Replay returns the original result without refreshing capturedAt/hash. The new campaign service-plus-PGlite repository workflow commits one brief, retries the same command, observes one capture invocation and the original stored timestamp/revision; a changed stable reference conflicts.
- The worker repeats captured-promotion expiry after external Billing and reservation persistence, before the dispatch marker/provider call. Expiry terminalizes safely and queues release of the retained reservation. The new clock-boundary regression passes with zero marker/provider dispatch and the expected release reason. Current membership/media checks at reservation and marker remain intact; snapshots are not rewritten. This is the requested source correction to the Billing timing gap, not a general claim that time can be atomically locked across external execution.
- All three populated snapshot-identity branches explicitly require snapshot, hash, and revision non-NULL, then validate lowercase 64-hex hash and nonnegative revision. Tests reject partial identities in briefs/requests/attempts and permit revision zero. Current-kit parsing now accepts safe integer zero for the truthful empty kit and rejects negative/invalid revisions. The canonical additive migration remains integration-owned and unimplemented by this slice.

## Re-run verification and remaining acceptance boundaries

From `apps/web`, reran:

```sh
./node_modules/.bin/vitest run src/modules/planning/application/brand-snapshot.test.ts src/modules/planning/application/campaign-review.test.ts src/modules/planning/infrastructure/postgres-repository.test.ts src/modules/planning/infrastructure/postgres-relay-store.test.ts src/modules/planning/application/relay-worker.test.ts --maxWorkers=1
./node_modules/.bin/tsc --noEmit
```

Vitest: **5 files passed, 23 tests passed, 1 native PostgreSQL test skipped**, 15.37 seconds. The new service-plus-PGlite campaign replay workflow ran as part of `postgres-repository.test.ts`. It uses the real campaign service and Planning persistence but a mocked Brand capture/reference port; it is not a real Brand-to-Planning capture acceptance test. Typecheck still fails solely on four Creative preparation test union-narrowing diagnostics; no Planning diagnostics were emitted. No native PostgreSQL, browser, actual Billing/provider, live storage, or paid generation ran.

The initial report's broader real-adapter/atomic capture/dispatch/output acceptance gaps remain. Message runtime still supplies execution unavailable and Billing remains unbound. Production campaign reference verification still returns unavailable. Real Identity/Brand capture under the same transaction, rollback/foreign scope/membership/media revocation and full output lineage need integrated acceptance evidence. These are explicitly recorded incomplete capabilities/verification, not extra source defects inferred from unavailable providers.

At review time `planning-consumer-evidence.md` still contains the old pre-fix manifest, revision>=1 wording, and 20-test result. The following hashes are the actual independently inspected fixed source and override that stale checkpoint for this verdict. The original twelve paths are listed, with the newly changed `relay-worker.test.ts` included as a supplemental reviewed file rather than silently omitted. The materialized checkout still has no `.git`; no independent commit-object comparison is claimed.

## Latest Planning byte manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/planning/application/brand-snapshot.ts` | `bc28c1838b0acaa8e3690e24116650be618fc2d6714849931a7fc19d5deaafa6` |
| `apps/web/src/modules/planning/application/brand-snapshot.test.ts` | `46e64328ac919b887746f77d8f9433056e5f81b77e098e532bcffa09e3d09993` |
| `apps/web/src/modules/planning/application/campaign-review.ts` | `6841b0260ce35fb5e695676c5cd0e8cb720ff0ae787610fc813e9ba01165b1db` |
| `apps/web/src/modules/planning/application/campaign-review.test.ts` | `971d51175009acf7a8df6665b25da2b73cf29bb4957623d0ff6ccda4aaca2b64` |
| `apps/web/src/modules/planning/application/relay-worker.ts` | `a8b24add375e1224ceff0f745f2d2dfc1f898ff4fc9819eaac6deddb3cb379af` |
| `apps/web/src/modules/planning/infrastructure/brand-snapshot-runtime.ts` | `cea8b11a9e298179720d101121def34c3ae8d3cba893b90d59e57ac396ae3f17` |
| `apps/web/src/modules/planning/infrastructure/identity-runtime.ts` | `e194e19794adf83f38230c3dea2f7fc439faf03603e23d9a5f4a72437cd720a4` |
| `apps/web/src/modules/planning/infrastructure/postgres-repository.ts` | `d034b8fc4c986298cb7c3f1d6a65a0c234fa2cba67fe0db2b62c5bd6261f42b9` |
| `apps/web/src/modules/planning/infrastructure/postgres-repository.test.ts` | `4ac523315b121fdd0e5db382e182402196ced6b7150c30c49c82d67f2597058c` |
| `apps/web/src/modules/planning/infrastructure/postgres-relay-store.ts` | `24629a7ded4583f48b318f3479899187b7b897d6a59b5d7d29a42a089214b2fd` |
| `apps/web/src/modules/planning/infrastructure/relay-runtime.ts` | `c47219928b0bc8dc936009072534e5e4fe0f0dc66fba064e1f37c05479313775` |
| `apps/web/src/modules/planning/infrastructure/schema.ts` | `3ef3ac245ef6395ebb48422b3c3d888b310d6a3a03f29ec66376da1ab42a8e85` |
| `apps/web/src/modules/planning/application/relay-worker.test.ts` | `6d45ef6824d7fd8a1fdde67cd1792492edb352205d221bc713226e91a5abfea7` |

---

# Initial Brand resumed independent source reconciliation

Date: 2026-10-26 UTC. Reviewer: `/root/review_reconciliation`, same inherited model; no model substitution, implementation edits, migration edits, or delegated reviewers.

**Planning 12-file SOURCE verdict: NEEDS CHANGES. Brand client 4-file SOURCE verdict: NEEDS CHANGES (test typing); reviewed refresh runtime behavior has no confirmed new functional blocker.** These verdicts apply only to the byte manifest below. They do not grant any delivery-step, native database, provider, browser, integration, or release acceptance.

Coordinator-supplied candidate: PR24 `MichaelF/brand-kit-cloud-20261026`, head `c813946f4805b3121b94f54cdc9abb41dc63d06d`, recovered from a5 candidate. This materialized checkout has no `.git`; git head/object comparison was therefore unavailable. All twelve Planning hashes match the frozen manifest in `planning-consumer-evidence.md`. Current file hashes, rather than supplied commit attribution, identify this review.

Read the complete authoritative Brand Kit PRD, technical specification, and implementation plan; the Planning consumer evidence, refresh admission/core evidence, existing review dispositions, historical UI/Creative binding reviews, and root review ledger were reconciled without treating historical PASS records as current acceptance.

## Findings

1. **P2 — Campaign review recaptures before receipt replay.** `application/campaign-review.ts:68–98` invokes both reference verification and Brand capture before `submitCampaignReview`. `infrastructure/postgres-repository.ts:762–771` hashes the full new `brandSnapshot`, including `capturedAt`, before looking up idempotency. A lost-response retry with identical request/key thus captures a new timestamp and fails `IDEMPOTENCY_CONFLICT` even for unchanged Brand content; a later knowledge edit can instead fail capture before reaching the saved receipt. Move receipt handling ahead of capture using the stable request reference/version as intent identity, retaining the original DTO/time/hash. Add a real service-plus-repository lost-response regression. The production campaign reference ports currently return unavailable; this is a source defect in the implemented campaign path, not a claim that the blocked route currently executes.

2. **P2 — Promotion expiry is not revalidated after external Billing and immediately before dispatch.** `application/relay-worker.ts:256–269` checks expiry once before `billing.reserve`. Billing runs outside the database transaction. Both later `recordReservation` and `markDispatchPossible` invoke the real runtime authorizer, but `infrastructure/relay-runtime.ts:143–193` checks only membership/media, never the captured promotion. An offer valid at 23:59:59 UTC can cross midnight while reserve waits and still reach `gateway.dispatch` after its inclusive last day. Put expiry in the final fenced dispatch authorization (preserving the old snapshot) and release/reconcile any already-created reservation. Add a clock-advancing reserve regression proving no dispatch and release behavior.

3. **P2 — All-or-none snapshot identity CHECK accepts partial NULL identities.** The checks at `infrastructure/schema.ts:288–289`, `412–413`, and `559–560` omit explicit `IS NOT NULL` predicates for hash and revision in the populated branch. PostgreSQL CHECK accepts UNKNOWN. Reviewer ran an isolated PGlite SQL probe with the identical predicate: both `('{}', NULL, 1)` and `('{}', '<64 lowercase hex>', NULL)` inserted successfully. Require all three populated fields explicitly non-NULL, retaining hash/revision validation; ensure the canonical additive migration and constraint regressions use the corrected predicate. The existing test fixtures add bare columns and cannot catch this.

4. **P2 — Brand refresh tests introduce TypeScript errors in the owned client slice.** `client/brand-client.test.tsx:421`, `426`, and `432` access `.disabled` on testing-library `HTMLElement` values. The installed compiler reports TS2339 for all three. Narrow to HTMLButtonElement or assert the disabled attribute via a type-safe assertion. The runtime test pass does not clear these source diagnostics.

## Verified source properties and limits

The message-intent path selects REPEATABLE READ as the first SQL statement in its transaction callback, then calls the actual shared workspace authorization on the supplied AppTx. Brand capture reauthorizes, locks membership, validates isolation and expected revision, materializes media, and enforces its size bound. Message idempotency is checked before the capture callback; the durable request carries DTO/hash/revision atomically on the same transaction. Claim copies these values into the attempt. Gateway input carries the retained DTO, and output message/request/attempt linkage preserves origin identity. No unrelated current knowledge revision is compared during dispatch. The runtime uses Creative's actual adapter; that adapter internally splits inspections into batches of 50, so the runtime's aggregate call is not itself a 50-reference violation. Current membership and media checks repeat at the dispatch marker. Promotion timing remains finding 2.

The UI active-job conflict parses only a typed UUID detail and opens it through scoped GET; it issues no second POST. Rate-limit timing is bounded, displays a countdown, disables admission until eligible, retains the first command/key, and never auto-enqueues. Job state, notice, error, polling, abort controller, and completion-instance checks are workspace-generation scoped. Existing focused tests demonstrate GET-on-409 and key retention after 429. These are jsdom interactions, not a signed-in browser journey.

Coverage remains insufficient for acceptance: `brand-snapshot.test.ts` tests parsing and a pure expiry predicate, not the actual capture adapter. Campaign capture is mocked; the request repository test supplies a fabricated DTO; relay-store tests do not exercise snapshot-bearing claim/dispatch/output; worker tests carry no Brand snapshot. No focused test in this manifest proves actual Identity + Brand + Planning atomic capture/rollback, foreign reference, current-membership loss, media revocation, and output lineage together. Add the meaningful real-adapter persistence/dispatch tests required by plan 1.5/2.4 while substituting only external paid providers. Canonical additive Planning columns/migration are still absent by the evidence record. Production message composition hardcodes execution unavailable and Billing remains unbound; no runnable production consumer acceptance is inferred.

## Checks run by this reviewer

From `apps/web`:

```sh
./node_modules/.bin/vitest run src/modules/planning/application/brand-snapshot.test.ts src/modules/planning/application/campaign-review.test.ts src/modules/planning/infrastructure/postgres-repository.test.ts src/modules/planning/infrastructure/postgres-relay-store.test.ts src/modules/planning/application/relay-worker.test.ts src/modules/brand/client/brand-client.test.tsx src/modules/brand/client/mutation-request.test.ts --maxWorkers=1
./node_modules/.bin/tsc --noEmit
```

Vitest: **7 files passed; 35 tests passed, 1 skipped** (16.30 seconds). The skipped test is native PostgreSQL concurrency without `TEST_DATABASE_URL`. Embedded PostgreSQL tests use PGlite and fabricated capture/caller authorization. Typecheck: **failed**, including the three owned client-test diagnostics in finding 4; other diagnostics are generated Intelligence RouteContext names, Brand snapshot-test argument types, and Creative preparation test union narrowing. No Planning-module diagnostics were reported. Separate isolated PGlite CHECK probe confirmed finding 3; no external/native database connection, live storage/probe, Billing operation, paid provider, or browser execution occurred.

## Exact inspected slice manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/planning/application/brand-snapshot.ts` | `5f5637ff62db1807b4518097ed2f4d90136d7ae8582fb4066cfed16e0d07941a` |
| `apps/web/src/modules/planning/application/brand-snapshot.test.ts` | `60dd3381a344cf8d523b4e2096ea83426b7d43902aaa9d7b1e853d91a2265876` |
| `apps/web/src/modules/planning/application/campaign-review.ts` | `20bed744dfb8e91d8f45218242edd6ca0713b20fafdc8d9beb1e860d3deaf1b6` |
| `apps/web/src/modules/planning/application/campaign-review.test.ts` | `ac68f6ceaae0eb4fb1549910f4c8afcacf2ead84c8c01ab3fb23ff3ef2996800` |
| `apps/web/src/modules/planning/application/relay-worker.ts` | `d5a77d75a0d6eaffd245310ddea30d8ba6b0832d144a26478263cf1efc64c96e` |
| `apps/web/src/modules/planning/infrastructure/brand-snapshot-runtime.ts` | `cea8b11a9e298179720d101121def34c3ae8d3cba893b90d59e57ac396ae3f17` |
| `apps/web/src/modules/planning/infrastructure/identity-runtime.ts` | `e194e19794adf83f38230c3dea2f7fc439faf03603e23d9a5f4a72437cd720a4` |
| `apps/web/src/modules/planning/infrastructure/postgres-repository.ts` | `d0aacca004ae66a91e352a9c0abdf3af71ba054588c0c588eaf2f5f4817f4f09` |
| `apps/web/src/modules/planning/infrastructure/postgres-repository.test.ts` | `c638ad4c11206cf845996b7509d37cd53f47c23b489aacf468ed8e4a301e7592` |
| `apps/web/src/modules/planning/infrastructure/postgres-relay-store.ts` | `24629a7ded4583f48b318f3479899187b7b897d6a59b5d7d29a42a089214b2fd` |
| `apps/web/src/modules/planning/infrastructure/relay-runtime.ts` | `c47219928b0bc8dc936009072534e5e4fe0f0dc66fba064e1f37c05479313775` |
| `apps/web/src/modules/planning/infrastructure/schema.ts` | `7b0906c21996099d501b81e9212cd83496b67a4280b941f884f2fe0c2824b8bd` |
| `apps/web/src/modules/brand/client/brand-client.tsx` | `21f1e92f99b683801c118f22429b292f36c1945612fa052ea44fda0a0d4399e7` |
| `apps/web/src/modules/brand/client/brand-client.test.tsx` | `22bf20fad890748cacc8d92c6ad38c70d206075e6668bb4c6612e50def4235fd` |
| `apps/web/src/modules/brand/client/mutation-request.ts` | `c26e6321ef8f2ecf208d60a880e5b5a8de1eb6987bd2cbe4056b6e6b3d95230a` |
| `apps/web/src/modules/brand/client/mutation-request.test.ts` | `172d2426a2fcce1df02567f5e3aca29e157fc21efca4c0c39cfeb180c83f7e85` |

Any implementation correction requires a new byte manifest and independent re-review of affected findings; this report does not preapprove later edits.


## Product server/UI initial combined source review — 2026-10-26 UTC

**SOURCE NEEDS CHANGES for server and UI frozen slices.** This is a separate review from the Planning PASS above. No implementation edits were made by the reviewer.

- **P1 — Product demo routes are unreachable through the write audit guard.** `presentation/audit.ts:brandAuditAction` maps product creation/archive and generic media paths but neither PUT nor DELETE `/products/:productId/demo`. `presentation/http.ts:148–152` throws `Brand mutation has no registered audit action.` before invoking any such route action. A reviewer native Node probe transpiled the exact mapping function in memory and returned `null` for both real route shapes. Both operations therefore return a sanitized 500 in actual production composition. Add the missing map/registered action and always-runnable mapping/handler regressions for both methods; keep transactional audit and replay suppression.
- **P2 — Demo retries are disabled after upload or association failure.** `client/brand-client.tsx:3131–3134` disables Attach/Replace whenever `productDemoManager.error` is nonempty; the upload and PUT failure paths set that field. There is no retry/reset action. Reselecting the file clears `asset`, discarding a ready retained reference and forcing upload again. Permit retry while retaining the same ready reference/key; distinguish local validation failures from retryable operational errors.
- **P2 — Demo conflict reload does not rebase the retained draft.** Demo PUT/DELETE use `manager.revision`; the generic Reload current version action updates only profile/idempotency state. The manager's original revision remains unchanged, so another submission conflicts again. Add an explicit manager rebase that preserves selected/ready references and updates expected revision/new intent key.

The server composite source otherwise uses one `product.submit` media repository mutation, receipt and aggregate revision increment on the supplied authorized transaction. Product count is checked under the profile lock. The schema accepts at most20total references including one optional demo and rejects duplicate asset IDs. Creative receives deterministically sorted expected-version references on the same AppTx; persistence inside its ready-row callback restores requested photo order and stores authoritative versions. Demo replacement preserves the link ID and enforces one collection member; detach deletes only the Brand association. Native route, rollback and concurrency acceptance remain unexecuted in this environment.

Reviewer command from `apps/web`:

```sh
./node_modules/.bin/vitest run src/modules/brand/application/brand-media-service.test.ts src/modules/brand/application/brand-service.test.ts src/modules/brand/application/brand-consumer-snapshot.test.ts src/modules/brand/presentation/brand-route.integration.test.ts src/modules/brand/client/brand-client.test.tsx src/modules/brand/client/mutation-request.test.ts src/modules/brand/client/creative-media-upload.test.ts --maxWorkers=1
```

Result: **6 files passed, 1 file skipped;77tests passed,11native route tests skipped** (3.78seconds). Existing UI/upload tests do not exercise combined product/demo submission, demo operation failures/retry or manager revision rebasing. Focused regressions were requested along with the confirmed fixes. No actual upload/probe, private bytes, provider, signed-in browser, or native database acceptance is claimed. The earlier UI test typing errors no longer appear in the latest compiler output, but product UI SOURCE remains blocked by the findings above.

Initial frozen manifest inspected before requested fixes (current bytes hashed independently; author note's media-service test hash was stale, author supplied the updated hash):

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/application/product-command.ts` | `efd0d62eb8206ce7d4a0876c79edca31f94ed8409370be5dd852083aa77a3f4d` |
| `apps/web/src/modules/brand/application/brand-service.ts` | `995d0680945f8d0056c8a0d050b7c50057bf66eb7c321fd11e6c54d27f21ad23` |
| `apps/web/src/modules/brand/application/brand-service.test.ts` | `a5de28c11c59e6deddcf5a03ca492dc6740bef72ff24c740532eb8a26341389e` |
| `apps/web/src/modules/brand/application/brand-media-service.ts` | `2801104f9893fa0f4010096be4888b92fdac2827aa72ee14fb7d535571ee1e0d` |
| `apps/web/src/modules/brand/application/brand-media-service.test.ts` | `9cdcfb311daf2ec007c66116f689a355c79374539acd6ea24e8a6846b2a840f7` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.ts` | `21f09218ee787ca9521b96fc883cfc25f7496f77fe6119fc87fa319cae637796` |
| `apps/web/src/app/api/brand/[workspaceId]/products/route.ts` | `69c04b66aff89390fb53d239fcdd16c02b6b2e9406465aad58cf2b7a28ffc9ad` |
| `apps/web/src/app/api/brand/[workspaceId]/products/[productId]/demo/route.ts` | `a09f7631b423641ad43fe866678e2dd8e56a41bb365424f8402aef7bc1bdac24` |
| `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` | `8e997397d82e9a0c851ac88c1e738734779b1bee51460b8b166de7c9ad92add7` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.test.ts` | `1f62035a5ec454b3a616cacaf4608bf98326221d75e8bcd0ce1f8f0ae36f4f38` |
| `apps/web/src/modules/brand/client/brand-client.tsx` | `8a65296bc0a12303b8e7c240ce149ad1e62fd4596f1a62939867fdc0090c51ec` |
| `apps/web/src/modules/brand/client/brand-client.test.tsx` | `bf88137cbb17f81bc5e64111ca50c85002b278c1f691b7bb1bb637a261e15f0d` |
| `apps/web/src/modules/brand/client/creative-media-upload.ts` | `d2576d6c1ca93458c6dbf66296924837f443713e62ff9945223440a39283205b` |
| `apps/web/src/modules/brand/client/creative-media-upload.test.ts` | `4de92c83a04ee6aef25b8553d3161da3ade57f3ffdf6dcb64480d75553266056` |
| `apps/web/src/modules/brand/client/media-upload-port.ts` | `436f8aeb2d9074e3b6d46221330572fbc9d51b3b2ec5fd52e93eda890e6a040b` |
| `apps/web/src/modules/brand/presentation/audit.ts` | `782bb39e55d5a93bf4339c2b66ed03f33305fe3d160b94001d4abc71b15cefb5` |
| `apps/web/src/modules/brand/presentation/http.ts` | `c97c4c3489b3632598f2d997d3e05f5a749e44bdb5dd409b02b97e9690334c6e` |


## Product server follow-up source re-review — 2026-10-26 UTC

**Product server SOURCE verdict: PASS on the twelve-file manifest below.** Product UI remains NEEDS CHANGES pending requested retry/rebase corrections. The P1 demo-route blocker is closed: `brandAuditAction` now maps both exact product demo verbs to registered `media.updated`. The new always-runnable test invokes both actual route handlers through the actual `runBrandRoute`, stubbing Identity/composition/persistence; it verifies the supplied transaction and versioned commands and confirms only the non-replayed write appends audit. This proves route mapping/composition, not actual Identity authorization or database writes.

Reviewer reran product service, media service, snapshot, actual-handler mapping, audit, and native-gated route files with local Vitest `--maxWorkers=1`: **5files passed,1file skipped;56tests passed,11native database tests skipped** (3.34seconds). All twelve owner freeze hashes match current bytes. No other new source blocker confirmed; one command/revision/receipt, combined20total, deterministic real Creative ready-lock callback/version references, demo association replacement/detachment source properties remain as assessed above. Actual native rollback/concurrency, upload/probe/private preview and signed-in journeys still require acceptance evidence.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/application/product-command.ts` | `efd0d62eb8206ce7d4a0876c79edca31f94ed8409370be5dd852083aa77a3f4d` |
| `apps/web/src/modules/brand/application/brand-service.ts` | `995d0680945f8d0056c8a0d050b7c50057bf66eb7c321fd11e6c54d27f21ad23` |
| `apps/web/src/modules/brand/application/brand-service.test.ts` | `a5de28c11c59e6deddcf5a03ca492dc6740bef72ff24c740532eb8a26341389e` |
| `apps/web/src/modules/brand/application/brand-media-service.ts` | `2801104f9893fa0f4010096be4888b92fdac2827aa72ee14fb7d535571ee1e0d` |
| `apps/web/src/modules/brand/application/brand-media-service.test.ts` | `9cdcfb311daf2ec007c66116f689a355c79374539acd6ea24e8a6846b2a840f7` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.ts` | `21f09218ee787ca9521b96fc883cfc25f7496f77fe6119fc87fa319cae637796` |
| `apps/web/src/app/api/brand/[workspaceId]/products/route.ts` | `69c04b66aff89390fb53d239fcdd16c02b6b2e9406465aad58cf2b7a28ffc9ad` |
| `apps/web/src/app/api/brand/[workspaceId]/products/[productId]/demo/route.ts` | `a09f7631b423641ad43fe866678e2dd8e56a41bb365424f8402aef7bc1bdac24` |
| `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` | `8e997397d82e9a0c851ac88c1e738734779b1bee51460b8b166de7c9ad92add7` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.test.ts` | `1f62035a5ec454b3a616cacaf4608bf98326221d75e8bcd0ce1f8f0ae36f4f38` |
| `apps/web/src/modules/brand/presentation/audit.ts` | `8bfa4fe50d217da0815c8eb68cb35940a16faf4e4afb852acdc71f42dc23ef36` |
| `apps/web/src/modules/brand/presentation/product-demo-route.test.ts` | `263d59df40bd901b386056691686aa100404ebc28b0129398807a48601490bce` |


## Auxiliary Brand media source review — 2026-10-26 UTC

**AUX SOURCE verdict: PASS for the three exact hashes below**, inspected together with the already-reviewed current media service/repository. No implementation edits. This excludes `infrastructure/schema.ts` refresh indexes and canonical migration/journal integration, which have independent ownership/review.

The management DTO retains stable association ID, usage, product association and ordinal while permitting null asset identity for unverifiable tenant references. Current service source preserves saved links for pending/failed/revoked/stale or absent Creative inspection, suppresses previews/usable MIME/size/duration whenever unusable, and returns generic unavailable with null asset identity for foreign/unproven ownership. Verified revoked/version-change reasons are exposed; unknown/missing cases remain generic when the Creative port cannot safely distinguish them. Generation snapshot behavior is separate. Product-image main fallback reads the full configured collection, skips unusable candidates, and batches aggregate inspection references in50-reference chunks rather than truncating a page. Existing management service regressions for sanitization, pending/failed states, revocation, version change and two50-reference batches were rerun. No missing-versus-revoked live-provider acceptance is inferred.

Schema source keeps existing table, tenant/profile/product FK, usage and ordinal constraint names; product-scoped asset/order unique indexes retain their canonical names while adding `usage` to isolate photo and demo collections. `brand_media_links_collection_valid` now permits product-linked demo as well as required-product photo, forbidding product IDs on other usages. The partial `brand_media_links_product_demo_one_uq` permits one demo per workspace/profile/product; pronunciation uniqueness is retained. Compared the actual baseline `0003_brand.sql`: it still has the previous product-only collection check/index definitions and is preserved. Deployment needs the separately reviewed additive drop/recreate/constraint migration; metadata SOURCE PASS does not apply the upgrade or attest old-data migration. Native media repository fixtures currently apply baseline0003 only and exercise existing photo/general/audio behavior, while the always-runnable metadata test asserts the new usage-separated index/check contract.

Reviewer command: `./node_modules/.bin/vitest run src/modules/brand/infrastructure/drizzle-brand-media-repository.test.ts src/modules/brand/application/brand-media-service.test.ts --maxWorkers=1` from `apps/web`: **2files passed;31tests passed,5native database tests skipped** (1.68seconds). These results establish metadata/service regressions only.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/domain/media.ts` | `9b0141eebcb75ea6a3adfa70a46ea107c61afc75d1f710b2075285a5ac9a3dd5` |
| `apps/web/src/modules/brand/infrastructure/media-schema.ts` | `87d6ac72c39966a3e13c7170226647381595f1e4a40772e1e7d6108393c6b6e0` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.test.ts` | `b51386b5363253d70c36dc4edbcde8093580c5c4a16092ea118c194953818430` |


## Product UI retry/rebase follow-up — 2026-10-26 UTC

The two initial product UI findings are closed in `brand-client.tsx`3771170d6056c3ecedecac98ca5fef071e7dc564fc9f7f343e0a5c680bf7a548 and its corresponding updated component test3e49cab9b3ffff75f2ce76872d617eebdc27327dd447b5e25dc61b30e25b04dd: retry distinguishes selection-invalid state from operational error, preserving file/verified asset and same command key; explicit manager reload clears old keys and refreshes its expected revision while retaining file/asset. Component regressions exercise photo+demo onePOST/versioned refs,21selected gate, upload/PUT retries, conflict rebase/new key and workspace-switch late upload rejection. Reviewer reran component/upload/key files: **3files27tests passed** (2.20seconds). Direct `tsc --noEmit` passed at this checkpoint.

**Remaining UI SOURCE NEEDS CHANGES:** demo PUT/DELETE omit the optional manager completion token passed to `state.command`, so a failed operation after Modal Escape/backdrop closes the manager still writes the shared error/conflicted state despite the local guard. The actual Modal supports unconditional Escape/backdrop/header close; the manager's Close button being disabled during save does not prevent these paths. Immediate reopening through Manage demo is gated by shared saving state, so no forced disabled-button scenario is asserted. Supply the workspace/manager-instance token to prevent a closed operation's rejection from publishing into current UI, and verify a real close-then-rejection interaction. The author is correcting this final gap; a subsequent exact freeze must be reviewed before UI PASS.


## Product UI final independent source re-review — 2026-10-26 UTC

**Latest product UI SOURCE verdict: PASS for the frozen five owned files below**, with the mutation helper/test recorded as unchanged supporting inputs. This supersedes all initial UI NEEDS CHANGES verdicts in this report. Planning SOURCE PASS, product server SOURCE PASS and AUX media SOURCE PASS remain separate. No full Brand delivery-step, integration, native database, browser, or provider acceptance is granted.

All product UI findings are closed in these exact bytes. Operational errors allow retry with the retained file/ready asset and original command key; local invalid selections remain blocked. Explicit demo rebase updates the manager revision and resets intent keys while retaining file/ready asset. Both demo PUT and DELETE now supply a workspace/manager-instance completion token to the shared command helper. The final regression starts a PUT, dismisses via an external Modal close control, returns its late failure, then opens another product and confirms no leaked alert/conflict or disabled attach control. This respects the real shared saving gate and does not force-click disabled buttons. Existing refresh409scopedGET and429countdown/same-key tests remain green.

Reviewer independently reran:

```sh
./node_modules/.bin/vitest run src/modules/brand/client/brand-client.test.tsx src/modules/brand/client/creative-media-upload.test.ts src/modules/brand/client/mutation-request.test.ts --maxWorkers=1
./node_modules/.bin/tsc --noEmit
```

Result: **3files28tests passed** (2.09seconds), **direct TypeScript check passed**. Component tests use mocked presentation/transport/readiness; upload tests exercise the actual Creative helper with deterministic responses. They prove the selected-file gates, one composite POST/version references, retry identity, rebase and stale completion behavior, not actual storage upload/probe/private previews or signed-in browser acceptance. No implementation files were edited by this reviewer.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/client/brand-client.tsx` | `22ec2b6a33910ad05eda8ee979c956da7d10841faa48f2a7b203d3c4023563ac` |
| `apps/web/src/modules/brand/client/brand-client.test.tsx` | `63b2f525f309aef75c51a4d9bd54c9c0d50607640ff678787c9ce8535fae4909` |
| `apps/web/src/modules/brand/client/creative-media-upload.ts` | `d2576d6c1ca93458c6dbf66296924837f443713e62ff9945223440a39283205b` |
| `apps/web/src/modules/brand/client/creative-media-upload.test.ts` | `4de92c83a04ee6aef25b8553d3161da3ade57f3ffdf6dcb64480d75553266056` |
| `apps/web/src/modules/brand/client/media-upload-port.ts` | `436f8aeb2d9074e3b6d46221330572fbc9d51b3b2ec5fd52e93eda890e6a040b` |
| `apps/web/src/modules/brand/client/mutation-request.ts` | `c26e6321ef8f2ecf208d60a880e5b5a8de1eb6987bd2cbe4056b6e6b3d95230a` |
| `apps/web/src/modules/brand/client/mutation-request.test.ts` | `172d2426a2fcce1df02567f5e3aca29e157fc21efca4c0c39cfeb180c83f7e85` |
