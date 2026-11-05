# W01 explicit middleware authentication routes

Frozen candidate in `/Users/mf/dev/fastlane-grant-recovery-20261105` after root merge `3a7699e5`. Only `apps/web/src/proxy.ts` and `proxy.test.ts` changed. No browser, app, authentication, provider, database, environment-secret reads, or network effects were performed.

## Evidence and scope
Run09 remains FAIL. Its retained revocation probe established loaded Clerk with no user/session, visible email input, and foreign-origin route. The final URL was not retained; hosted-sign-in remains a source-grounded explanation, not a retrospective identification of that URL. See `/tmp/mvp-w01-run09-signin-routing-diagnosis-20261105.md` for installed SDK call-chain evidence.

The existing component-level ClerkProvider local routes do not configure middleware. The middleware factory previously received no options. Installed backend `createRedirect` falls back to its hosted account route when no local destination is supplied. A pure test resolves the backend through the installed Next SDK dependency and uses a synthetic publishable key to compare default versus explicit local route construction. It invokes only the URL builder, never authentication or HTTP.

## Minimal change
Pass `signInUrl: "/sign-in"` and `signUpUrl: "/sign-up"` directly to the existing `clerkMiddleware(handleProxyRequest, options)` factory. Current invitation acceptance public exemption, API JSON 401/cache behavior, protected-page `auth.protect()`, service exclusions and matcher are unchanged. No helper foreign-origin acceptance was relaxed.

## Red/green verification
- `/tmp/mvp-w01-proxy-local-route-red-20261105.log`: factory-options regression failed on original code; 30 other tests passed, including the actual installed redirect-builder comparison.
- `/tmp/mvp-w01-proxy-local-route-green-20261105.log`: focused proxy suite 31/31 PASS after minimal change.
- Full web `tsc --noEmit --incremental false`: PASS (exit 0).
- Focused Biome check/format: PASS; `git diff --check`: PASS.
- No live revocation or handshake chain was rerun. A fresh authorized browser run is still needed to prove real eventual local navigation under revocation; the pure test is not that evidence.

## Frozen SHA256
- `apps/web/src/proxy.ts`: `7b2e23a204bd0be639cd00082cf4f34366a517e56cb05eae241701c2f525e123`
- `apps/web/src/proxy.test.ts`: `2443562daf0d99e22fe4023c38de9edf984ef1c0ec3a9a89b7a0c7d2855c06da`

No commit or push. Unrelated preexisting `__pycache__` left untouched. Native execution test remains separately leased to the reviewer and was not changed.
