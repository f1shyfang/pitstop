# Independent backend verification — Brand existing-ready media recovery

5 November 2026. Worktree `/Users/mf/dev/fastlane-backend-next-20261104`; HEAD `6825373be35d1f5a26d9c8c2bc45eb0de125787f`. Read the corrected recovery review. No source changes made; concurrent Brand client edits preserved. No provider calls/keys or production configuration used.

## Audit result

The existing authoritative contracts support the bounded picker repair. No backend defect was established by this audit. Source reasoning below is distinct from executed integration evidence.

- Creative `media-handlers.ts:mediaCollection.GET` validates context/limit/search, calls `identity.withWorkspaceRead`, and derives workspace from the principal. `shared-identity.ts` authenticates with `requireActor` and calls the shared transaction-scoped member check for the workspace parsed from the request path. `lib/auth/workspace.ts` requires an actual membership row, including for the owner; removed/nonmembers receive not-found. Other members in the same workspace are intentionally allowed; there is no creator-only restriction.
- `postgres-media-repository.ts:listReady` includes `workspace_id = $1 AND status = 'ready'` and optional exact context. Keyset ordering is `(created_at,id)` descending; service fetches limit+1. The cursor contains date/ID only and is not bound to context/workspace; client reset remains necessary. Replayed cursors cannot remove server workspace filtering.
- Listing DTO exposes ID, numeric exact version, context, MIME, bytes, mediaType, status, dimensions/duration/checksum. It does not expose object key, storage version, signed URL, token or filename. Ready listing calls repository read only; it does not reserve/commit quota or create uploads.
- Actual `/api/brand/[workspaceId]/media` POST uses `runBrandRoute`, mutation origin/body guards, member authorization, authorized workspace, actor, required UUID idempotency key and expected revision. It invokes `BrandMediaService.attach` with the existing exact-version payload. The transaction and receipt machinery remain shared with Brand profile mutation.
- `creative/infrastructure/brand-media.ts` supplies usage policy to actual `creative-asset.ts`, which selects same-workspace rows with `FOR UPDATE`, requires ready/complete/committed immutable evidence, checks exact string version and policy, and holds locks through the persistence callback. Brand checks authoritative workspace/ID/order/usage/readiness, then persists links through its mutation receipt/revision transaction.
- `creative-asset.ts:privatePreview` selects the same workspace with `FOR SHARE`, requires the saved exact version and currently valid ready row, and returns a same-origin versioned access path. Creative preview GET authenticates again, resolves that version, issues a short-lived private storage redirect, and sets no-store/Vary Cookie. These paths do not save signed URLs in Brand links. This audit did not exercise a real storage provider/browser redirect.

## Executed focused verification

All commands used Node24 on PATH and the installed pnpm; Vitest maxWorkers=1. No broad test run or shared actor guard ran.

Portable tests: **8 files, 92 tests passed** (mocked ports and PGlite; not native PG):

- `creative/presentation/media-handlers.test.ts`, `creative/application/ready-media.test.ts`, `creative/infrastructure/brand-media.test.ts`, `brand/application/brand-media-service.test.ts`, `creative/infrastructure/media/media-persistence.test.ts`: 60 passed. Log `/tmp/mvp-media-backend-portable-20261105.log`.
- `creative/application/media-service.test.ts`, `creative/infrastructure/creative-asset.test.ts`, `brand/presentation/http-route.test.ts`: 32 passed. Log `/tmp/mvp-media-backend-contract-20261105.log`.

Native PostgreSQL: preflight verified database `backend_reschedule`, current/session role `backend_test`, server address `127.0.0.1`, port `55484`, version `170011`.

- `brand/infrastructure/drizzle-brand-media-repository.test.ts`: **6 passed** (one schema metadata case + five native persistence cases). Real Brand repository/transactions/random schema; synthetic transactional `test_creative_assets` adapter and synthetic preview URL, not actual Creative integration. Cases cover persist/order/classification/detach; foreign workspace denial; full pronunciation replay before readiness/newer reference preservation; workspace/revision-bound Brand pages; bounded page/preview work. Log `/tmp/mvp-media-backend-native-brand-20261105.log`.
- `creative/infrastructure/creative-asset.postgres.integration.test.ts`: **1 passed**, actual Creative port holds row lock through persist and concurrent revocation waits. Its intended guard accepts explicitly confirmed `TEST_DATABASE_NAME=backend_reschedule`; applies only canonical0006 in random schema. Log `/tmp/mvp-media-backend-native-creative-20261105.log`.
- `creative/infrastructure/media/pilot-storage-runtime.postgres.integration.test.ts`: **9 passed**, using unchanged loopback/test-name guard and root-authorized fresh `test_mvp_media_20261105` database on the same PG17 server. Applies required vector/pgcrypto plus complete canonical migration chain in a random schema. Real Identity, pilot ledger, locks and transactions; mocked Clerk auth and deterministic storage/probe. Covers upload/finalize with no commercial rows and committed storage meter, same-key prefix preflight, missing commercial authority denial, verified capture/revocation recovery, lease clock recheck after workspace lock wait, rollback on audit lease expiry and provider-cleanup rollback fence. Log `/tmp/mvp-media-backend-native-pilot-20261105.log`.

Post-run read-only schema inventory found zero `brand_media_test_*`, `creative_asset_test_*` or `creative_pilot_*` schemas in either allocated database; suite cleanup completed. Dedicated database/extensions remain for the root's followup scope.

Exact nine pilot native test titles:

1. pins the actual opening source and runs public upload/finalize without commercial rows
2. preflights the pilot prefix before locking existing upload evidence on same-key replay
3. does not turn missing commercial authority into a pilot grant or fallback hold
4. scans 201 real rows and rolls back unresolved opening enrollment
5. scans 10001 real rows and rolls back unresolved opening enrollment
6. recovers verified capture with fresh Identity and retains unknown-delete bytes after revocation
7. rechecks the database lease clock after a real workspace lock wait
8. rolls back terminal ledger effects when the actual database lease expires during the audit
9. rolls back exact provider cleanup when its final audit loses the lease fence

Historical `media-recovery-lease-expiry.postgres.integration.test.ts` was NOT enabled: it requires a different exact host/database/toolchain/authority artifact. No guard was weakened.

## Exact remaining proof gaps / bounded native followup

Existing tests do not jointly prove actual authenticated ready-list HTTP → actual Creative/Brand adapter attach → persisted Brand reload → private exact-version preview. The native Brand suite substitutes Creative; native Creative port suite proves one lock case; pilot suite proves upload/ledger recovery and does not implement the Brand recovery picker journey.

A focused independent native followup should use a guarded fresh test DB/random schema and actual shared Identity+Creative+Brand adapters, with deterministic auth/storage only. Seed two workspaces, member/removed member and ready/unattached assets in library/demo contexts plus staging/archived/other-context/foreign controls. Assert actual list context+ready+workspace exclusion across pages and absence of private locator/token fields; attach exact original ID/version using current revision; reread persisted links from a fresh transaction; replay the same key without duplicate link/revision/quota effects; reject stale version/archived/foreign assets without mutation; resolve current exact private preview and deny stale/foreign/removed-member preview/read/attach. Snapshot storage used/held/ledger rows before/after listing and association to prove zero additional storage mutation. Same-workspace other members should succeed per existing membership policy. This would still be controlled native evidence, not real Clerk/private storage/decoder/browser/provider acceptance.

The concurrent worker's component tests must separately establish remount→explicit browse→original selection→exact POST→saved reload with no second upload, pagination/retry/scope fencing, eligibility and ambiguous receipt behavior. This backend report does not certify those in-progress client changes.
