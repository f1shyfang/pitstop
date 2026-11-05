# W01 run01 signup-entry diagnosis — 2026-11-05

Read-only inspection; no source edit, browser attachment, Clerk/API call, DB query or lifecycle/process action. Root owns the still-running isolated app. Failed run remains FAIL.

## Established failure

Retained result reports failedStage `signup-A`, local code `SIGNUP_ENTRY`, zero requests, zero authEffects and no passed stages. The source sequence is: read-only exact generated-email absence check → durable intent ledger barrier → testing-token setup → owned landing navigation → click exact `Get started` link → **immediate synchronous** `page.url()` pathname.startsWith('/sign-up') assertion. There is no bounded wait for the client-side route transition or SignUp form between click and assertion.

Actual landing `apps/web/src/app/page.tsx:18` uses Next Link to `/sign-up` with the existing redirect query. Actual `apps/web/src/app/sign-up/[[...sign-up]]/page.tsx` renders Clerk `<SignUp/>` behind Suspense fallback null. The public proxy permits that route. No source destination mismatch is established. A click completion is not a resolved destination-widget observation, and the following email-field `isVisible()` is also an immediate probe that could fail during widget loading even after the URL changes.

Sanitized Next log inspection found four completed GET `/` responses200, no completed sign-up response, and no Error/404/500 marker. This does NOT prove no sign-up request was initiated: the browser closed immediately after the assertion. The result retains no observed pathname/transition history, destination response status, href classification, or widget readiness snapshot. Therefore exact runtime cause remains **unresolved**; asynchronous navigation observation race is the concrete source defect consistent with evidence, not a proven successful signup route hidden behind a bad assertion. Do not fix by relaxing the destination requirement or bypassing the landing link.

## Pre-effect and cleanup evidence

Exclusive private fixture file exists. Both declared actor records have NULL userId/actorId/organizationId, zero sessions, no signupAttemptId. Durable authEffects and mutation requests are empty. Source gate fires before any form fill and before the pending `ui-signup` record/Continue submission. B creation and organization/revocation operations occur much later. Thus no helper-authorized user/org/session-create mutation was reached, and no recorded external/app mutation exists. The generated email absence lookup was read-only; testing-token setup and auth/frontend navigation are still genuine auth-boundary preparation, not proof that no network traffic occurred.

The recorded initial isolated DB snapshot has zero actors and all enumerated Identity/Pilot workspace counts0. It is pre-navigation evidence, not final stopped-state evidence. Observer startup succeeded with two owned page targets, no unsupported targets; both targets ultimately closed. Seven observer-loss reasons are consistent with the source's finally closing contexts/browser after the original entry failure and cannot diagnose the earlier URL gate. Their timestamps are not recorded, so do not independently assign causal ordering beyond actual source flow. Clerk/local cleanup remained quarantined/preserved; do not rewrite it as passed.

Root can use empty exact intent/fixture ledgers plus its own controlled-stop/readback for manual reconciliation. No owned external IDs exist to delete; do not search/adopt/delete unrelated users or infer an exact fixture from an email match. This report authorizes no cleanup and performs none.

## Smallest safe reviewed amendment

Keep actual landing click. Before click, record only whether its resolved href has the expected owned origin and exact `/sign-up` path (never retain href/query/full URL). After click, boundedly wait for same-origin exact `/sign-up` or `/sign-up/…` route and then visible exact signup email input. Require positive loaded widget state before optional field/unsupported requirement inspection; do not equate route alone with widget readiness. Never navigate directly as a fallback or resubmit an uncertain signup.

Retain a small sanitized entry probe on failure: ownedOrigin boolean; pathname class from a closed set `landing/sign-up/sign-in/other`; documentReadyState from a closed enum; ClerkPresent and ClerkLoaded booleans; visible expected email/Continue booleans; expected-link-target boolean; and observed same-origin signup document response status if actually received. No DOM text, URL query, email, values, token, arbitrary error or response body. A bounded callback/poll may sample these booleans; all waits must settle/ be observed before cleanup. Emit a distinct closed local code for route timeout versus widget timeout. No new screenshot of unowned content or raw page dump needed.

Pure regression can demonstrate delayed route/widget states are awaited and missing/wrong-origin/wrong-path states still fail, without a browser or provider. Independent review is required before another real run. The existing pending ledger must still be durable before Continue, and unknown auth effects remain quarantined.
