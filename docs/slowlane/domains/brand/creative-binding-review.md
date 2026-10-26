# Creative ↔ Brand binding review

Date: 2026-10-25 UTC. **Current source gate: PASS after independent fix recheck below.** Initial review was CHANGES REQUIRED for one P2; retained as history. Native verification of the new binding remains a separate pending gate.

Independent reviewer dispatch: `/root/creative_binding_review`, requested exact `gpt-6.1-sol`, reasoning `medium`. Review was source-only plus lightweight unit/type checks; no implementation edits or subagents. Source freeze and idle-worker state were supplied by the coordinator. Scope is the real Creative server/client binding since the coordinator-reviewed `80d2565` / native-concurrency `6b2f60f` checkpoints, including Brand adapter, default composition, route fixture, actual upload helper integration and production injection.

Dependency pins supplied by coordinator and implementation records: Creative `1b91bdc`; Identity `c5ebf852a48513bf55a01fa99ac0bacd9d36b148`. All five locally materialized Creative reference files were read as needed, including the actual readiness/policy factory and upload helper; the Identity workspace provider, API request helper and transaction composition were inspected. These shared dependencies remain upstream-owned and excluded from Brand commits. The pin objects are not present in this checkout's git object database; this review identifies actual inspected bytes by hashes below rather than claiming an independent git-object comparison.

## Finding

**P2 — Split aggregated inspection requests at Creative's actual 50-reference bound.** In `apps/web/src/modules/brand/application/brand-media-service.ts:220–236`, `list()` combines the media page with complete bounded fallback collections for every product represented on that page and sends all unique `(assetId, version)` references in one `ready.inspect()` call. The real bound Creative engine in `apps/web/src/modules/creative/infrastructure/creative-asset.ts:445–447` rejects any array longer than 50. The collection policy permits 50 photos *per product*, so 51 references across two products is valid. For example, product A has 50 distinct photos and product B has one; a page containing one link from each creates 51 inspection references. This throws `RangeError` before querying Creative. `/media` fails and `/context` also fails because its fallback catches only Brand `dependency_unavailable` errors. The previous fake inspection port accepted arbitrary counts, and the new bound fixture covers only a single product photo.

Reproduced with an isolated temporary Vitest test importing the real Brand adapter and actual Creative factory, a repository stub supplying the valid 50+1 collections, and a transaction whose SQL method must not be reached. It passed by observing the exact rejection, `Media inspection accepts at most 50 assets.` Temporary recipe: `/tmp/brand-binding-review.test.ts` and `/tmp/brand-binding-review.vitest.config.mjs`; rerun from the repository root with `pnpm --filter @repo/web exec vitest run --config /tmp/brand-binding-review.vitest.config.mjs`. The test imports the real `createCreativeReadyAssociationAdapter()`, gives `listPageState()` one link from each product, gives `productImagesForMain()` the 50 and 1 complete collections, and supplies `tx.execute()` that throws if reached. A permanent regression can retain the actual Creative engine and implement a fake AppTx `execute()` returning verified Creative row shapes for successful post-fix chunks, asserting each call has at most 50 references and the same transaction is used. No database or PGlite was started. This is reproduction evidence of the defect, not a passing behavior regression.

Required fix: inspect the deduplicated references in batches of at most 50 using the same supplied AppTx, merge results by asset/version, and preserve full ordered fallback evaluation and fail-closed readiness behavior. Add a meaningful regression with more than 50 aggregated references across products, including a non-ready first candidate, verifying successful pagination and correct main-photo fallback. Do not truncate the aggregated list to 50.

## Confirmed composition and safeguards

- Production `createProductionComposition()` now supplies `createCreativeReadyAssociationAdapter()` to `BrandMediaService`; there is no undefined readiness port on this production path. The adapter invokes Creative's actual `createBrandReadyAssociationPort()`.
- Identity authorizes on the supplied shared transaction; Brand repository mutation and Creative readiness checks/persistence callbacks retain that same transaction. The Creative asset engine acquires deterministically ordered `FOR UPDATE` locks and invokes Brand persistence before returning. The adapter creates no separate database client or transaction.
- Creative enforces verified ready/complete/committed rows, immutable storage/version/checksum prerequisites, MIME/size/duration/context policy, and expected asset versions. Pronunciation requires actual audio context and confirmation rechecks the saved version. Known association failures map to Brand's generic non-disclosing 404. Reads suppress metadata/previews for stale, revoked and foreign assets; pending/failed map to the existing safe availability states.
- Creative's Brand policy factory projects an explicit descriptor and removes the internal object key, object version and checksum. Brand preview URLs are same-origin Creative proxy paths, not storage object keys or signed storage URLs. The route fixture checks stale/revoked preview suppression and a foreign-photo rollback with no product, revision or receipt committed.
- `brand-workspace.tsx` injects the actual upload adapter through the actual shared workspace request helper. The adapter calls `uploadCreativeMediaWithState`, uses product-image/audio context mapping, forwards cancellation to begin/finalize and signed-part upload, checks the current Identity workspace generation before and after each file, and returns only verified ready references with the exact Creative version. A failed/non-ready helper state throws before attachment.
- The `WeakMap<File, Map<scope, verified-ref>>` retains only successfully verified partial results for retry. Scope includes workspace, generation and purpose; the actual Identity provider advances generation on workspace/actor transitions. Current-scope checks happen before cache reads and before returning; canceled ready results are not cached. This cache is a client retry convenience: server association still rechecks readiness/version and never trusts it as authority.
- No replacement authentication, fake production provider or fabricated upload success was introduced. Tests seed explicitly ready Creative rows; that fixture verifies association composition, not file-byte verification, storage or quota operations.

## Verification and limitations

Reviewer reran:

- `pnpm --filter @repo/web exec vitest run src/modules/brand/client/creative-media-upload.test.ts` — **6/6 passed**.
- `pnpm --filter @repo/web exec vitest run src/modules/brand/application/brand-media-service.test.ts` — **16/16 passed** (existing fake readiness harness does not catch the above bound mismatch).
- `pnpm --filter @repo/web exec tsc --noEmit --pretty false` — **passed**.
- Isolated temporary actual-adapter reproduction — **1/1 observed the defect**; no repository source changed.

Coordinator/implementation-reported evidence, not rerun by this reviewer: new bound-route PGlite 9/9; actual upload helper 6 tests plus 11 browser checks; prior native baseline at `80d2565` and three concurrency cases at `6b2f60f`. The new real-Creative binding still needs its own native run. A full post-binding PGlite attempt was SIGKILL/137 before assertions while approximately 6.8 GiB of the shared 8 GiB cgroup was occupied and ten other domain PGlite servers were active. This reviewer respected the explicit resource gate, started no WASM/PGlite server and stopped no other processes. No assertion failure or post-binding full-suite pass is inferred from that exit.

The upstream `past_ad` mismatch remains an integration blocker: Creative currently authorizes videos only while Brand UI permits image/video assets. Keep Creative's fail-closed policy; obtain an owner decision and matching published contract/UI rather than silently expanding policy in Brand. Creative-owned live credentials, real storage/quota/retention/range behavior, full combined migration validation and scheduler operation remain unproven by these fixtures. No full-domain, live-provider or production deployment PASS is claimed.

Coordinator subsequently reported a 60-test native pass against a historical source checkpoint; it does not replace the new-binding verification gate.

After the P2 fix and regression, this source gate can be reconsidered independently of the still-required native/new-binding and owner integration gates.

## Inspected source hashes

SHA-256, recorded against the frozen bytes inspected in this review. Existing four server hashes in `implementation-status.md` match actual files. The new client binding files are recorded here as additional review inputs.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/infrastructure/creative-ready-association-adapter.ts` | `b56a95e96aa37c120e9a1c085385f5245a1ab96b055f52493c82c27c5cb3f23e` |
| `apps/web/src/modules/brand/application/brand-media-service.ts` | `678c4ab6c4ea757eff0bd1a10f1f722faaa30ca74eaf16cc1f77d8651cd35ed8` |
| `apps/web/src/modules/brand/presentation/runtime.ts` | `bc9715577d3539f398f0df7d3ba2247ed1de8a0cb258bc1c764d5607e75d7a3a` |
| `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` | `4c76d7d8d024c53532f15a4047e750f05601e9a45f057be68a188b4ade661e68` |
| `apps/web/src/modules/brand/client/creative-media-upload.ts` | `cd0762530a905857eaebd7545d2065d8d1237b252f9b9340dd1382a6f5d717bc` |
| `apps/web/src/modules/brand/client/creative-media-upload.test.ts` | `6ecefbb5068f5d9db86df9f5064894ca5302536b9267a1225a923f7f0c13a7ee` |
| `apps/web/src/modules/brand/client/brand-workspace.tsx` | `0c27773bc8b8f2675d31416b95f18b518faea081521ceb4f5aa75a4c04f81f5d` |
| `apps/web/src/modules/creative/infrastructure/brand-media.ts` | `dea697194d546827cc8ab4cab36242a4890c3f83165f57aa3652ba9f35dc5690` |
| `apps/web/src/modules/creative/infrastructure/creative-asset.ts` | `39b8afedff96b57d09cdec8cfcc28402b8533565b70b5535579fc75ae72ed6bb` |
| `apps/web/src/modules/creative/client/media-upload.ts` | `ce5e3e199870fe7d6c8b6284e20abdbf52d20338e241c91693855df0db151853` |
| `apps/web/src/modules/creative/client/workspace-scope.ts` | `cd50139c8f2973ef7f0752dad337fe075cfbbf6be3d4032aac9af2aa66a0bfbd` |
| `apps/web/src/modules/creative/application/media-service.ts` | `d32ce4519a7048f12bae18cd5faf92845fa4284e3f41848b88e091d8b5af3d12` |
| `docs/slowlane/domains/brand/implementation-status.md` | `9a01526f05eb9091e933c89323ca8a19346e48fe03c965b5807da7419d122c35` |
| `docs/slowlane/domains/brand/integration-blockers.md` | `cc66ed0a3ffb89b1d96708b9cb0a599ea58c70cf7acd82aec839860c4efba57d` |
| `docs/slowlane/domains/brand/README.md` | `4facc211f93766bf3749d38e979d7ed3f35ac789936a5bd3099597f934871720` |


## FINAL CURRENT gate — independently rechecked fix

**PASS for the reviewed Creative ↔ Brand binding source.** The P2 above is resolved in the current frozen adapter. No additional P1/P2 source findings remain from this review. This supersedes the initial CHANGES REQUIRED source disposition, while preserving the native/new-binding and external-owner integration gates.

Same independent reviewer dispatch `/root/creative_binding_review`, requested `gpt-6.1-sol`, reasoning `medium`; coordinator supplied a new freeze after the Brand implementation worker's fix. Creative remains pinned to supplied `1b91bdc` and Identity to supplied `c5ebf852a48513bf55a01fa99ac0bacd9d36b148`. This reviewer made no implementation edits, spawned no subagents, started no WASM/PGlite, and stopped no other processes.

The Brand-owned adapter now slices inspection references into sequential batches of at most 50, passes the exact supplied transaction into every actual Creative call, and concatenates results in the original reference order. It neither truncates the complete set nor changes Creative's policy, readiness, version or metadata suppression. Main-image fallback continues to evaluate the full collection through the existing service map. The five Creative reference files and the client production binding/helper bytes match the initial review hashes; no upstream policy edits are included.

The new permanent `creative-ready-association-adapter.test.ts` imports the real Brand adapter and actual Creative engine. Its fake AppTx compiles the real Drizzle SQL and supplies production-shaped verified rows; the readiness engine itself is not mocked. Boundary cases 0/50/51/100 assert complete ordered output, exact batch sizes and transaction identity. The service regression supplies 51 references across two products and a pending first photo, observes actual engine inspection calls of 50+1, and verifies a preview lookup for the next ready candidate plus the other product's main photo. This tests the defect's real boundary and preserves full fallback evaluation. The temporary initial reproduction expects the old failure and is historical evidence, not a current PASS command.

Reviewer reran only the authorized lightweight suites:

`pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/creative-ready-association-adapter.test.ts src/modules/brand/client/creative-media-upload.test.ts`

**11/11 passed across 2 files** (adapter 5, actual-helper client 6). Worker-reported post-fix TypeScript and scoped Biome passes were not rerun in this recheck. The earlier reviewer TypeScript/application passes apply to their earlier source snapshots.

Hash reconciliation: the original adapter hash was intentionally replaced by the batch fix; the adapter test is new; `implementation-status.md` changed to describe the fix and pending re-review. All other previously hashed source and documentation bytes match the initial table. The five hashes currently published in `implementation-status.md` match actual files. The table below includes every Brand binding implementation/test input, including all client files, so this review is not limited to the server manifest.

Remaining gates: coordinator-native verification of this exact new binding/fix is pending; the historical native 60-test report does not establish it. The external `past_ad` video-only versus UI image/video policy mismatch remains unresolved by design. Live storage/quota/retention/range behavior, Creative upload route/provider operation, combined migration validation and operational scheduler wiring remain external/integration evidence gaps, not claimed successes. No full-domain or live-provider PASS is issued.

### Current frozen source hashes

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/infrastructure/creative-ready-association-adapter.ts` | `2ccc786db25861dcfe1fe20e38faf81debdc5b295969defb6713f1e3366eddcc` |
| `apps/web/src/modules/brand/infrastructure/creative-ready-association-adapter.test.ts` | `cd3d5eaf8c3472e7e655478c00b5805b90d48d33a41590f8f1048e05bcfff31d` |
| `apps/web/src/modules/brand/application/brand-media-service.ts` | `678c4ab6c4ea757eff0bd1a10f1f722faaa30ca74eaf16cc1f77d8651cd35ed8` |
| `apps/web/src/modules/brand/presentation/runtime.ts` | `bc9715577d3539f398f0df7d3ba2247ed1de8a0cb258bc1c764d5607e75d7a3a` |
| `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` | `4c76d7d8d024c53532f15a4047e750f05601e9a45f057be68a188b4ade661e68` |
| `apps/web/src/modules/brand/client/creative-media-upload.ts` | `cd0762530a905857eaebd7545d2065d8d1237b252f9b9340dd1382a6f5d717bc` |
| `apps/web/src/modules/brand/client/creative-media-upload.test.ts` | `6ecefbb5068f5d9db86df9f5064894ca5302536b9267a1225a923f7f0c13a7ee` |
| `apps/web/src/modules/brand/client/brand-workspace.tsx` | `0c27773bc8b8f2675d31416b95f18b518faea081521ceb4f5aa75a4c04f81f5d` |
| `docs/slowlane/domains/brand/implementation-status.md` | `5101228f635cc1a7dd9991c4992d05c00aa5a4a67e8d0b3ee61f83e158eff5c8` |
