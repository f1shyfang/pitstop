# Identity signout diagnosis — 2026-11-05

Worktree `/Users/mf/dev/fastlane-account-contract-20261104`, HEAD `176fec39`, PR83. No tracked product/test source edited. Parent authorized exact-owned synthetic Clerk TEST diagnostics; existing setup/cleanup and dedicated DB name/OID guard reused. Two synthetic users/orgs/sessions were cleaned by standard teardown.

## Result

**The observed status200 is the final sign-in HTML response after unauthenticated middleware redirects, not a successful identity API read after failed signout. Clerk signout completed successfully.** The current API transport contract is still wrong: unauthenticated identity requests must return401 JSON rather than redirect307.

## Falsifiable hypotheses and observed evidence

1. Early local clear causes navigation/unmount that cancels Clerk signout. Prediction: signOut rejects/never completes, or navigation precedes provider completion and auth cookies persist. Disproved for this repro: provider resolved396ms after start, session/user absent and client sessionCount0; public navigation followed428ms later; both __session and instance-suffixed __session cookies removed. Source clear does unmount Settings, but shell renders sign-in guidance and has no redirect; root ClerkProvider stays mounted.
2. Clerk rejects and catch-refresh restores tenant. Prediction: captured signOut rejection followed bootstrap/ready. Not observed: provider resolves successfully. Independently source-proven contract defect described below.
3. Another active browser session/cookie authenticates API. Prediction: active Clerk session remains or isolated empty context differs. Disproved: before sessionCount1, after0; empty context produces same final200.
4. Navigation assertion observes redirect target. Prediction: redirected request chain ends at sign-in HTML200, while original API response is307. Confirmed: new empty context chain was `/api/identity/me`307 -> `/v1/client/handshake`307 -> `/api/identity/me`307 -> `/api/identity/me`307 -> `/sign-in`200. Final path `/sign-in`, content-type `text/html; charset=utf-8`. Independent request with `Accept: application/json` and redirects disabled returned307 with Location pathname `/sign-in`.

## Code and approved contract

- `apps/web/src/proxy.ts:6-8`: calls `auth.protect()` for every nonpublic, nonservice route, including `/api/identity/me`, before handler executes.
- `apps/web/src/app/api/identity/me/route.ts`: actual GET handler calls `requireActor`; `apps/web/src/lib/auth/actor.ts:14-17` correctly raises UNAUTHENTICATED when subject/session missing. Middleware prevents this handler from producing its JSON401.
- `.slowlane/e2e-tools/tests/identity.spec.mjs:236-240`: UI signs out, waits `/`, then `page.goto('/api/identity/me')` follows redirects and asserts final status401. Must also assert final path/content-type/error envelope or use redirect-disabled request so sign-in HTML cannot masquerade as identity data.
- Approved `docs/slowlane/feature-planning/identity/prd.md:19` R2: immediate local clear, await provider, visible failure; `:25` R5 requires stale work discard.
- Approved technical-spec.md:130: failure must show safe reauth/retry and **never automatically restore old tenant content**.

## Minimal fix recommendation

1. Preserve immediate local clear and real awaited Clerk signout. Do not add backend session revocation or reorder clear after await: this repro gives no cause.
2. Give API routes deliberate unauthenticated401 JSON behavior in middleware (or let protected API handlers reach their existing requireActor/route envelope). Before blanket API bypass, audit explicit guard coverage because some routes may rely on middleware. Smallest scope could cover identity routes while applying matching tests, but root should choose consistent cross-domain API boundary behavior.
3. Write regression before fix at middleware/real browser seam: unauthenticated direct identity read and post-UI-signout same-context read return401, original URL remains API path, JSON envelope.error.code=UNAUTHENTICATED, no redirect and no actor. Include empty context baseline so fixture/session hypotheses are distinguishable. Then rerun original lifecycle test unchanged401 oracle.
4. Separately fix source-proven provider rejection recovery: settings.tsx:200 and shell app.tsx:104 call `identity.refresh()` automatically. Clear synchronously changes status/generation and unmounts Settings; its local error setter cannot render afterward. Persist signout state/error at mounted shell/provider boundary, keep tenant cleared on failure, offer explicit safe retry/reauth and reject stale work. Meaningful regression must mount actual shell+provider and reject deferred provider signOut after clear, checking visible error and no automatic bootstrap/tenant restoration. Existing shallow settings mocks preserve mount and wrongly require refresh.

## Sanitized artifacts

- `.slowlane/e2e-tools/.private/signout-diagnostic.log`: timestamps, provider start/resolve booleans/session counts, cookie name/domain/path/expiration metadata only; no cookie/token/password/secret values. Standard teardown confirms exact-owned synthetic resource cleanup.
- `.private/app-signout-diagnostic.log`: runner output.
- Temporary `.private/signout-diagnostic.config.mjs` / `.spec.mjs`: harness-only diagnostic; remove when root no longer needs reproduction. No tracked mutations.
- Empty context redirect-chain probe was run using installed Playwright directly against the same guarded local app; only paths/status/content-type/Location pathname printed.

No provider session-end network event matched the narrow path filter; successful Clerk completion and absent sessions/cookies establish client signout, while redirect-chain reproduction from a wholly empty context independently establishes the API response root cause. No claim about backend revocation internals is necessary.
