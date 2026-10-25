# Isolated signed-in E2E harness

Status: PREPARED. The private Playwright toolchain and real Clerk TEST authentication setup are verified. Signed-in invitation acceptance and member authorization/revocation journeys are now specified against the pinned Identity implementation, but remain unexecuted until root integrates that implementation and starts the owned local app. A passing setup/auth check is provider setup evidence only; it does not count as an app or backend E2E pass.

## Environment and isolation

The runner reads Clerk settings from `apps/web/.env.local` and accepts only `pk_test_*` and `sk_test_*` keys. It creates uniquely named synthetic users with verified `+clerk_test@example.com` addresses and random passwords. Clerk's documented test-address mode sends no verification email and accepts fixed code `424242`; the sign-in helper enters that code only when the exact verification-code field appears and only for these guarded synthetic addresses ([Clerk test emails and phones](https://clerk.com/docs/guides/development/testing/test-emails-and-phones)). Each user also receives one uniquely named Clerk TEST organization created with `createdBy` set to that synthetic user's ID. Clerk documents that the creator becomes an organization admin ([create an organization](https://clerk.com/docs/reference/backend/organization/create-organization)), satisfying the instance's required choose-organization task without changing instance settings or choosing the suggested `IANA` organization. The manifest records each exact organization ID and owner before session creation; when the task screen appears, browser automation selects only that user's unique recorded organization name. No email is sent. Browser coverage uses fresh headless Chromium contexts and Clerk's `@clerk/testing` Playwright token helper; it never attaches to a personal browser profile. User IDs, passwords, session IDs, organization IDs and short-lived session tokens stay in process memory or `.slowlane/e2e-tools/.private/`, which is ignored and mode-restricted. Teardown deletes only recorded organizations whose recorded owner matches the synthetic user ID, then revokes that user's sessions and deletes that user. A 404 counts as already cleaned; other failures keep the affected manifest record for retry. Confirmed deletions are removed atomically from the private manifest so teardown can safely retry after a partial failure.

Database operations must use the verified native test database `test_slowlane_backend_20261025` on `localhost`, never either database URL from `.env.local`. Start the web app through the private wrapper, which explicitly sets both `DATABASE_URL` and `DATABASE_URL_UNPOOLED` to `postgresql://mf@localhost:5432/test_slowlane_backend_20261025` and `APP_ORIGIN=http://127.0.0.1:3200` before Next.js starts. After Next reports ready, the wrapper writes an ignored mode-restricted attestation containing only the loopback origin, test database name, port and live wrapper PID. The Playwright config rejects non-loopback overrides and verifies the PID still belongs to this exact runner script before any app journey. Its `clerk-setup`-only config can run without starting the app. This is the disposable E2E database; workspace lifecycle tests add records, so reset it from its baseline before a repeat run if a clean dataset is required. Do not point the wrapper at another database.

Each owned runner start generates a random 256-bit invitation signing key and a random key ID, writes them to ignored `.private/invitation-signing-key-<runner-pid>.json` with mode `0600`, and passes only that key ring to its Next.js child as `INVITATION_SIGNING_KEYS` and `INVITATION_ACTIVE_KEY_ID`. It also forces `INVITATION_DELIVERY=disabled` and `CLERK_WORKSPACE_INVITES_VERIFIED=false` in the child environment, overriding inherited local settings so Clerk's `notify: true` transport cannot be enabled for this journey. Runner exit removes its key file. The invitation helper checks the same local origin/database attestation and live runner PID before connecting to the fixed native test database. It queries only the newly-created invitation's `id`, `key_id` and `nonce`, scoped by invitation ID, workspace ID, creator, synthetic email and pending state, then reconstructs the signed token in memory. The token is sent only in the same-origin acceptance request body. It is not printed, placed in a URL, stored in a manifest, or included in a report. The API reports `deliveryStatus: unavailable`; the delivery runner is never invoked and no external email is sent.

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

`npm run auth:check` creates one synthetic test user, creates a session, mints a short-lived JWT, then revokes/deletes that user's test data. The Playwright `clerk-setup` project calls Clerk's testing-token setup, creates two isolated users and a separately owned organization for each before session creation, then global teardown removes only those recorded users, sessions and organizations. `npm run test:setup` runs this provider setup with a dedicated config that has no app origin and requires no app startup. `npm run attestation:check` starts a harmless live process using the same absolute launcher argv and proves the ownership guard accepts it while rejecting an unrelated process. The full suite is serial and has no retries. Playwright traces and screenshots are disabled so failures cannot retain sign-in passwords, cookies or auth requests.

## App journeys and contract

The first lifecycle journey signs in as a fresh owner and creates the initial workspace through `/settings/workspaces`: it clicks the exact `New workspace` control, fills the `Name` textbox and submits `Create workspace`. It verifies the selected workspace in the UI and independently confirms the owner's role and workspace name from `GET /api/identity/workspaces`. This exercises the no-workspace bootstrap UI before the API lifecycle checks; it does not seed membership or create that initial workspace directly through an API call.

After that UI bootstrap, the lifecycle checks use the approved Identity routes:

- `POST /api/identity/bootstrap` with `{}`.
- `POST /api/identity/workspaces` with a unique `operationId`.
- `GET /api/identity/workspaces/:wid` and `PATCH /api/identity/workspaces/:wid` with the returned version.
- `PATCH /api/identity/me/preferences` with the bootstrap preference version to select a workspace.
- `GET` and `PATCH /api/identity/workspaces/:wid/preferences` to change the language to French, then verify it through a separate GET both before and after page reload.
- A second signed-in synthetic actor attempts `GET` and `PATCH` on the owner's workspace; both must return 404.
- The owner uses the app's Sign out control; the same browser context must then receive 401 from `GET /api/identity/me`.

The session on each journey is established by filling the Clerk SignIn UI as a synthetic user. If Clerk presents its new-device verification step, the helper waits up to 25 seconds for either sign-in completion, the exact verification-code field, or the exact option for the user's recorded synthetic organization. It then enters the documented test code `424242` only for a `+clerk_test` address; if choose-organization is required, it selects only the unique organization owned by that synthetic user. Setup also independently validates Backend API session creation and JWT minting. The session tokens are never printed or reused as browser cookies. Mutations use `fetch()` from the signed-in page so the browser supplies its normal same-origin `Origin` and Fetch Metadata headers; the harness does not forge or bypass the origin guard.

The member journey creates a workspace and invitation through the signed-in owner's real same-origin API calls. It reconstructs the token only for that invitation from the scoped local database read described above. The second verified synthetic actor accepts through `POST /api/identity/invitations/accept`, reads the workspace as role `member`, and receives 403 `FORBIDDEN` when trying owner rename or ownership transfer. The owner then deletes that member through `DELETE /api/identity/workspaces/:wid/members/:userId`; subsequent workspace read and rename both receive 404. The removed member then navigates to `/settings/workspaces` and must see the `No workspaces` heading and `New workspace` control, verifying the zero-membership recovery path without creating or seeding another workspace. The pinned implementation has no arbitrary role-edit endpoint: roles derive from membership plus the workspace owner pointer, so attempted ownership transfer is the role escalation check. Membership revocation is exercised through the actual owner removal route, not direct database seeding.

The runner expects the app at `http://127.0.0.1:3200`, sign-in at `/sign-in`, accessible email/password/Continue controls from Clerk, an accessible Sign out button, and the API routes above. If integration chooses different accessible names while preserving the approved behavior, update only the selectors after checking the rendered app. It requires the approved implementation's exact `APP_ORIGIN` guard to accept the local origin.

## Verification recorded

- `npm install` in this private directory: passed, 24 packages installed, 0 reported vulnerabilities; dependencies are owned here and are not symlinked from the monorepo.
- `npx playwright install chromium`: passed.
- `npm run auth:check`: 1 setup check passed; synthetic test user, active session and short-lived token verified, then own user and session cleaned up.
- `npm run test:setup`: 1 Playwright test passed; Clerk testing token setup and two-user fixture setup verified, then both own users/sessions cleaned up.
- `npm run attestation:check`: 1 local ownership probe passed; the absolute runner argv was accepted and an unrelated live process was rejected, with no app or provider activity.
- Suite source contains 1 isolated auth setup test and 3 identity journeys. Full-suite listing/execution requires the active runner attestation and was not attempted without the integrated local app.
- Identity browser journeys, including invitation acceptance and revocation: not run. They require the integrated app, implemented API routes and UI controls; no fixture UI is treated as backend success.

Implementation assumptions pinned to Identity commit `667890b`: the Workspaces screen exposes the exact controls used to create and select the first workspace; invitation creation accepts `{email}` and returns `{invitation, outcome}`; acceptance accepts `{token}` and returns `{workspaceId,outcome,membershipActive}`; verified Clerk addresses must match the normalized invitation email; workspace and transfer reads use the returned workspace version; member list exposes the internal `userId`; owner removal is `DELETE` with `{}`; inaccessible workspace reads after removal return 404; and owner-only mutations attempted by an active member return 403 `FORBIDDEN`. Token signing uses `INVITATION_SIGNING_KEYS` plus `INVITATION_ACTIVE_KEY_ID`. Creation reports `deliveryStatus: unavailable` unless all three Clerk delivery settings are enabled; the runner explicitly forces delivery disabled and verified invitations false. The attempt record is not delivered because this journey does not execute the identity invitation job runner.
