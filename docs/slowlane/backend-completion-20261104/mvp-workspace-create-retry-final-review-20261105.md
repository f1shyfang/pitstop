# Workspace create retry independent implementation review — 2026-11-05

**Current verdict: PASS at f9f33e7e18504ddc19df721c9f9514cfaac61ae8. Prior P2 resolved; corrective delta and verification are recorded below.**

**Original verdict at ce973e9: NEEDS WORK — one confirmed P2 cancellation/actor-change lockout.** The same-intent response-loss fix and provider-transition key retention otherwise match the bounded plan. No backend/native/Clerk/browser acceptance is claimed.

Reviewed clean checkout `/Users/mf/dev/fastlane-backend-next-20261104`, branch `MichaelF/backend-workspace-create-retry-20261105`, commit `ce973e925156706192ce01ed6cbe3f9215e94e2e`, parent `2bc2c0b6`. Scope is only `apps/web/src/modules/identity/client/settings.tsx` and `settings.test.tsx`. Read approved plan review/binding constraints, author verification and red output; traced actual WorkspaceProvider/current/refresh/selectWorkspace and apiFetch behavior. No source edits, DB/provider/browser operations or external writes; only this report written.

## Confirmed finding

### P2: a cancelled or replaced actor's unresolved request keeps the new form locked

`settings.tsx:361` rejects every create while `activeCreateAttempt.current` is non-null. The ref and `creatingBusy` are set at `:377–392` and cleared only by the old asynchronous handler's `finally` (`:465–469`). Cancel (`:593–598`), a changed normalized name (`:577–584`) and signed-out effect (`:247–249`) invalidate only `pendingCreateIntent`; none detaches the old active attempt or clears its busy projection. The submit button remains disabled through `creatingBusy` (`:590`). A different ready actor is checked only after the unconditional active-attempt return.

Reachable sequence: start create; transport remains pending; Cancel; New workspace; type a genuinely new intent. New form has a disabled Create button and manual form submission would still return at361. Similarly actor B becoming ready while actor A's create remains unresolved cannot submit B's independent intent. `apiFetch` has no timeout or create AbortController, so this lasts until the obsolete request settles or the component remounts. This is especially relevant to uncertain/hung response recovery. Invalidation correctly blocks the old completion's success side effects, but does not release the obsolete attempt's ownership of current UI busy state.

Validated by tracing every assignment to both refs/state and all cancel/edit/actor transitions. The tests do not cover the approved stale-settle-after-new-attempt requirement: the actor test resolves A's response at `settings.test.tsx:610–618` before B submits at628; the edit/cancel test resolves each old response before submitting the subsequent intent (`:667–684`,`:686–700`). Thus10 green tests do not contradict this lockout. No runtime reproduction test was added during this read-only review.

Fix direction: scope active/busy ownership to the current actor/form intent. When an intent is explicitly cancelled/replaced or a genuinely different actor/signout takes over, detach/invalidate the obsolete attempt and release its current busy state. Keep duplicate-submit exclusion for the **same** active intent, preserve pending UUID through transient own-refresh actor-null states, and ensure the old handler's later success/error/finally cannot clear/select/notify/unlock a newer attempt. Optional local request cancellation must not be treated as proof the server rolled back. Add real component tests that leave A's request unresolved, submit a new explicit intent or actor B's intent first, then settle A and assert the new request/key/form/busy/selection state is untouched.

## Verified sound behavior

- Pending UUID is actor + trimmed NFC name scoped, separate from attempt generation. Unchanged explicit retries reuse it; equivalent Unicode spelling preserves normalized payload/key. Changed name/cancel rotates it, completed flow clears it, a new actor cannot reuse its key once allowed to submit.
- Actual provider refresh publishes actor-null/loading then ready or error, resolves its caught network error, and advances two generations. Current code retains pending intent through those transitions and uses a ready/current actor/generation fence before initiating refresh or selection.
- Actual failed selection advances once, launches background refresh (another generation/loading actor-null), then rejects. The new component test models this shape and subsequent error/recovery; pending key survives and later retry selects the original result. This is more meaningful than a rejected refresh mock with unchanged ready state.
- External generation change before a POST response suppresses refresh/selection/notification. Edited/cancelled old responses are also prevented from initiating these side effects through pending-object identity.
- New dedicated creatingBusy avoids the unrelated detail effect resetting create busy during its own provider refresh; the active ref prevents same-intent repeated submit through stale render state. The finding above is the over-broad retention of that guard after intent ownership changes.
- No storage/policy/auth/public API/backend changes, automatic resubmit, reload/cross-tab guarantee or fabricated native grant evidence. Existing five account/rename/detail tests remain unchanged except shared fetch test harness additions.

## Evidence and verification

Author red artifact `/tmp/mvp-workspace-create-retry-red-20261105.log` shows the actual component controls produced two different POST UUIDs and two modeled durable creations on baseline. Current test checks actual request bodies against an actor/operation map and converges on one modeled workspace for repeated unchanged intent, including refresh failure/recovery. That is useful UI contract evidence, explicitly not real database or Clerk/browser proof.

Independent command from apps/web with Node24:

`PATH=/opt/homebrew/opt/node@24/bin:$PATH ./node_modules/.bin/vitest run src/modules/identity/client/settings.test.tsx --maxWorkers=1`

Result: **1 file,10 tests passed**,1.05s. Meaningful controls/body/provider-shape assertions reviewed; no mocks of successful backend grant ports.

Independent repository-root command:

`PATH=/opt/homebrew/opt/node@24/bin:$PATH ./node_modules/.bin/biome check apps/web/src/modules/identity/client/settings.tsx apps/web/src/modules/identity/client/settings.test.tsx`

Result: **2 files passed, no fixes**. An initial apps/web-local binary path did not exist; corrected to the installed repository-root binary without installation or source change. `git diff --check` passed; worktree remains clean at reviewed commit. Author typecheck pass was read, not independently rerun; no generated files changed here.

Root retains corrective implementation allocation, fresh review, integration with separate atomic-grant PR96, current-head CI and browser/native gates. The confirmed lockout should be fixed before merging this retry patch. Other deferred MVP features remain outside scope.


## Corrective delta re-review — f9f33e7e18504ddc19df721c9f9514cfaac61ae8

**Verdict: PASS for bounded client retry implementation. No confirmed finding remains in this scope.** Root retains integration, current-head CI and real browser/native acceptance.

Read exact ce973e9→f9f33e7 diff, updated author verification and `/tmp/mvp-workspace-create-retry-lockout-red-20261105.log`. The retained red artifact demonstrates both previously missed cases fail before correction: replacement intent and replacement actor each emit only one POST while the obsolete attempt keeps submit disabled. Source changes remain confined to settings.tsx/tests.

`activeCreateAttempt` now records actor and pending-intent identity. Explicit cancellation or non-equivalent normalized name edit detaches its UI ownership and clears creatingBusy. Signed-out state does the same; a different actual ready actor abandons the previous attempt, including a synchronous handler check before the duplicate-submit guard. Transient own-refresh loading/error with actor null does not detach the attempt or discard the pending key. Equivalent normalized name edits do not rotate or unlock it. Unchanged same-actor active intent still cannot submit concurrently, and an unchanged retry after transport failure retains its operation UUID.

Late old success/error requires both attempt identity and pending object to remain current before any refresh/select/notification/error action. Its finally additionally compares active attempt object identity, so a newly started replacement remains busy even when the obsolete network request settles. The old request is deliberately neither aborted nor assumed rolled back. This is consistent with the accepted distinction between an explicit new intent and retry of the original intent.

Both added tests start POST B while POST A remains unresolved, assert a distinct key, then resolve A and verify no refresh/selection/notification and that B's submit remains disabled. Existing provider-shaped refresh/selection failure and durable-map retry tests continue passing. This directly closes the previous test blind spot and P2 finding.

Independent verification at exact clean reviewed HEAD, Node24, existing dependencies:

- From apps/web: `PATH=/opt/homebrew/opt/node@24/bin:$PATH ./node_modules/.bin/vitest run src/modules/identity/client/settings.test.tsx --maxWorkers=1` — **1 file,12 tests passed**,779ms.
- From repository root: `PATH=/opt/homebrew/opt/node@24/bin:$PATH ./node_modules/.bin/biome check apps/web/src/modules/identity/client/settings.tsx apps/web/src/modules/identity/client/settings.test.tsx` — **2 files passed, no fixes**.
- `git diff --check` passed; `git status --short` empty. Author's updated typecheck pass was read, not independently rerun.

No broader unrelated suites, source edits, transport/provider/browser calls or DB mutations. Controlled component transport and durable map remain UI/request-contract evidence only, not native Postgres, real Clerk, or actual browser response-loss proof. No reload/remount/cross-tab contract was added. Earlier report sections are preserved as review history, superseded by this current delta verdict.
