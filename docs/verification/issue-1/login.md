# Clerk sign-in and actor bootstrap

This local Chromium run covers Identity-I1 and Identity-I2 in #1 for [#363](https://github.com/f1shyfang/pitstop/issues/363). It used [cacbd91a](https://github.com/f1shyfang/pitstop/commit/cacbd91aa05e424d775c2612507056ab22fd574e) on 28 December 2026.

## Access for the next browser checks

Use the [isolated launcher and Doctor](../../../.cursor/skills/verify-slowlane/SKILL.md) from a fresh isolated source copy. Supply only the matching development Clerk publishable and secret test keys through the launch environment. The machine needs access to Clerk's development frontend and Backend API, permission to provision and remove disposable test identities and their organizations, and the local loopback origin. Do not reuse a signed-in browser or another run's workspace.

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

## Codex Cloud rerun and capture index

The Cloud rerun used [PR #452 head `2b0b16c`](https://github.com/f1shyfang/pitstop/commit/2b0b16c2ce6a2dcbefd63194825522c5118bd197). Doctor verified the pinned source, the owned loopback listener, 52 journaled migrations, and an empty workspace set. This Cloud run used Chromium 156.0.8078.79. The subsequent anonymous probe also verified zero actor rows. The test used the designated Clerk development tenant and the configured Cloud HTTP proxy for Next.js and Chromium, with loopback kept local. Clerk Organizations was disabled on this tenant. Each attempt deleted its disposable test user before removing the owned app and PostgreSQL cluster.

For a Cloud rerun, supply the matching development publishable key and server test key through the existing runtime bindings. Preserve the inherited proxy and CA settings for Clerk traffic in both Next.js and Playwright. Use a clean browser context and a new disposable PostgreSQL instance. The supported Clerk SDK and the development frontend were reachable with these settings. The Python default HTTP client previously returned Cloudflare 1010, and direct connections without the proxy failed.

| Capture pair | User action and independent observation |
| --- | --- |
| `01-anonymous-home-redirect.png` and `.aria.yml` | Opening Home redirected to a usable sign-in form. The workspace API returned 401 `UNAUTHENTICATED` without data and PostgreSQL still had zero actors. |
| `02-first-sign-in.png` and `.aria.yml` | Real Clerk form sign-in reached empty Home. The app's own bootstrap POST returned 200, with an actor and no workspace selection. |
| `03-owner-workspace-restored.png` and `.aria.yml` | Creating a workspace in Settings persisted the selection. The first session reopened Home and recovered the same actor and selected owner workspace. |
| `04-returning-actor.png` and `.aria.yml` | A distinct Clerk session reopened that workspace. The Clerk SDK verified both subjects and their active sessions. Read-only SQL matched the sole stored actor to the verified subject and the persisted selection. |
| `05-expired-token-401.png` and `.aria.yml` | The same real bearer token returned 200 while fresh and 401 `UNAUTHENTICATED` without data after its signed expiry. The browser snapshot captures the actual expired-token API response. The actor and preference version were unchanged. |
| `06-original-session-reopened.png` and `.aria.yml` | Reloading Home in the original authenticated browser produced a fresh 200 bootstrap and recovered the same stored actor and workspace. |

The review bundle contains the six screenshots, six ARIA snapshots, a redacted result, and a file manifest. It is retained in the Codex task alongside this PR. The raw captures and diagnostic logs are stored separately outside Git. The review images mask form fields and identity values, and the expired-token response is shown with its request ID redacted. Identifiers and tokens used in assertions were compared in memory. Review bundle SHA-256 is `402889390ab60da52d675ac44888681eb02075ea1a93570b823a6cb967bf2254`.

Cloud verification ran the focused app test, the fast gate, and the full local gate on the pinned PR head. The focused app test passed 56 of 56 and the fast checks passed. See the PR verification section for the full-gate result.

The ARIA snapshots include these review landmarks.

- Anonymous Home reached a sign-in heading and an Email address textbox.
- First sign-in showed the Create a workspace link.
- Restored, returning, and reopened Home showed the Home heading and the Identity verification workspace button.
- The expired request rendered the `UNAUTHENTICATED` response and its sign-in instruction.

The first pinned-source attempt stopped at application compilation because the archived workspace packages needed links to their installed dependencies. The retry used the same source revision with those dependency links and a fresh disposable database.
