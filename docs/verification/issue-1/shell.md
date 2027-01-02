# Protected shell and sign-out verification

[Issue #365](https://github.com/f1shyfang/pitstop/issues/365) · Identity-I5, Shell-S01 and the retained account boundaries of IDENTITY-13 in [#1](https://github.com/f1shyfang/pitstop/issues/1). Tested 28 December 2026 at [`8ac98ccb0cfd1410663ddaf753bd45352c365cc8`](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8).

## Outstanding acceptance for #365

The sign-in prerequisite [#363](https://github.com/f1shyfang/pitstop/issues/363) was completed through [#452](https://github.com/f1shyfang/pitstop/pull/452). Its [sign-in evidence](login.md) covers access and actor bootstrap. The two remaining findings occurred after successful sign-in.

[#454](https://github.com/f1shyfang/pitstop/pull/454) owns the evidence for #365. Keep #365 open and blocked pending authorization for the Identity team to address sign-out recovery and the deferred Members action, then repeat the affected checks in an authorized isolated development session. This report changes no product behavior.

- Repeat the interrupted sidebar sign-out below. Verify that the user can recover from an incomplete sign-out and that reopening Workspaces without signing in cannot restore C after sign-out completes. Check the Clerk session and workspace API together.
- Repeat the owner Members check on entry and after reload. Verify that a valid address cannot enable an invitation action while administration is deferred. No submission is needed.

The observations below apply to `8ac98ccb`. Local CI on a later merge does not repeat these browser checks.

## Acceptance findings

**Interrupted sidebar sign-out can restore the prior workspace.** On a fresh sign-in to C, open the sidebar account menu and click **Sign out**. Interrupt the outbound Clerk client write at the browser transport. The browser aborted one POST to the sessions endpoint. I restored transport after five seconds without fabricating a response.

| Observation | Clerk backend | Browser GET `/api/identity/workspaces` | Visible state |
| --- | --- | --- | --- |
| Immediately after the interruption window | Active | 401 | Public landing page, C cleared, no **Retry sign out** |
| Reopen `/settings/workspaces` in the same browser without entering credentials | Active | 200, one workspace | C visible again, no retry prompt |
| Sign out manually again from the sidebar with transport restored | Removed | 401 | Landing page, C absent |

The first 401 did not establish session termination. The [workspace provider](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/apps/web/src/components/providers/workspace-provider.tsx#L230) clears content before awaiting Clerk and has a retry state, but the interrupted path did not expose that recovery. Both ordinary sign-outs below ended the session and kept prior content hidden.

**An owner can reach an enabled invitation action.** Open the account menu → Settings → Members. The link advertises invitations. On first entry and after reload, the empty form disabled **Send invitation**. Typing a syntactically valid address under `.invalid` enabled it and passed browser validation. Clearing the field disabled it again. I never submitted the form. The browser recorded a read of invitations and no invitation write. This fails the [retained shell boundary](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/docs/slowlane/backend-completion-20261211/backlog.json#L8884) even with delivery disabled. The link and submit condition are in [Settings navigation](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/apps/web/src/components/fastlane/data.ts#L325) and [Identity Members](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/apps/web/src/modules/identity/client/settings.tsx#L721). This does not establish whether the server would accept or deliver an invitation.

## Navigation and workspace evidence

The default verify-slowlane launcher ran Next.js development builds in disposable copies with loopback PostgreSQL 17.12. Doctor verified the owned listener, revision, all 52 migrations and zero workspaces before browser use. Chromium used the real development Clerk form. The app's bootstrap returned 200. A backend session lookup matched the active user to the actor observed in the app and in read-only SQL. A, B and C denote disposable workspaces. No session or application state was injected.

| Action | Observed result and negative control |
| --- | --- |
| Open Home and `/settings/warmed` before workspace creation | Home and the setup alias asked for a workspace. No connection UI appeared. The workspace list was empty. |
| Follow **Create a workspace**, create A and B, then use **Switch** in Workspaces to return to A | Both creation POSTs returned 200. SQL matched the owner on both workspaces. The list contained two. Reload showed A as current and the stored selection at version 4. The sidebar's **Manage workspaces** link returned to that list. |
| Click and reload `/home`, `/strategy`, `/studio`, `/radar` and `/analytics` | Each URL, heading and active section matched. The sidebar and database still selected A. Radar reported unavailable source readiness. One Intelligence evidence GET returned 503 during this walk. |
| Click and reload `/home/new`, `/home/welcome`, `/brand` and `/support` | The new chat, welcome chat, Brand and Support headings returned with A selected. No chat or support message was sent. |
| Click and reload `/datasets`, then follow **Back to Pitstop** | Post datasets reported processing disabled. Four workspace GETs returned 503 across both visits. The return link opened `/studio/library` with A still selected. This covers navigation only. |
| At 390 × 844, press Enter on **Open menu**, dismiss with the backdrop, reopen and press Enter on Strategy | The backdrop dismissed the sidebar. Navigation to Strategy also closed it. |
| Use the account menu for Pilot usage and Settings, then reload each | Pilot displayed A's allowance table. Settings listed the retained links and the Members entry described above. Opening and reloading Account showed the signed-in identity, an unavailable administration notice and only the sign-out button in the main panel. |
| Follow Settings links and reload each destination | Workspaces, Members, What runs without you, Post choices, Post labels, Notifications, Language and Integrations retained their heading and selection. The Settings back link returned to the index. These were navigation checks only. |
| Follow Account setup and open both saved aliases | `/settings/account-setup`, `/settings/warmed` and `/settings/warmed-accounts` each showed the existing-account panel, supplier deferral and zero connected or pending out of five slots. Each initial visit and reload recorded one HTTP 200 GET each for Publishing accounts, capacity and unfinished flows. Opening and dismissing the workspace menu added no account or flow reads. No OAuth candidates existed. |
| Open and reload deferred destinations | `/settings/billing`, `/settings/api` and `/settings/activity` showed unavailable notices. `/refer` showed deferral. `/billing`, `/growth` and `/plan-ended` showed Page not found. No purchase or upgrade action surfaced. Billing traffic was limited to Pilot reads. No supplier, order, checkout or payment call appeared. |

## Switching under failure

1. From Pilot usage for A, choose B in the sidebar. Hold the preference PATCH before dispatch. The loading state removed the allowance table. Abort the request at the browser transport. The app bootstrapped again with HTTP 200, restored A's table and left `identity_preferences` at version 4.
2. Reopen the chooser and select B again. The real PATCH returned 200. Only B's table appeared. SQL showed B at version 5 and the same selection survived reload.
3. Switch back to A. Open `/settings/warmed` and hold actual successful A account reads before returning them to the page. Select B, wait for B's own accounts GET and empty capacity view, then release the two held responses. Only B remained visible, including after reload. Switching back restored A. Both inventories were empty, so this checks request scope, selection and rendered identity without proving isolation of populated OAuth choices.

## Ordinary sign-out and actor isolation

- **Sidebar account menu** — With A selected, hold two successful A account reads on `/settings/warmed-accounts`. Click **Sign out** and release the unmodified responses. The workspace stayed cleared. Clerk reported the session removed and the workspace list returned 401 `UNAUTHENTICATED` with no data.
- **Next actor** — After deleting the first owned Clerk fixture, sign a different disposable user into the same browser context. The isolated database still contained A and B. The second actor had a distinct session, no selected workspace and an empty list. Reading A by ID returned 404. Create C through Workspaces and reload. Only C appeared.
- **Settings → Account** — Open C's Pilot table in another tab, then sign out from Account. Clerk reported the session removed and the workspace list returned the same 401. The Pilot tab lost C and displayed sign-in before and after reload.
- **Protected URLs** — After each ordinary sign-out, direct visits to `/home`, `/settings/account-setup`, `/settings/warmed`, `/settings/warmed-accounts`, `/settings/workspaces` and `/datasets` reached the sign-in form without the prior fixture identity. A later real sign-in by the second actor restored C under a new session for the interrupted-sign-out control above.

Read-only SQL after both ordinary sign-outs counted three workspaces and zero invitations, Publishing accounts, OAuth flows or vault entries. No existing membership was changed and no delivery or provider connection was attempted. This owner and foreign-actor check does not cover the separate member and removal matrix.

## Local checks

Run on the tested application revision with Node 24.22.1 and pnpm 12.14.0. The only proposed change is this report. At the original review preparation, main had advanced to `28ec21f7` with two test-file changes outside the shell. The results below apply to the pinned revision.

| Command | Local output |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passed |
| `pnpm --filter @repo/web exec vitest run src/components/fastlane/app.test.tsx` | 1 file, 56 passed, no skips |
| `./tools/ci/pr.sh --fast` | 66 s, install, trust, policy, lint and types passed |
| `./tools/ci/pr.sh` | 638 s, all ten checks passed including the three web shards, workspace tests and production build. Lint reported 1,010 warnings and 167 informational diagnostics. |

Web shards passed 1,931 / 2,055 / 2,032 tests and skipped 338 / 412 / 396 respectively. Of 1,146 web skips, 1,139 were in database or native-gated suites. The other seven were three social browser modes, two Brand PDF checks, a public website acceptance check and an S3-only version deletion case on the other provider. The single TODO concerns Meta callback approval. Workspace packages passed 117 tests and skipped six PostgreSQL history tests. Skips and the TODO remain unverified here. No separate native profile, live Relay, social OAuth, supplier, payment, invitation delivery, production or worker run was attempted.

## Evidence and cleanup

Four isolated launches passed Doctor on the pinned revision. The first attempt targeted the Home logo for the active-section assertion. The navigation run completed the route matrix and stopped when interrupted sign-out failed to reach a terminal session state. A subsequent driver attempt referenced the previous actor's closed tab. The final fresh run repeated switching and delayed reads, completed both ordinary sign-outs and reproduced the interruption with explicit session and API readback. No uncaught page errors were recorded. HTTP failures are described above.

Browser contexts were closed. Exact-owned Clerk cleanup ran before local teardown on every attempt, including failures. Six fixture cleanup receipts passed. Each launcher manifest reported cleanup and its disposable checkout and database directory were gone. Screenshots, ARIA snapshots, action records, network statuses, logs and receipts stayed outside Git.
