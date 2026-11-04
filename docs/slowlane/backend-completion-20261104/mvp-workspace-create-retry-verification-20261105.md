# Workspace create retry verification — 2026-11-05

## Source and ownership

- Checkout: `/Users/mf/dev/fastlane-backend-next-20261104`
- Branch: `MichaelF/backend-workspace-create-retry-20261105`
- Baseline: `2bc2c0b6b5d36aa9100d8a220e00b05fd64f34c2`
- Commit: `ce973e925156706192ce01ed6cbe3f9215e94e2e` (`Fix workspace create retry idempotency`)
- Owned source files only: `apps/web/src/modules/identity/client/settings.tsx` and its focused `settings.test.tsx`.
- Commit hooks ran Biome on both staged files. The checkout is clean after verification; nothing was pushed.

## Red reproduction before the handler change

I added and ran the component test against baseline source before changing `settings.tsx`. It used the actual create form/button and captured the actual `POST /api/identity/workspaces` bodies. Its durable actor/operation map committed the first request, then the mock transport rejected it to represent a response lost after commit. A second deliberate submit of the unchanged form produced a different operation UUID and a second modeled durable workspace.

- Preserved failing output: `/tmp/mvp-workspace-create-retry-red-20261105.log`
- Red result: `settings.test.tsx` had 5 passing existing tests and the new retry test failed; diff showed `created-1` and `created-2` and distinct operation UUIDs.
- This is a modeled durable actor/operation replay test using an in-memory map. It is not proof of native database persistence, a real lost browser response, or Clerk behavior.

## Change

The create intent now keeps its operation UUID by actor ID and `name.trim().normalize("NFC")`, independently of the in-flight attempt fence. An unchanged explicit retry reuses the key after request failure or after a successful POST whose provider refresh/selection did not complete. Name edits, Cancel, successful completion, sign-out, and starting under another actor invalidate or replace it. The handler accepts its own provider refresh transitions, fences stale actor/generation/form responses, and has separate create-busy state so provider refresh effects cannot unlock a concurrent submit.

Focused component cases exercise: a committed/lost response followed by same-key replay; refresh loading→error and later loading→ready recovery; selection failure with its background loading→error→ready transitions; NFC equivalent names; changed/cancelled intents and UUID rotation; actor replacement and generation change; repeated submit while pending; stale create completions; and successful form clearing/selection. No storage, automatic retry, provider contract, backend, schema, auth, entitlement, or policy changes were made.

## Green checks

Runtime observed: Node `v24.22.2`.

- `PATH=/opt/homebrew/opt/node@24/bin:$PATH pnpm --filter @repo/web exec vitest run src/modules/identity/client/settings.test.tsx` — **passed, 10 tests** (also rerun after commit hooks).
- `DATABASE_URL=postgres://postgres:postgres@localhost:5432/fastlane APP_ORIGIN=http://localhost:3000 PATH=/opt/homebrew/opt/node@24/bin:$PATH pnpm --filter @repo/web typecheck` — **passed** (`next typegen && tsc --noEmit`). The initial invocation without an environment failed because this isolated checkout has no `DATABASE_URL`; no database connection was made. Generated `apps/web/next-env.d.ts` was restored afterward.
- `PATH=/opt/homebrew/opt/node@24/bin:$PATH pnpm --filter @repo/web exec biome check src/modules/identity/client/settings.tsx src/modules/identity/client/settings.test.tsx` — **passed, no fixes**.
- `git diff --check` — **passed**.

## Limits

The test transport and durable actor/operation map are controlled test doubles. They verify request bodies, component behavior, and the expected key-replay contract, not actual Postgres replay, provider persistence, live auth, browser network loss, tab/remount persistence, or cross-tab deduplication. Root will integrate the separate atomic-grant branch and coordinate any native/browser acceptance separately.

## Independent-review lockout correction

- Review: `/tmp/mvp-workspace-create-retry-final-review-20261105.md` identified that Cancel/name replacement/actor replacement invalidated the pending intent but left the unresolved attempt as owner of the create lock.
- Red-first reproduction against `ce973e925156706192ce01ed6cbe3f9215e94e2e`: `/tmp/mvp-workspace-create-retry-lockout-red-20261105.log`. Two actual component-control tests held request A unresolved. Cancel/reopen/new intent and separately ready actor B each remained disabled and emitted no second POST (12 total tests: 10 passed, 2 failed). The DOM failure output includes the disabled replacement submit button.
- Correction: abandoning a canceled/edited intent, sign-out, or a different ready actor detaches the old UI attempt and releases its busy lock without aborting or claiming rollback of the request. A new attempt gets a fresh attempt identity and operation key as appropriate. Old completion side effects and `finally` are guarded by attempt and pending-intent identity, so they cannot select, notify, or unlock the newer attempt. Pending operation keys remain intact across this component's transient own-refresh actor-null/loading/error snapshots.
- Added tests start a replacement create before the old request settles, then settle the old request after the new attempt starts and verify it cannot clear the new busy state or trigger refresh/selection/notification. Both cancellation/reopen and actor replacement are covered through actual controls and captured POST bodies.
- Final commit: `f9f33e7e18504ddc19df721c9f9514cfaac61ae8` (`Release create lock when intent is replaced`). Local hooks ran Biome; no push.
- Post-commit focused settings suite: **12 tests passed**. Targeted Biome: **2 files passed, no fixes**. `git diff --check` passed; worktree clean.
- Typecheck passed before commit with the same non-secret local placeholder env documented above. The generated `apps/web/next-env.d.ts` was restored. This correction adds no transport cancellation, timeout, automatic retry, storage, or cross-tab/reload contract. The old transport request may still commit server-side; this UI fence does not claim rollback. Database/provider/browser limits from the earlier report still apply.
