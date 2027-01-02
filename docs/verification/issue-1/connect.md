# Existing-account setup and OAuth selection

Partial evidence for #422 under #1, covering Provisioning-E1, Provisioning-E2 and Publishing-P01. Tested [15e891c2](https://github.com/f1shyfang/pitstop/commit/15e891c239538d241191e8dbadada2243ed7f8e1) on 2 January 2027. #363 was closed. No approved live social test app, grant or registered origin was identified. No live social login, scope change, purchase, supplier provisioning, posting or worker dispatch took place.

## Owner journey

The [connections recipe](../../../.cursor/skills/verify-slowlane/features/publishing-connections.md) ran in isolated Next.js development copies with PostgreSQL 17.12 and pgvector. Doctor confirmed the owned listener, 52 migrations and zero workspaces at launch. The first run hit Clerk network errors. The second passed the Cloud proxy settings to Node and Playwright. An initial sign-in wait expired during navigation. The next attempt passed service authentication checks but missed the second workspace row deadline and waited for the wrong workspace's YouTube response. That attempt created two isolated workspaces. Its SQL read showed two active grants and zero usage.

The final drive used a fresh development Clerk test identity and Chromium context on the second instance. Doctor saw the two earlier workspaces. The new owner's Home was empty. A private copy of the driver extended waits and exercised each Account setup button. Authentication, application routes and database writes were real.

| Owner action | Result and readback |
| --- | --- |
| Sign in through Clerk, create and rename a workspace, reload, create a second one | Bootstrap succeeded. The renamed workspace persisted in the workspace list. Both sidebar and Settings switches worked and the first selection survived reload. |
| Open Settings → Integrations, reload and click YouTube Connect | The verified meter showed zero connected and zero awaiting completion out of five. The start returned 503 with the provider setup warning. The origin stayed local, capacity was unchanged and the flow list stayed empty. |
| Open Account setup → Connect accounts you already own | Supplier purchasing was deferred. TikTok, Instagram, YouTube and LinkedIn each offered Connect. Each click returned 503, showed the corresponding unavailable message and stayed local. After each action the accounts and flow GETs returned empty lists, capacity matched the original snapshot and reload showed the empty meter. |
| Switch to the other workspace and back, then reload | The second workspace had a distinct ID and a verified zero-used, zero-held meter. The original capacity snapshot matched on return. |

A read-only query against the attested cluster found four workspaces across the two owner attempts, all four with active grants and zero used or held connection units. Commercial accounts, Publishing accounts, OAuth flows and vault entries each numbered zero. This empty-state check cannot demonstrate isolation between populated accounts.

Each attempt closed its browser and completed exact-owned Clerk cleanup before local teardown. All four authentication cleanup receipts passed. Both launch manifests recorded cleanup and both scratch directories were absent. Raw captures, ARIA, network records and SQL results stayed outside Git.

## Controlled evidence

The setup, ConnectionsClient and OAuth protocol suites passed 189 tests. Account summary and list suites passed 22. These used test boundaries. Owner and member reads returned only the local account, anonymous reads returned 401 and a removed member got 404. A mismatched credential subject required reconnection. Actor and workspace changes fenced stale results. Components exercised Add account, returned readiness and selection of the second offered subject with its current revision.

- **TikTok** — Both issue tests passed. The application service accepted a controlled callback, offered a subject, sealed the grant and bound the connected row to the vault before disconnect. An ambiguous exchange could not resend the code. This used an embedded database and protocol double.
- **YouTube** — The native route fixture used controlled Google responses. Callback, discovery and selection persisted the offered channel at revision one, one used slot and zero holds. Exact replay returned the same result and an unoffered subject returned 409.
- **Instagram** — Controlled Facebook Login and Graph responses exercised the native 303 callback, candidate read and revision-bound professional selection. A fresh vault read matched the linked Page and professional account. Refresh preserved the allocation. Missing Page tasks or User identity prevented connection. The [browser profile](../../../.cursor/skills/verify-slowlane/features/instagram-scheduling.md) requires the original 26 migrations. The current 52-entry journal needs a reviewed fixture attestation update. No guard was bypassed.
- **LinkedIn** — Only the unavailable start was verified for this destination. No supported person or organization callback and selection journey was established.

Database readback and component remounts leave connected browser reload unverified for all four providers.

## Five-slot boundary and failed runs

An initial focused PostgreSQL 16 invocation missed the CI extension setup and skipped all 56 cases. After enabling vector and pgcrypto, 46 passed and 10 failed during concurrent browser work. Failures included timeouts, a Billing lock timeout and five successful OAuth starts followed by 500 instead of 503. The cause remains unconfirmed.

A clean disposable server without the browser workload passed all six selected checks in `pilot-oauth-routes`, `pilot-publishing-connection` and `instagram-credentials` (50 excluded by name). The two selection checks, Instagram negative case and wrong-session/member control passed. Six concurrent starts produced five 200s and one 503 with no provider calls. Billing read back zero used, five held, five reservations and five flows. The sixth was exhausted and replay added no hold. This tests pending authorizations. Five connected subjects across providers, their readiness at the limit and a sixth attempt after reload remain unverified.

## What the coordinator needs to provide

For each row, identify an already approved development app and test owner, the exact expected subject, and the matching registered redirect below. Prefix each path with that app's exact approved `APP_ORIGIN` (HTTPS, or HTTP only on literal localhost). Use secure configuration for client credentials and the Publishing keyring. These are the current [pilot requests](../../../apps/web/src/modules/publishing/application/pilot-oauth-connections.ts), not authorization to add permissions. If the existing grant falls short, keep the row blocked.

| Destination | Existing test grant and discovery target | Registered callback path |
| --- | --- | --- |
| TikTok Direct and Inbox | TikTok Login Kit client, `user.info.basic`, `video.publish` for Direct and `video.upload` for Inbox. Match the returned open ID. | `/api/publishing/connections/tiktok/callback` |
| Instagram Reels | Meta Facebook Login app, configured Graph version and a Page with publishing tasks linked to the expected professional ID. Check `instagram_basic`, `instagram_content_publish`, `pages_show_list` and `pages_read_engagement`. | `/api/publishing/connections/instagram/callback` |
| YouTube Shorts | Google OAuth client and expected channel ID. Check [Google scopes](../../../apps/web/src/modules/publishing/domain/youtube-scopes.ts) `youtube.upload`, `youtube.readonly` and `yt-analytics.readonly`. Track Analytics separately from upload readiness. | `/api/publishing/connections/youtube/callback` |
| LinkedIn video | Versioned LinkedIn app, `openid`, `profile`, `w_member_social` and `w_organization_social`. Identify the person URN and eligible administrator organization URN separately. | `/api/publishing/connections/linkedin/callback` |

For every destination, live consent, callback, discovery, exact subject selection and readiness after browser reload remain open. Compare the selected subject, account revision and slot against scoped reads in both Settings views, then switch workspaces and back. A controlled response cannot certify these grants. Keep #422 open for #423 (reconnect), #424 (Creative scheduling), #426 (automation limits), #429 (readiness across screens) and #432 (source synchronization).
