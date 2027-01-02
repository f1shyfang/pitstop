# Manual campaign angles across pages and revisions

[#384](https://github.com/f1shyfang/pitstop/issues/384) · Planning-P03, P04 and P05 in [#1](https://github.com/f1shyfang/pitstop/issues/1) · 28 December 2026

**Passed on [a690fb5e774fbfd78a5d665c41d355b249c8fae6](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6).** The planner kept five selections in user order through a failed page request, retry and reload. Two attempts to save an archived reference failed. A corrected submission created a second brief while the first remained unchanged.

## Scope and setup

A private Playwright extension followed the [isolated launcher](../../../.cursor/skills/verify-slowlane/SKILL.md) and [campaign recipe](../../../.cursor/skills/verify-slowlane/features/campaign-planning.md). Doctor verified the owned Next.js listener, Node 24.22.1, all 52 migrations and zero workspaces on fresh PostgreSQL 17.12. Playwright 1.64.1 drove Chromium through the real development Clerk form. The app's bootstrap POST returned 200 with no workspaces. I created two workspaces in Settings, switched back and reloaded. The selected owner workspace in bootstrap matched the selector and the database owner mapped to the signed-in test user.

Review requires a usable account. With separate authorization, I launched with `VERIFY_POPULATED_PRODUCERS=1` and used only the synthetic YouTube account portion of the fixture. Setup checked the owned database, UI-created workspace and owner, then round-tripped dummy credentials through the application vault. No billing or media fixtures were created. All Planning changes used UI controls. Diagnostic reads used workspace-scoped GETs and read-only SQL. No application response was supplied by the driver.

## Selection and retry

Numbers below refer to creation order, from **Workshop 01** to **Workshop 28**. Each description included its own number. The driver compared actual IDs, names, descriptions and manual provenance. A and B are separate campaigns in the same audience.

| Action | Persisted result and negative control |
| --- | --- |
| Save a Strategy goal, add an audience, then choose **Plan for this audience** to create A. Enter each angle through **Angle name**, **What it says** and **Add angle**. | All 28 creates returned 200 with active manual version 1. Each new checkbox was checked and enabled. **Save and continue** stayed disabled with zero through four selections. The first five enabled it without checkbox clicks. Saving at Angles and reloading kept 01, 02, 03, 04, 05 in A version 2. |
| Uncheck each new entry from 06 through 28, save and reload. | Version 3 retained the original five IDs. The first GET returned 28 through 04 in descending order. Positions 1–3 were marked “Not loaded yet”. **Load more angles** returned 03, 02, 01 with no next cursor. All 28 choices were present, the five were checked and the campaign was unchanged. |
| Clear the five, then check **03, 05, 01, 04, 02** and continue. Switch to the second workspace with A open. | Version 4 stored five distinct IDs in click order. The second workspace's campaign GET returned 404, the planner showed “Campaign unavailable” without the audience, and Strategy showed no drafts. Switching back and reopening A restored the exact version and order. |
| Choose organic, the synthetic account, mix, three weekly and spoken captions on. Reload Review and save with only page one loaded. | Versions 5–7 retained all five IDs. Version 8 saved at Review with positions 1, 3 and 5 unresolved. Positions 2 and 4 already showed the descriptions for 05 and 04. |
| Disconnect this Chromium tab's transport for one **Load more angle details** request, then restore it and click **Retry angle details**. | The actual GET failed with `net::ERR_INTERNET_DISCONNECTED`. Positions 1, 3 and 5 showed “Details need retry”. The retry used the identical request URL including workspace, audience and the cursor from that page-one response. HTTP 200 returned 03, 02, 01 and no further cursor. Failure and retry both left version 8 unchanged. |
| Reload and load the older details again, then **Submit brief for review**. | Both complete summaries showed the five matching descriptions in order 03, 05, 01, 04, 02. Submission saved version 9 and sent its version with the current Brand revision 0. The review POST returned 200. A version 10 referenced revision 1 with source version 9. Its frozen fields and the reloaded review matched the original five in order. |

## Editing the reusable angles

I created B through the same audience's planner entry and saved the same five IDs. After each change below I reloaded A and compared its rendered names and descriptions, the complete brief GET by original ID and the stored snapshot and source version. A stayed in review at version 10 through the changes in B.

| Action | Result |
| --- | --- |
| Hold an edit of 03 in another tab. Save a new description in B and reload the older rows. | 03 stayed selected with the same ID and version 2. The held edit returned 409 `CONFLICT` and offered **Refresh angle version**. SQL retained the winning description. The owner's attempt to approve A with its current version and original brief ID returned 403. |
| Rename 04 to “Renamed workshop four” and reload. | The checked row and SQL showed the new name at version 2. Its description and ID were unchanged. Neither source edit changed B's version 2 or saved order. |
| Uncheck 05 and save the incomplete draft at Angles. | Continue was disabled. B version 3 reopened with 03, 01, 04, 02. The 05 row remained active and unchecked. Adding 06 and saving produced version 4 with 03, 01, 04, 02, 06. |
| Open B in another tab. Cancel the archive of 02, then confirm it in the first tab. | Cancellation left 02 active at version 1. Confirmation returned 200 and stored it inactive at version 2. It disappeared locally, leaving four selections. B's stored version 4 still had all five references pending an explicit save. |
| Try **Save and continue** in the older tab, then reload B and exhaust both pages. | The PATCH carrying 02 returned 422 `VALIDATION_ERROR` and left B unchanged. The 27 active choices excluded 02. Selected position 4 showed “Unavailable”. **Remove from this draft** and an incomplete save persisted 03, 01, 04, 06 at version 5 after reload. A second approval attempt on A returned 403 with the same campaign version and brief ID. |

## Revision and recovery

**Revise** reopened A with the original IDs and no current brief pointer. After reload and loading the last page, position 5 was unavailable. **Submit brief for review** stopped at the draft PATCH with 422. The draft was unchanged and no new review POST occurred. Both 422 responses surfaced “Some selected angles are no longer available for this audience.”

I removed position 5, saved the four at Angles and confirmed Continue was disabled. Selecting 06 and reopening Review restored **03, 05, 01, 04, 06**. Submission created a distinct revision 2 from version 14. A reopened in review at version 15 with the edited description for 03, the renamed 04 and replacement 06. The original brief GET still matched the entire initial record, including the original text and archived 02. SQL confirmed the same revision 1 snapshot and source version 9, 28 angle rows, 27 active, two briefs, zero Creative media and zero Publishing jobs.

## Evidence and cleanup

The successful run recorded 32 screenshot and ARIA pairs, action and network records, scoped reads and zero browser page errors. Three earlier attempts stopped on driver setup or assertions. The first launch filtered out the synthetic profile flag. The next compared separately issued cursors with different expiry times. The third looked up a renamed checkbox by its previous name. The complete rerun passed the flag inside the launcher wrapper, followed the UI's own cursor and used the updated label.

All four attempts closed the browser and deleted the exact owned Clerk fixtures before local cleanup. Each cleanup record confirmed the disposable checkout and PostgreSQL scratch directory were gone. Doctor, results, raw captures and cleanup evidence remained outside Git. There was no live Relay, provider generation, OAuth, purchase, publication or worker run. These observations cover local Planning behavior only.

The focused `pnpm --filter @repo/web exec vitest run src/modules/planning/infrastructure/angle-lifecycle-runtime.test.ts` passed all seven tests on an unchanged rerun after one initial 15-second timeout. The worktree's `./tools/ci/pr.sh --fast` passed all five checks. Shared `./tools/ci/pr.sh` on the pinned application tree excluded this report. Web shard 3 timed out on the actor-provisioning dependency scan, then passed `./tools/ci/pr.sh --only web-3` with unchanged limits. Counting the retry once, the three web shards reported 6,094 passed, 1,157 skipped and one todo. Workspace suites reported 117 passed and six skipped. Skips and the todo remain outside this evidence.
