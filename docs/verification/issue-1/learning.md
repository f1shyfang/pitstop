# Planning draft recovery from Analytics

[Issue #436](https://github.com/f1shyfang/pitstop/issues/436) covers Performance-P7 and Planning-P15 in [#1](https://github.com/f1shyfang/pitstop/issues/1). Tested on `a690fb5e774fbfd78a5d665c41d355b249c8fae6` on 28 December 2026.

**Result.** Both recovery paths preserved one receipt, one editable draft and one campaign capacity effect per isolated run. The original owner reopened the same campaign after workspace and access changes.

## Test boundary

I used the verify-slowlane launcher, Chromium and a private Playwright extension. I launched two fresh instances with separate profiles, `VERIFY_PERFORMANCE_JOBS=1` for local receipt repair and `VERIFY_MULTI_MEMBER=1` for access changes. On each, Doctor reported `ready-public` with 52 migrations and no workspaces. The development Clerk form led to a successful application bootstrap with no memberships. The owner created two workspaces in Settings and switched back to the first. I checked the selected workspace through Identity and verified the owner, loopback database, port and PostgreSQL data directory against the run before adding fixtures.

The input was a synthetic YouTube account with inert credential metadata, a matching configured source, one completed sync fixture and six covered campaign metric revisions over the dashboard's 28-day range. Green had 90 likes and 10 comments, blue had 35 likes and 5 comments, each on 2,000 impressions. No provider sync was queued. The app supplied workspace access, Pilot eligibility, learning computation, decisions, draft, receipt, audits and capacity accounting. No live collection, social provider, Relay, purchase, publication or external worker ran.

## Browser actions and persisted results in both runs

| Action | Evidence |
| --- | --- |
| Open Analytics, select YouTube, then choose **Refresh evidence** and **Propose to Planning**. | Refresh was disabled for all platforms. The selected calculation returned a ready winner, green with 100 engagements on 2,000 impressions. The proposal was version 1. |
| Choose **Dismiss**, reload, refresh evidence again and propose the second learning. | The first decision remained dismissed at version 2 after reload. The second was a distinct proposal at version 1. SQL showed zero outbox rows, receipts, Planning campaigns, creation audits and campaign capacity effects before acceptance. |
| Click **Accept** once on the second proposal. Drop only its PATCH response at Chromium's response stage. | The server returned 200. Chromium reported a connection reset and the UI warned that the update could not be confirmed. There was no draft link yet. SQL already showed version 2 `handed_off`, one acknowledged outbox row, one receipt, one draft, one campaign creation audit and one Pilot campaign capacity effect. The dismissed decision had no destination. |
| Choose **Refresh handoff status**, reload Analytics, follow **Open draft** and reload the planner. | The acknowledgment matched the receipt ID. The link and decisions GET used the receipt's distinct campaign ID. The workspace, decision, request key, recommendation, evidence hash and receipt source version matched. The campaign GET and database agreed on the original owner's version 1 draft at step 1. Its objective proposed testing green on YouTube using campaign performance. The audience and angles step opened. |
| Switch workspaces with that planner open, visit Analytics and switch back. | The other workspace's scoped campaign GET returned 404 and the planner showed **Campaign unavailable**. The decisions GET was empty and Analytics showed no proposals or draft link. |

## Unattended receipt repair

The [acceptance transaction](../../../apps/web/src/modules/performance/infrastructure/repository.ts) already committed the acknowledgment before the browser lost its reply. A separate fault fixture exercised [receipt repair](../../../apps/web/src/modules/performance/infrastructure/planning-receipt-recovery.ts). It kept the real receipt, campaign, authorization, evidence and outbox payload intact.

1. An unauthenticated POST to the isolated `/api/performance/jobs` returned 401. The authorized pass with limit 1 found no handoff work on the acknowledged decision. Both local retention outcomes were done.
2. In the isolated DB I set the second decision back to `accepted` and its outbox to `running` with no acknowledgment, one attempt and an eight-second lease. The first pass left it alone. SQL still showed one receipt and draft.
3. A local timer invoked the job route every 2.5 seconds without browser input. Two polls returned no handoff. The third acknowledged that exact decision after lease expiry. The decision became `handed_off` at version 3, the outbox pointed to the original receipt and a single system `performance.decision.reconciled` audit had no user actor. A repeat pass returned no work.
4. I reopened the link after an Analytics reload, reloaded the planner and reopened the saved entry through Strategy. The campaign ID, objective, version and step still matched. The final counts were one outbox, one receipt, one draft, one creation audit and one capacity effect.

This demonstrates local unattended reconciliation of an existing receipt. A pending row alone does not authorize a new campaign. Deployed scheduling and live provider behavior remain outside this proof.

## Owner recovery and access changes

The member run repeated the browser flow above in a separate cluster. The owner invited a second disposable development user from Settings. The documented multi-member helper ran the application delivery lease and reconciliation with one in-memory capture in place of external delivery. No Clerk invitation request or email was sent.

| Action | Evidence |
| --- | --- |
| Sign in as a distinct user in another context, then accept the local invitation through the UI. | Before joining, the scoped decisions and campaign reads both returned 404. Once admitted, the member saw the same confirmed campaign link. |
| Model a missing acknowledgment on the second decision with the original receipt still present. | I changed only the isolated decision and outbox to `accepted` and `queued`, one attempt, no acknowledgment or lease. The member saw the queued status after reload. Both recovery and campaign destination were null in the decision read. No review button or draft link appeared. |
| As the original owner, choose **Review pending draft**, switch away and back, then reopen and cancel the review. | The other workspace had no proposals, objective or confirmation control. Cancel left version 2 queued with the original receipt and draft. |
| Keep an owner review open in another tab. Interrupt one **Refresh handoff status** GET, then refresh successfully. | The failed read showed an error and hid review. The fresh review displayed the original objective. |
| Choose **Confirm Planning handoff**, then confirm from the stale tab. | The first PATCH returned 200 and the same campaign ID. Version 3 was acknowledged against the original receipt. The owner's `performance.decision.resumed` audit recorded `replayed: true`. The stale PATCH returned 409 and the UI warned of an unconfirmed update. Refresh restored the same link. SQL showed no additional effect or resume audit. |
| Transfer ownership to the member and back through Settings, then remove the member. | Both transfers returned 200. While ownership was transferred, both authorized users saw the historical destination without a recovery control. Removal returned 200. Fresh decisions and campaign reads for the removed user returned 404. Reload showed the workspace chooser and no draft link. |
| As the restored original owner, reopen from Analytics after reload, reload the planner and open the saved entry through Strategy. | The stored owner matched the original actor. The link, scoped GET and SQL matched the same campaign, version 1, first step and objective. The outbox ID, request key, payload, authorization version, receipt ID, input hash and campaign ID were unchanged from the lost reply. Each creation, receipt, outbox, draft and capacity count remained one. |

Owner confirmation occurred while the original authorization version was current. The transfers tested historical access after acknowledgment. This run did not reauthorize an old pending command across a change of owner.

## Evidence and cleanup

The local jobs and member runs retained 16 and 28 screenshot/ARIA pairs respectively outside Git, along with Doctor, action, network, browser error, database and cleanup records. The browser recorded the deliberate connection resets and aborted GETs during the journeys. There were no uncaught page errors. The only HTTP errors in the recorded browser API responses were the scoped 404s and the stale 409.

After each run I closed the browser contexts and browser, removed the exact owned Clerk fixtures, then ran instance cleanup. The two cleanup records confirmed deletion of one and two test users respectively. No organizations were created. Both manifests reported cleanup, the disposable app and PostgreSQL directories were gone, and Doctor and result records survived.

## Local verification

- `pnpm install --frozen-lockfile` passed with Node 24.22.1 and pnpm 12.14.0. `pnpm --filter @repo/web exec vitest run src/modules/performance/infrastructure/planning-draft-destination.test.ts` passed both tests with no skips. These included missing, mismatched and foreign receipt controls.
- This checkout passed `./tools/ci/pr.sh --fast` in 88 seconds. Install, trust, policy, lint and types passed. Lint reported 1,010 warnings and 167 informational diagnostics.
- The shared `./tools/ci/pr.sh` ran on the pinned SHA without the evidence report. The tree comparison excluded only this Markdown file and generated local hooks. Install, trust, policy, lint, types, web-1, web-2, workspace and build passed. Web-3 exceeded the 22-second dependency scan limit in the actor provisioning test. `./tools/ci/pr.sh --only web-3` passed with the same limit.
- Counting the passing shard once, web had 6,094 passed, 1,157 skipped and one Advertising Meta callback TODO. Skips included the separately gated Performance PostgreSQL suites. Workspace had 117 passed and six skipped Dataset history PostgreSQL tests. No separate native, hosted or live-provider suite was run for this report.
