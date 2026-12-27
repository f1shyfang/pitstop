# Campaign planning

Members choose an audience, shape campaign angles, persist a draft, submit an immutable brief and explicitly approve its frozen content.

## Sub-features

- `campaign-entry`: start from Strategy or an audience's planner entry.
- `campaign-draft`: audience and angles survive reload.
- `campaign-review`: capture a validated immutable brief with its current Brand reference.
- `campaign-approval`: approve that exact brief and retain the state after reload.
- `campaign-calendar`: inspect scheduling through the separate Publishing journey.

## How to get to it (user POV)

- Sidebar `Strategy` → `/strategy`; follow `New campaign` to `/strategy/new` and choose an audience.
- Open the audience count on Strategy. Choose `Start campaign` beside the active audience, then `Open planner` on `/strategy/:audienceId/plan`.
- Reopen a saved campaign from Campaign drafts or `/strategy/campaign/:id`.
- Follow `Calendar` from Strategy to `/strategy/calendar`.

## Driving it with Playwright

Preconditions: real test session, selected UI-created workspace, an active audience for campaign start and five distinct angles for a complete brief. The executable harness creates its audience and five angles through UI controls; no DB seed or setter is needed. Successful review also requires a connected eligible account, complete campaign settings and a current Brand reference. Use the explicit `VERIFY_POPULATED_PRODUCERS=1` launch and `VERIFY_FOCUS=studio,planning,publishing` drive from SKILL.md for the full isolated proof. It supplies only synthetic external-producer prerequisites; campaign/audience/angles/brief/approval remain UI-created. Empty migrations seed none of these.

- **Prepare goal/audience.** On `/strategy`, click `Change`, fill the `Goal` textbox and click `Save goal`. On `/strategy/new`, fill `New audience` and click `Add audience`. Wait for its row before starting a campaign.
- **List entry.** `await page.goto(baseURL + '/strategy')`; `await page.getByRole('link', {name:'New campaign', exact:true}).click()`; require `/strategy/new` and `Your audiences`. Capture the actual audience choices, then `await page.locator('.info-row').filter({has:page.getByText(audienceName, {exact:true})}).getByRole('button', {name:'Plan for this audience', exact:true}).click()` using the designated audience's observed name. Require `/strategy/campaign/:id` and a real creation response.
- **Audience entry.** `await page.goto(baseURL + '/strategy/' + audienceId + '/plan')`; `await page.getByRole('button', {name:'Open planner', exact:true}).click()`; require a new persisted campaign route. Record it separately from the list entry.
- **Angles.** In the planner use `page.getByRole('combobox', {name:'Audience', exact:true})` to choose the designated active audience. Fill `page.getByRole('textbox', {name:'Angle name', exact:true})` and `page.getByRole('textbox', {name:'What it says', exact:true})`; click `page.getByRole('button', {name:'Add angle', exact:true})`. Require each new checkbox to be selected automatically and enabled. Leave it untouched. Continue must stay disabled until five distinct angles have been added. After reload compare their order and active manual provenance with the scoped angle list.
- **Incomplete draft.** For the explicitly separate incomplete-draft journey, click `page.getByRole('button', {name:'Save incomplete draft at Angles', exact:true})`. Reload and require the saved audience/selected-angle state. Record the read-only `/api/planning/campaigns?workspaceId=<selected UUID>` result and reopen through Campaign drafts.
- **Complete brief.** After choosing five angles, select `organic`, click `Save and continue`, and check the rendered `Synthetic YouTube channel` account in the populated-producer recipe. Continue, choose `mix` and `three_weekly`, set `Spoken captions`, then continue to `Review your draft`. Compare every choice and ordered angle description with the review summary. Save, wait for the PATCH, reopen the matching version through Campaign drafts, then reload and compare the same fields with campaign detail.
- **Review.** Capture the current Brand profile using the read-only API, then click `Submit brief for review`. Record the real POST and its Brand reference, require HTTP 200 and a persisted campaign state of `review` with a real immutable `reviewBriefId`. Require the `Brief submitted for review` heading and check the immutable snapshot and source version. Visit Home, open Strategy from its review count, reload the Calendar queue and open the queued revision. Compare the reloaded brief with the original snapshot. No DB write may manufacture that brief or transition.
- **Approve.** Click `Approve brief`, reload and record campaign detail. Require state `approved`, the same `reviewBriefId`, and `Brief approved`. Reopen it from Strategy's saved campaign link to confirm that entry preserves approved state.
- **Calendar entry.** Return to `/strategy`, click `page.getByRole('link', {name:'Calendar', exact:true})` and require `/strategy/calendar`. Compare actual scheduled items with the campaign state; an unapproved draft must not become scheduled merely by saving. A successful scheduled-campaign journey requires its own approved-brief/account setup and resulting calendar item.

- **Revision and archive.** The [optional schedule editing profile](publishing-scheduling.md) keeps the original review open in a second tab. Revise the approved campaign before moving to Studio. Try to approve from that stale tab and require a rejection with the revised draft unchanged. Resubmit through the current tab, verify a new brief ID and the unchanged original snapshot, then approve the replacement. After the scheduling journey, archive the campaign. Reopen and reload to confirm a read-only archived revision.

## Optional planner navigation and older angles

Use the populated YouTube profile and add `planner` to the drive focus, for example `VERIFY_FOCUS=planning,publishing,planner` with the schedule editing profile. This signs the disposable user into a second independent browser context. The additional draft uses the existing manual angles in a different order. It leaves the original approval and schedule intact.

- Open the audience drawer on Strategy and follow **Start campaign**. Check **Open planner** creates one draft with the correct audience snapshot. Select all five angles and jump to **4 Format and pace**. Switch workspaces while the draft is open. Require a scoped 404 and **Campaign unavailable**, then an empty campaign list. Switch back and resume the saved version from both sessions.
- Save video, daily pace and captions on via **Back**. Reload at Accounts and advance. Attempt a conflicting save from the older session. Require the stale version rejection, retained unsaved choices and unchanged persisted fields. Reload in the other session, then verify slideshow with twice-daily pace and captions off, followed by mix with three weekly and captions on.
- Return to **1 Angles**. Create and deselect 23 additional manual angles so the first 25 rows include only two of the five selections. Check the unresolved positions and **Load more angles**. Save at Review with incomplete details. Briefly disconnect Chromium's transport in this tab through DevTools, leaving the OS online state unchanged. Restore connectivity in cleanup and require **Retry angle details** to request the same cursor. Reload and compare ordered descriptions and saved angle IDs with the scoped reads. No Planning response is supplied by the verifier.

## Gotchas

- Empty seed has no audience or angles. Report start/full-brief journeys failed/blocked until real UI setup supplies them; don't certify them from an empty calendar screenshot.
- Incomplete-draft saving is a distinct feature, not a replacement for the five-angle complete-brief journey.
- Campaign draft creation persists a row; merely opening `/strategy/new` does not prove creation.
- Approve, schedule, publish and external-account connection actions are separate from a local draft proof. Only exercise the actions required by the authorized feature scope.

- Planning diagnostic GETs require the selected workspace UUID query; omitting it produces 422 even when the UI journey succeeded. Read campaign detail to verify five distinct `angleIds`, `audienceId` and `currentStep` after reload; list summaries omit selected angles.
- **Brand reference.** Review reads the selected workspace's current Brand profile immediately before POST and sends `{kind: "current", expectedKnowledgeRevision: profile.revision}` under `brandRef`, alongside the newly saved campaign version. Zero is valid for an empty kit. Read failure, mismatched workspace, invalid revision or stale workspace context prevents submission; a 409 knowledge-change conflict is surfaced without silently retrying. The executable harness captures the POST body and compares it with the real profile revision.
- **Current validation.** The production reference adapters validate active scoped audience/angles, connected organic-account fingerprints, current Brand revision and exact immutable brief context. Changed or missing references must fail the dependent review/approval. A 503 is a dependency failure to investigate, not an expected unimplemented-adapter result. Do not invent a brief ID or write reviewed/approved state into the DB.
- **Scheduling.** Include `publishing` and `studio` in `VERIFY_FOCUS` with populated producers and follow [Publishing scheduling](publishing-scheduling.md). Scheduling is a separate placement flow; campaign approval alone does not create a placement or job. Calendar navigation alone does not prove scheduled output.
- A draft can be saved through all five steps without a connected account. Draft saving is distinct from review and approval; an empty-fixture run should expose the missing account precondition rather than count those transitions as passed.
