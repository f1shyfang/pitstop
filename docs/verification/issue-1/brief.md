# Campaign review across revision and ownership transfer

[Issue #388](https://github.com/f1shyfang/pitstop/issues/388) passed in isolated Chromium on [a690fb5e](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6) on 28 December 2026. This covers Planning-P10, Planning-P11 and the campaign access checks in PLANNING-C10 for [#1](https://github.com/f1shyfang/pitstop/issues/1). Both immutable briefs survived revision, approval, removal of the original owner and archive.

## Setup and boundaries

- The [isolated launcher and Doctor](../../../.cursor/skills/verify-slowlane/SKILL.md) verified the owned Next.js listener, Node 24.22.1, 52 PostgreSQL migrations and zero starting workspaces. Two disposable development Clerk users signed in through the real form in separate contexts. Both initial app bootstrap requests returned 200 with empty workspace lists.
- The first user created the workspace and saved a Brand name through the UI. The [multi-member flow](../../../.cursor/skills/verify-slowlane/features/brand.md#distinct-member-access-and-revocation) used a disposable signing key and disabled external delivery. The production runner claimed one attempt and reconciled it through an in-memory link capture. The second user accepted in the UI. Readback showed distinct actors, owner and member roles, and the same Brand. No Clerk invitation or email was sent.
- For this [campaign recipe](../../../.cursor/skills/verify-slowlane/features/campaign-planning.md), the private driver used the multi-member launcher with the synthetic producer configuration for its dummy YouTube settings and keyring. Only the authorized account fixture ran. It attested the local database and UI-created owner workspace, round-tripped a synthetic credential through the production vault and supplied one connected channel with read and upload grants. The planner used its real account and approval checks. There was no Billing, media or campaign seed.
- All campaign, Brand and membership actions used browser controls. For in-flight checks the driver paused the outgoing UI request and released it unchanged after a competing action. It supplied no application responses. Scoped GETs and read-only SQL corroborated the results.

## Draft and immutable review

On Strategy the owner saved a goal, created an audience and started a campaign from its row. Each of five distinct manual angles was automatically selected. Continue stayed disabled before the fifth. After reload, the five ordered IDs matched the active names, descriptions and manual provenance. The owner chose Organic, the synthetic channel, Mix, three weekly and spoken captions on. Save draft returned 200. Reopening from Strategy and reloading restored all eight Review fields at step 5, version 6.

The first Submit saved draft version 7 and read Brand revision 1. While its review request was pending, the owner changed the Brand name in a second tab. The save returned 200 and the profile advanced to revision 2. The original request still referenced 1 and returned **409 CONFLICT**. Version 7 remained a draft with no brief reference, no brief row and an empty queue.

After reload the owner submitted again. Both successful submissions sent the version from the preceding draft save and the current Brand reference at revision 2. Each returned 200 and a distinct brief ID. The stored Brand snapshots contained the updated name.

| Brief | Source campaign version | Format, pace and captions | Persisted brief events in campaign version order |
| --- | --- | --- | --- |
| 1 | 8 | Mix, three weekly, on | Original owner submitted at 9, approved at 10 and superseded at 11 |
| 2 | 14 | Video, daily, off | Original owner submitted at 15. New owner approved at 16 and archived at 17 |

For **each revision** the driver compared the following observations.

| Surface | Comparison after navigation or reload |
| --- | --- |
| Campaign and brief GETs, PostgreSQL | The campaign pointed to the returned brief ID. The schema-1 snapshot matched the goal and audience with their versions, five ordered angle IDs with names, descriptions and provenance, Organic, the selected account with its full source version, format, pace and caption flag. The stored campaign and Brand snapshots matched the brief response. |
| Home | Reload showed one campaign brief to review. The actual default queue response used by Home contained exactly the complete brief returned by ID, including both snapshots, Brand hash and revision, source version and creation time. Home displays the count. |
| Open Strategy → Calendar | After reload the undated queue had one link to the campaign and the correct revision. Its summary matched the brief ID, campaign ID, revision and goal title. The full queue read still equalled the single brief. |
| Open queued campaign → reload | The detail view showed the same immutable revision and source version. All eight fields matched, including every ordered angle and the account version. The full brief read and saved database rows remained equal to their first captures. |

## Approval and access controls

| Action | Observed and persisted result |
| --- | --- |
| Approve revision 1 as owner, reload and reopen from Strategy | The request named brief 1 and campaign version 9. HTTP 200 produced approved version 10 with the same reference and an empty queue. Both views showed the approved snapshot. |
| Revise, then approve from an older review tab as the same owner | Revise returned 200. Draft 11 cleared the current brief reference and retained the ordered angles and account. The old brief/version 9 approval returned 403 FORBIDDEN. The draft and original brief were unchanged. |
| Go Back, change format, pace and captions, continue, reload and resubmit | The second review replaced the queue entry. Both the full original brief and the original database row remained unchanged. |
| Transfer ownership in Settings while approvals for both revisions are pending | Transfer returned 200. Fresh reads showed the former owner as member and the invitee as owner. Releasing the two requests for brief 1/version 9 and brief 2/version 15 produced **403 FORBIDDEN for each**. Campaign 15 still awaited review, both snapshots and the event list were unchanged, and Approve was disabled after member reload. |
| Remove the former owner while their Revise is pending | Removal returned 200. Revise returned 404 NOT_FOUND and campaign 15 was unchanged. Reload showed Choose a workspace with no planner. The campaign, both briefs and both queue views each returned 404 without data. These denials persisted after creating a separate workspace and after archive. |
| Open the same campaign under the removed user's new workspace | Reload showed Campaign unavailable. The campaign and both brief IDs returned scoped 404s. The new workspace's campaign list and both queues were empty. |
| Approve revision 2 as the new owner | The owner saw exactly brief 2 in the queue. Approval of that ID at version 15 returned 200. Reload and Strategy reopen showed approved version 16 with the same brief. The queue cleared. |
| Archive and attempt Revise from the still-open approved tab | Archive returned 200. The stale Revise returned 409 CONFLICT. Reopening and reloading showed Campaign archived at version 17, the second snapshot and no planner action buttons. Both queues were empty. |
| Switch the open archive to another workspace owned by the new owner, then switch back | Campaign detail returned 404 and the planner disappeared. Both brief IDs returned 404 in that scope. Switching back and reloading restored the read-only archive, version 17 and both unchanged brief records. |

Read-only SQL found exactly the six events above with the expected actors, zero Publishing placements or jobs, zero Creative media and zero Billing workspace links. This run makes no claim about live OAuth, delivery, publishing, paid services, Relay or other deferred #1 work.

## Checks and cleanup

- `pnpm install --frozen-lockfile` passed with pnpm 12.14.0. `pnpm --filter @repo/web exec vitest run src/modules/planning/application/campaign-review.test.ts` passed all six tests with no skips.
- `./tools/ci/pr.sh --fast` passed install, trust, policy, lint and types in 185 seconds. Web lint reported 1,010 warnings and 167 informational diagnostics.
- The browser recorded 51 action/result entries and no page errors. Both contexts and Chromium closed. Exact-owned cleanup deleted two Clerk test users. No organizations were created. Local cleanup stopped the owned Next.js process and PostgreSQL cluster and verified the scratch directory was gone. Doctor, action, network, readback and cleanup records and 29 screenshot/ARIA pairs remained outside Git.

The shared `./tools/ci/pr.sh` baseline used the same pinned application tree. The comparison excluded this report and generated local hooks. The first run passed install, trust, policy, lint, types, web-1, web-2, workspace and build. Web-3 exceeded the 22-second actor-provisioning dependency scan deadline. `./tools/ci/pr.sh --only web-3` passed with unchanged limits. Counting only the successful shard results gives 6,094 web tests passed, 1,157 skipped and one Meta callback TODO. Workspace packages had 117 passed and six skipped.

The initial web file summaries place 1,081 skips in paths containing `postgres` (including all 44 campaign lifecycle tests), 73 in other source suites and three in Social browser suites. The web-3 retry reported the same skip total. The six workspace skips were the separate native Dataset history suite. Skips and TODOs remain unverified. This evidence is limited to the signed-in campaign journey and the checks above.
