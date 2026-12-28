# Clerk sign-in and actor bootstrap

This local Chromium run covers Identity-I1 and Identity-I2 in #1 for [#363](https://github.com/f1shyfang/pitstop/issues/363). It used [cacbd91a](https://github.com/f1shyfang/pitstop/commit/cacbd91aa05e424d775c2612507056ab22fd574e) on 28 December 2026.

## Access for the next browser checks

Use the [isolated launcher and Doctor](../../../.cursor/skills/verify-slowlane/SKILL.md) in a fresh worktree. Supply only the matching development Clerk publishable and secret test keys through the launch environment. The machine needs access to Clerk's development frontend and Backend API, permission to provision and remove disposable test identities and their organizations, and the local loopback origin. Do not reuse a signed-in browser or another run's workspace.

This run used Node 24.22.1, pnpm 12.14.0, PostgreSQL 17.12 with pgvector 0.8.7, Chromium 159, Playwright 1.64.1, Clerk Backend 2.33.8 and Clerk Testing 2.2.50. Doctor found the owned Next.js listener, all 52 journaled migrations and zero workspaces. A read-only query found no actors. Public readiness alone did not establish authentication.

The temporary driver reused the repository's development fixture lifecycle and [form sign-in helper](../../../.cursor/skills/verify-slowlane/scripts/workspace-sessions.mjs). Clerk testing tokens handled bot protection. Sign-in, session verification, application traffic and PostgreSQL persistence were real. No other provider or worker was enabled. Cloud connectivity was outside this run.

## Observations

| Action | Observed result |
| --- | --- |
| Open Home in a clean anonymous browser and read the workspace list without credentials | Home redirected to a working sign-in form. The private GET returned 401 `UNAUTHENTICATED` without a data payload. The actor table remained empty. |
| Sign in through the development form for the first time | The app's bootstrap POST returned 200 with no workspaces and no selection. Exactly one actor and one matching preference row existed. |
| Create a workspace in Settings and reload | The selector showed the new name. Bootstrap returned 200 and the sole owner workspace matched both the selection and the stored preference. |
| Sign in again in an independent browser context, then reload | Both bootstraps returned 200. The second session was distinct. Both contexts resolved to one actor and the same selected owner workspace. |
| Read `GET /api/identity/workspaces` with a fresh Clerk session token, wait past its signed expiry, then repeat with the same bearer token | The valid request returned 200 with one workspace. The expired request returned 401 `UNAUTHENTICATED` with no data. The actor, profile sync time and preference selection/version stayed unchanged. |
| Reopen Home in the original browser context | Bootstrap returned 200 in the original session. The selector and a fresh authenticated GET showed the same workspace. |

For each of the five checked bootstraps, the driver observed the app's own POST response. It verified a fresh session token for the local origin with the Clerk SDK and checked the active session against the Backend API. The token subject, session owner, browser user and disposable user matched. The sole `users` row mapped that subject to the internal ID returned in `data.actor.id` and referenced by `identity_preferences.user_id`. The verified email matched the stored mirror and the response. The driver compared values in memory and used read-only SQL against the owned database.

Eight observed bootstrap responses returned 200, including extra requests during navigation and creation. The browser recorded no page errors. The expiry control exercised a naturally expired session token. It did not change the tenant's session lifetime or revoke an account.

## Reproduction and cleanup

An initial attempt sent a lone cookie and received 401 even before expiry. That attempt could not establish an expiry result. A new isolated run confirmed both the complete browser cookies and the fresh bearer token returned 200 before using the bearer token alone for the timed comparison.

Both runs deleted their owned Clerk organization and test user before local cleanup. The launcher stopped each owned server and PostgreSQL cluster. The scratch directories were gone and the Doctor, screenshot, ARIA, action and cleanup records remained outside the repository.
