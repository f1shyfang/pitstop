# Shared workspace session freshness plan

29 October 2026. **PLAN ONLY — independent plan review and Root source GO required before implementation.** Source inspected: `4cb46155542f408f36d56b754c448fbd1013c9f1`. Root owns this shared contract. This document grants no implementation, test execution, database, native fixture, provider, deployment or runtime authority. The current Creative Custom writer/reviewer retains its six paths; none is allocated here. All included journey acceptance remains **OPEN**.

## Concrete problem

`apps/web/src/components/providers/workspace-provider.tsx:42` reads Clerk `isLoaded`, `isSignedIn` and `userId`, but omits `sessionId`. Its private `clerkSubject` snapshot, `WorkspaceFence`, visible state and `current()` comparisons therefore recognize an account change but not a same-user session replacement. With session A replaced by B while user, selected workspace and readiness remain equal, old browser work can retain the same generation and appear current. The fence currently keys only the subject (`workspace-fence.ts`); generation does not independently detect this replacement.

Creative's `modules/creative/client/workspace-client.tsx` derives its scope from status, actor, workspace and generation, and its snapshot omits session identity. Consequently the provider omission propagates to Creative's API `isCurrent()`, upload abort signal and `workspaceScopeKey`. Studio's keyed boundary at `components/fastlane/studio.tsx:156–159` cannot reset if that key stays equal. The central repair should advance the existing generation rather than require every domain to add another Clerk dependency.

There is a second central gap: `lib/client/api-fetch.ts:68–85` checks captured readiness before dispatch but checks authoritative `workspace.current()` only after success/error. A retained old request callback can dispatch with current browser cookies before a later response check rejects it. Response rejection cannot undo a request already sent. This is stale browser continuation behavior; server authorization still applies to each request.

## Exact proposed implementation ownership

After independent PLAN PASS and explicit Root GO, allocate only these four paths, relative to `apps/web/src/`:

| Path | Allowed region |
| --- | --- |
| `components/providers/workspace-provider.tsx` | Private Clerk session/readiness scope and epoch; generation advancement; bootstrap/selection and retained callback fencing; existing provider surface preserved |
| NEW `components/providers/workspace-provider.test.tsx` | Real provider with mocked Clerk and deferred local fetch; lifecycle and inherited unchanged Creative-hook checks |
| `lib/client/api-fetch.ts` | Authoritative pre-dispatch and success/error freshness checks; isolated request-scope cleanup and caller abort handling |
| `lib/client/api-fetch.test.tsx` | Deferred stale success/error/finally, retained callback denial, replacement request survival and StrictMode cases |

No Creative/Custom paths, other domain components, `workspace-fence.ts`, API routes, server authorization, schema, migration, package/lock/config or root exports are allocated. If the four-path boundary cannot support the stated behavior, return the concrete dependency to Root before editing outside it. No domain-wide UI refactor is proposed.

## Session epoch and provider behavior

Keep public `WorkspaceState`, its numeric `generation`, existing methods and hook signatures. Add actual Clerk session identity to the provider's private auth binding. Use an unambiguous private encoding of loaded/signed-in state, user and session as appropriate; do not concatenate ambiguous identifiers or expose session identifiers as API authority. `WorkspaceFence` already accepts an opaque string and can be reused without changing its implementation/API.

Signed-in readiness requires loaded Clerk state and actual user/session IDs. Loading, signed-out or missing-session state must immediately stop exposing a ready actor/workspace, before a refresh effect runs. Preserve the established public status vocabulary: loading/missing session is not ready; signed-out is signed_out. Never bootstrap a signed-in authority from a missing session ID.

Every observed auth-scope change must advance a private monotonic epoch and invalidate prior work immediately. The numeric public generation must distinguish that epoch, including A→B→A: returning to a previously seen session tuple must not restore an old ready snapshot, generation or callback authority. Do not rely solely on equality of current user/session strings. Preserve monotonic generation across workspace selection, refresh and auth transitions; consumers must continue treating it as opaque freshness, not a fixed increment count.

`current()` must consult the live epoch/binding, including when called through a retained old closure. Old refresh, clear, preference-update and selection callbacks cannot reset or modify the replacement session's state or start a bootstrap for the old binding. A callback whose captured binding is stale denies or becomes a no-op according to its existing return contract; it cannot revive authority. Bootstrap pagination and workspace preference responses validate the exact originating epoch before publishing state or starting further dependent reads. Keep existing workspace selection and account-switch behavior.

React StrictMode can replay effect setup/cleanup for the same mounted scope. Current setup must still be able to finish after replay, while work from superseded setup/epoch stays invalid. Avoid cleanup that permanently retires the current scope or shared mutable state that revives an older epoch. No new nested provider or per-domain Clerk identity reconstruction is needed.

## Shared API behavior

Before allocating/dispatching a workspace request, compare the captured request scope with authoritative `workspace.current()`: ready status, actor, selected workspace and generation must all match. A retained old callback throws `AbortError` before fetch. Preserve existing ordinary unauthenticated/no-workspace errors for genuinely current nonready contexts, existing same-origin paths, workspace substitution, request bodies and response envelopes.

Apply the same freshness decision after success and before processing an error. A late old401/403/404 must not clear or refresh the replacement session. A transport that ignores abort must not deliver an old successful response. Existing request cancellation should abort obsolete work; correctness must also hold when transport ignores that signal. Respect already-aborted caller signals and dispose linked listeners.

Request-scope controller sets remain isolated. An old request's finally removes only its own controller/listener; it cannot remove, abort or invalidate new-scope work. StrictMode's current passive-effect requests must remain usable after setup replay. Do not introduce a persistent retired flag that denies the legitimate replayed setup.

## Meaningful focused verification plan

Tests may be authored only after source GO; this plan runs none. Use mocked Clerk state and deferred local fetch, with the actual provider in the new provider test. Do not substitute a manually incremented mock generation for the central same-user-session regression.

1. Begin ready session A, retain its provider methods/API, then replace it with session B for the same user/workspace. Before B bootstrap settles, old current authority is nonready, generation changes and old work is stale. B can bootstrap and make a fresh request.
2. Hold A bootstrap pagination and workspace selection pending while B becomes ready. Resolve A success or failure afterward; it cannot publish, clear, change preferences, select a workspace or start a dependent page in B. Exercise retained old methods as well as already-started work.
3. Exercise loading, missing session ID, signed-out, same-session rerenders and A→B→A. No earlier epoch regains authority, and valid same-session rerenders do not manufacture a different auth scope.
4. Mount the unchanged Creative hooks below the actual provider. On replacement, its old API reports isCurrent=false, its old signal aborts and the existing snapshot scope key changes. This verifies inherited compatibility without editing Creative's owned tests/source.
5. Hold an old API response pending with transport ignoring abort. After replacement becomes ready, resolve old success,401,403,404 or a network failure. No old success is delivered and no old auth error clears/refreshes B.
6. Invoke a retained A request callback after replacement. Assert zero fetch calls for it, including mutation-shaped input. Fresh B requests still dispatch.
7. Complete/reject A while a B request is pending; old finally/cleanup cannot abort or remove B's request. B then resolves successfully. Preserve caller cancellation, unmount and workspace-switch behavior.
8. Run actual provider/API probes under StrictMode, including child passive effects. Replayed current setup can bootstrap/request; stale setup cannot overwrite it. Retain existing shared API lifecycle regressions.

After focused checks pass, require targeted types and independent source review of the exact pin. Browser, real Clerk session replacement and each included journey's end-to-end acceptance remain separate OPEN gates. Mocked Clerk/fetch evidence is portable lifecycle evidence, not real-session acceptance.

## Consumers and compatibility limits

The central factories are Identity's `WorkspaceProvider`/`useWorkspace` and `lib/client/api-fetch.ts:useWorkspaceApi`. Creative wraps them in `modules/creative/client/workspace-client.tsx`; its runtime consumers are `components/fastlane/{brand,studio,extras}.tsx` and `modules/creative/presentation/studio-builder.tsx`. Brand uploads also consume provider generation through `modules/brand/client/brand-workspace.tsx` and its media-upload adapter.

Direct shared workspace API consumers cover `modules/brand/client/brand-workspace.tsx`, `modules/intelligence/presentation/client.tsx`, `modules/planning/client/api.ts`, `modules/publishing/client/{calendar-client,connections-client}.tsx`, `modules/advertising/presentation/{paid-advertising-settings,meta-connection-panel}.tsx`, `modules/performance/client/api.ts`, `modules/identity/client/settings.tsx`, `modules/billing/client/ApiEntitlement.tsx` and `modules/provisioning/client/warmed-panel.tsx`. Provider consumers such as existing-account setup inherit the updated generation. Their signatures and imports remain valid; fixed numeric generation assumptions must not be introduced.

Plain `apiFetch` remains the unscoped primitive for bootstrap and separately scoped Identity work; do not silently impose workspace requirements on it. The central package prevents stale request dispatch/delivery and activates existing generation-driven UI resets. It does not guarantee that arbitrary domain catch/finally callbacks or previously displayed state are correctly guarded. Those remain flow-level review/acceptance work; no claim that all journeys are fixed follows from this package.

## Time and next decision

Estimated implementation and focused portable checks: **30–45 minutes**, plus independent source review. A complete sub30-minute package is not credible with the real-provider deferred lifecycle cases. Root must reassess duration/scope before allocating implementation, respecting the current feature's completion and the user's30-minute reassessment requirement. This plan is a reviewable next-step proposal only; it is not implementation GO or an acceptance checkpoint.

## Root reassessment and bounded Phase A

After the Custom feature completed its essential local checks, Root allocated only `lib/client/api-fetch.ts` and its existing test file as a separately reviewed 8–10-minute Phase A. GPT-6.1 Sol medium approved this subset against `4bc462d`; GPT-6 Luna high implemented `a61bfbd`, and independent source review passed. The source is integrated at `bbba562` with 84 combined portable checks, type generation, TypeScript and canonical build PASS. The [exact checkpoint](cloud-evidence/mvp-workspace-api-dispatch-checkpoint-20261029.json) qualifies the proof. The two WorkspaceProvider paths remain unallocated; actual session identity/epoch and bootstrap/selection work is still OPEN. This does not authorize or establish completion of the original full package or any real journey.

## Root Phase B reassessment — 30 October 2026

After the main reconciliation at `1ef214c`, planning and independent review ratified only the provider and new provider test. Root reported the 30–40-minute estimate before allocating separate nonoverlapping source/test writers. Source `c94b848`, tests `0d97b66`, and composition `90cc17e` passed bounded independent review. Root passed 107 regressions across ten files, lint, type generation, TypeScript and canonical build; exact pins and formatting-equivalence limits are in the [checkpoint](cloud-evidence/mvp-workspace-session-provider-checkpoint-20261030.json). Phase A, WorkspaceFence, server/SQL contracts and Creative hooks remain unchanged. Live Clerk/browser, raw Relay transport and all included journey acceptance remain OPEN. The earlier unmount grace and diagnostic attempts are retained as history.
