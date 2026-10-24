# Isolated signed-in E2E harness

Status: PREPARED. The private Playwright toolchain and real Clerk TEST authentication setup are verified. Identity journeys are ready to run after the integrated app exposes the approved routes. A passing setup/auth check is provider setup evidence only; it does not count as an app or backend E2E pass.

## Environment and isolation

The runner reads Clerk settings from `apps/web/.env.local` and accepts only `pk_test_*` and `sk_test_*` keys. It creates uniquely named synthetic `@example.com` users with verified test addresses and random passwords. No email is sent. Browser coverage uses fresh headless Chromium contexts and Clerk's `@clerk/testing` Playwright token helper; it never attaches to a personal browser profile. User IDs, passwords, session IDs and short-lived session tokens stay in process memory or `.slowlane/e2e-tools/.private/`, which is ignored and mode-restricted. Teardown revokes the specific synthetic sessions and deletes only the manifest's synthetic users; an already absent user counts as clean. Confirmed deletions are removed atomically from the private manifest so teardown can safely retry after a partial failure.

Database operations must use the verified native test database `test_slowlane_backend_20261025` on `localhost`, never either database URL from `.env.local`. Start the web app through the private wrapper, which explicitly sets both `DATABASE_URL` and `DATABASE_URL_UNPOOLED` to `postgresql://mf@localhost:5432/test_slowlane_backend_20261025` and `APP_ORIGIN=http://127.0.0.1:3200` before Next.js starts. After Next reports ready, the wrapper writes an ignored mode-restricted attestation containing only the loopback origin, test database name, port and live wrapper PID. The Playwright config rejects non-loopback overrides and verifies the PID still belongs to this exact runner script before any app journey. Its `clerk-setup`-only config can run without starting the app. This is the disposable E2E database; workspace lifecycle tests add records, so reset it from its baseline before a repeat run if a clean dataset is required. Do not point the wrapper at another database.

## Commands

From `.slowlane/e2e-tools`:

```sh
npm install
npx playwright install chromium
npm run auth:check
npm run app:start
```

In another terminal, run the complete journey suite:

```sh
cd .slowlane/e2e-tools
npm run test
```

`npm run auth:check` creates one synthetic test user, creates a session, mints a short-lived JWT, then revokes/deletes that user's test data. The Playwright `clerk-setup` project calls Clerk's testing-token setup, creates two isolated users and sessions, then global teardown removes them. `npm run test:setup` runs this provider setup with a dedicated config that has no app origin and requires no app startup. `npm run attestation:check` starts a harmless live process using the same absolute launcher argv and proves the ownership guard accepts it while rejecting an unrelated process. The full suite is serial and has no retries. Playwright traces and screenshots are disabled so failures cannot retain sign-in passwords, cookies or auth requests.

## App journeys and contract

Tests use only routes specified by the approved Identity technical specification:

- `POST /api/identity/bootstrap` with `{}`.
- `POST /api/identity/workspaces` with a unique `operationId`.
- `GET /api/identity/workspaces/:wid` and `PATCH /api/identity/workspaces/:wid` with the returned version.
- `PATCH /api/identity/me/preferences` with the bootstrap preference version to select a workspace.
- `GET` and `PATCH /api/identity/workspaces/:wid/preferences` to change the language to French, then verify it through a separate GET both before and after page reload.
- A second signed-in synthetic actor attempts `GET` and `PATCH` on the owner's workspace; both must return 404.
- The owner uses the app's Sign out control; the same browser context must then receive 401 from `GET /api/identity/me`.

The session on each journey is established by filling the Clerk SignIn UI as a synthetic user. Setup also independently validates Backend API session creation and JWT minting. The session tokens are never printed or reused as browser cookies. Mutations use `fetch()` from the signed-in page so the browser supplies its normal same-origin `Origin` and Fetch Metadata headers; the harness does not forge or bypass the origin guard.

The runner expects the app at `http://127.0.0.1:3200`, sign-in at `/sign-in`, accessible email/password/Continue controls from Clerk, an accessible Sign out button, and the API routes above. If integration chooses different accessible names while preserving the approved behavior, update only the selectors after checking the rendered app. It requires the approved implementation's exact `APP_ORIGIN` guard to accept the local origin.

## Verification recorded

- `npm install` in this private directory: passed, 24 packages installed, 0 reported vulnerabilities; dependencies are owned here and are not symlinked from the monorepo.
- `npx playwright install chromium`: passed.
- `npm run auth:check`: 1 setup check passed; synthetic test user, active session and short-lived token verified, then own user and session cleaned up.
- `npm run test:setup`: 1 Playwright test passed; Clerk testing token setup and two-user fixture setup verified, then both own users/sessions cleaned up.
- `npm run attestation:check`: 1 local ownership probe passed; the absolute runner argv was accepted and an unrelated live process was rejected, with no app or provider activity.
- Suite source contains 1 isolated auth setup test and 2 identity journeys. Full-suite listing/execution requires the active runner attestation and was not attempted without the integrated local app.
- Identity browser journeys: not run. They require the integrated app, implemented API routes and UI controls; no fixture UI is treated as backend success.

No member-invitation acceptance journey is included because retrieving a raw invitation token from owner-facing APIs is prohibited by the Identity contract, and a real email delivery path is not configured. The present isolation check exercises separate authenticated actors against another actor's workspace. Member-role behavior still needs integrated authenticated acceptance coverage using a safe test-only token handoff if the reviewed implementation exposes one.
