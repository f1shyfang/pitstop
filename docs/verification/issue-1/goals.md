# Member goals and audience campaign entry

On 28 December 2026, the owner and a separate member saw the same goal
after each save. Both resumed the single audience draft. Removing the member
blocked a pending save and fresh reads without changing either record.

This rechecks [#274](https://github.com/f1shyfang/pitstop/pull/274) for
[Planning-P01 and Planning-P02](https://github.com/f1shyfang/pitstop/issues/1)
under [#383](https://github.com/f1shyfang/pitstop/issues/383) at
[`a690fb5e774fbfd78a5d665c41d355b249c8fae6`](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6).

## Setup and access

Doctor reported `ready-public` with 52 migrations and zero workspaces on
the isolated Next.js development app and PostgreSQL 17.12. A private
Playwright driver followed the [multi-member recipe](../../../.cursor/skills/verify-slowlane/features/brand.md#distinct-member-access-and-revocation)
with only `VERIFY_MULTI_MEMBER=1`. Two disposable development Clerk users
signed in through the real form in separate Chromium contexts. Each
bootstrap returned 200 with zero workspaces. The users, sessions and
application actors were distinct.

The owner created workspace A in Settings, saved its Brand name and
invited the other user through Members. The production delivery runner
claimed and reconciled one attempt using the fixture's in-memory email
adapter. The link stayed in memory. No Clerk invitation API or email
delivery was used. Before acceptance, the invitee's workspace detail,
objective, audience list and campaign list reads each returned 404. After
accepting through the UI, the invitee read the saved Brand name. Workspace
detail identified the two roles as owner and member.

## Planning-P01 · Goal readback

The driver used [verifyGoalReadback](../../../.cursor/skills/verify-slowlane/scripts/workspace-sessions.mjs)
after both saves. The writer reloaded Strategy and opened Home. The other
user checked the selected workspace, Strategy summary, reopened Goal field
and Home. Both sessions also made uncached GETs of
`/api/planning/objective?workspaceId={A}`. The complete responses matched
across sessions. The table omits the unique fixture suffixes.

| Strategy action | Result on both surfaces and in storage |
| --- | --- |
| Owner opened Change, saw three Brand presets, selected “Get more leads for Shared Brand” and saved the selected text. | PATCH 200. Both users saw the preset and read version 1 in A. |
| Member opened Change on that preset, typed “Reach new orchard growers” and saved. | PATCH 200. Both users saw the free text and read version 2 in A. |

## Planning-P02 · One draft in two sessions

The owner added an audience through Strategy → New campaign. The scoped
audience list returned one active record. The member opened the audience
drawer and saw the saved label with Start campaign. The member’s GET
returned the same audience ID. Add audience
and Archive were absent.

| Action | Visible result and persisted state |
| --- | --- |
| Member followed Start campaign on the card to `/strategy/{audienceId}/plan`. | The campaign list was still empty. |
| Member clicked Open planner once. | POST 200 with only the selected audience ID in the request body. The planner opened at `/strategy/campaign/{id}` with that audience selected. The list grew to one draft, version 1 at step 1. Detail preserved the ID and the audience's version 1 label snapshot. The campaign objective remained unset. |
| Member and owner each clicked the version 1 draft in Strategy's list, then reloaded. | Both saw the same selection. Each scoped list still had one ID and every campaign detail read equaled the original. |
| Owner created workspace B with a different audience, returned to A, opened the draft and switched to B in the sidebar. | The detail GET scoped to B returned 404. “Campaign unavailable” appeared without A's audience. Strategy showed no drafts in B. Switching back to A restored access from the list. |
| Owner opened A's audience link in B. Member opened B's audience link in A. Each clicked Open planner. | The entry screen offered the button, but both POSTs returned 404. The member also received 404 for B's workspace, objective, audiences, campaigns and the draft scoped to B. Neither attempt created a draft. |

## Removal and final state

The member opened the version 2 goal and typed a third value. The owner
removed the member in Settings (DELETE 200). Submitting the still-open
form returned 404 and the editor disappeared. Fresh navigation to Strategy,
the original campaign and both audience plan links showed “Choose a
workspace” without the saved text, audience labels or planner controls.
The former member's workspace list was empty.

For **each** workspace, fresh member GETs of workspace detail, objective,
audiences, campaign list and the original campaign ID returned 404
`NOT_FOUND` without data. The owner still saw the member’s free text on
Home and Strategy. The complete goal response matched the version 2 record from before
removal. The owner resumed and reloaded the unchanged version 1 draft.
A still had one campaign and B had zero. The three campaign creation
responses across the run were 200, 404 and 404.

## Evidence and cleanup

The run recorded no uncaught page errors. Both browser contexts closed,
then cleanup deleted the two owned Clerk users. No organization was
created. Cleanup stopped the owned app and PostgreSQL instance and
confirmed the disposable directory was gone. Doctor, action and network
records, scoped reads, cleanup receipts and 46 screenshot and ARIA pairs
remain outside Git. This run excludes live delivery, Relay, campaign
approval, scheduling, publishing and production.

## Local checks

- `pnpm install --frozen-lockfile` passed with Node 24.22.1 and pnpm 12.14.0.
- `pnpm --filter @repo/web exec vitest run src/components/fastlane/goal-recovery-mounted.test.tsx`
  passed all 36 tests. The same suite also ran in the web shards.
- This worktree’s `./tools/ci/pr.sh --fast` passed install, trust, policy,
  lint and types in 93 s.

The shared `./tools/ci/pr.sh` run on the pinned SHA passed nine checks,
including the production build, in 1,000 s. Web shard 3 failed when the
actor provisioning dependency scan exceeded its 22-second preflight
limit. The suite recorded 1,010 web lint warnings and 167 informational
diagnostics.

The shared `./tools/ci/pr.sh --only web-3` rerun passed in 572 s with
the same limit. The tree comparison confirmed that application and CI
inputs matched the tested SHA, excluding only this report and generated
local hooks. Counts below use the successful shard 3 rerun once.

| Suite | Passed | Skipped | TODO |
| --- | ---: | ---: | ---: |
| Web 1 | 1,931 | 347 | 0 |
| Web 2 | 2,055 | 414 | 0 |
| Web 3 | 2,108 | 396 | 1 |
| Web total | 6,094 | 1,157 | 1 |
| Non-web workspace | 117 | 6 | 0 |

Of the 66 Planning skips, 44 campaign lifecycle tests require
`PLANNING_CAMPAIGN_TEST_DATABASE_URL`, 15 require
`PLANNING_PILOT_SOURCE_TEST_DATABASE_URL`, four require `TEST_DATABASE_URL`
and three cover opt-in offline benchmarks or native authorization.
The remaining web skips were Intelligence 265, Publishing 187, Creative
170, Performance 122, Billing 94, Advertising 86, Provisioning 43, Brand
33, Identity 29 and shared checks 62. The TODO concerns Meta callback
approval. Six Dataset history tests require a dedicated PostgreSQL target.
Skipped and TODO cases are outside this evidence.
