# Refresh repository membership fixture review

Date: 26 October 2026 UTC. Independent reviewer `/root/creative_review`, Sol medium as dispatched. **SOURCE PASS** for the single frozen test file below. This is a bounded fixture/regression source review; native acceptance awaits the hosted rerun.

Independently fetched the previous test through GitHub at `f1shyfang/fastlane-proj`, commit `6a930fa98b4c9a393b78bd06b99d2e5614397516`, Git blob `1cc4fc777300d1753de388036a36a8ca22b6649f`. Its observed SHA-256 is `2ef7765849353e94f4a5b763418138373303b03a9d0b919ad2e619d5e97ec317`, matching the previously reviewed formatted source. Compared all actual changed bytes against the frozen local file; no implementation source was edited by this reviewer.

The changes supply a real same-workspace initiating membership before the lease-fencing test enqueues work. In the revoked-oldest-job test, both actors now have valid memberships when their jobs are admitted; the revoked actor's membership is deleted after its successful enqueue. The actual candidate discovery/runner must then skip that revoked oldest row and process the eligible later row. Assertions still require one eligible extraction, the revoked row queued, the eligible row succeeded, and stale completion fencing. These fixtures now model authorized creation followed by revocation rather than creating an already-unauthorized job through the application service. No production guard or expected authorization failure is removed.

The new negative regression calls actual `BrandRefreshJobs.enqueue` without an initiating membership and expects the current specific authorized-clock failure. This proves the absent-scope path still fails before admission. Its random workspace has no existing Identity row, so it is not claimed as coverage of a different nonmember acting in an existing populated workspace; that broader tenancy/native coverage remains in the separately assigned acceptance suites. It does not mock or disable the membership query or weaken production behavior.

Read-only dependency check: `apps/web/src/modules/brand/infrastructure/refresh-jobs.ts` remains SHA-256 `0bf9ef13cb7dc9e346f07ce8d34914b4763a2ce151ccf6591a733ca8a598634f`, exactly the prior cleanup-reviewed bytes. The production enqueue clock query still requires both the exact workspace ID and initiating user ID in `identity_memberships`; no clock row throws before receipt/job admission. Production authorization has not been relaxed to make tests pass.

## Actual local checks

- `pnpm --filter @repo/web exec tsc --noEmit --pretty false`: passed, no diagnostics.
- `pnpm exec biome check apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.test.ts --reporter=json`: exit 0, 0 errors, 15 existing non-null assertion warnings; no fixes applied.
- `pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/drizzle-brand-repository.test.ts --no-file-parallelism`: **1 file skipped, 8 tests skipped**, Vitest 4.1.12, 1.04 seconds. TEST_DATABASE_URL is absent locally. This is not a native pass and does not replace rerunning the failed hosted native suite. No credentials, database destination or production connection was read or used.

## Frozen verdict boundary

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.test.ts` | `4ec86bab9879d6d44b8d34e269aa58946cb95c16e86b107cb7f9f0fa969a40be` |

Any subsequent test edit requires a new exact-byte review. No live provider, applied migration, native concurrency, browser, deployment or full-release acceptance is implied.
