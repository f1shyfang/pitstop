# Brand and Radar competitor records

**Partial evidence for #377 and #1.** Radar hid a stale observation but still counted
it without explaining why it disappeared. The shared competitor lifecycle and
membership checks passed.

Tested on `a690fb5e774fbfd78a5d665c41d355b249c8fae6`.
This report covers Intelligence-I01, Intelligence-I04 and BRAND-K9 in a disposable
Next development instance with real development Clerk sign-in and isolated PostgreSQL.
Doctor found 52 migrations and zero workspaces before sign-in. The owner created
the workspace through Settings. Anonymous GETs for competitors and Radar returned 401.

## One list across both surfaces

The private Playwright driver used Brand → Competitors and Radar → Your competitors
(including the Add competitor shortcut). After each step it reopened and reloaded
both pages, reopened the Radar drawer, and compared rendered counts, ordered names,
sites and descriptions with the workspace competitors GET and PostgreSQL.
A and B denote distinct UUIDs compared in full across reads. The Radar overview
also showed the active count and the owner's target versions.

| Owner action | Result | Active rows after reload |
| --- | --- | --- |
| Open both pages, then cancel a new Brand entry | Empty on both, no write | 0 |
| Add North Birch in Brand with a website, description and page mapping | POST 201 | 1 · A v1 |
| Cancel a new Radar entry | No write | 1 · A v1 |
| Submit the existing site with different case and a trailing slash in Radar, then stop retrying | POST 409, no duplicate | 1 · A v1 |
| Add South Elm in Radar without a page mapping | POST 201 | 2 · A v1, B v1 |
| Cancel edits to B in Brand and A in Radar | Neither draft persisted | 2 · A v1, B v1 |
| Edit B in Brand, including its site, description and page mapping | PATCH 200, Elm Studio | 2 · A v1, B v2 |
| Edit A in Radar, including its site, description and page mapping | PATCH 200, Birch Studio | 2 · A v2, B v2 |
| Choose Remove, then cancel confirmation and close the editor for A in Brand and B in Radar | No DELETE | 2 · A v2, B v2 |
| After the membership and history checks below, edit A in Brand | PATCH 200, Birch Revised | 2 · A v3, B v2 |
| Remove B in Radar and confirm | DELETE 200, B archived at v3 | 1 · A v3 |
| Remove A in Brand and confirm | DELETE 200, A archived at v4 | 0 |

Both archived rows remained in PostgreSQL. Two historical observations still
referenced A at v2. The active GET and both reloaded lists were empty.

## Membership and denial

Two development Clerk users signed in through the real form in separate Chromium
contexts. The app resolved different actors. The local invitation runner claimed
one attempt and captured the link in memory. No Clerk invitation or email was sent.

1. After bootstrap and before invitation acceptance, the second user received
   404 for both the list and Radar. Acceptance through the UI returned 200.
2. The member read A v2 and B v2 after reopening and reloading both surfaces.
   Add and the rows were disabled, with owner-only guidance. Radar omitted
   the Add competitor and Refresh ads buttons.
3. The owner opened A in a separate Brand tab and changed the name without
   saving. The owner transferred ownership to the invitee in Settings (200).
   The workspace detail GET confirmed the original owner now had the member
   role. Saving the held edit returned 403. Both rows and versions were
   unchanged in SQL and on both reloaded pages.
4. Transfer back returned 200. The invitee again had read-only access.
   After removal in Settings (200), both fresh GETs returned 404 and the
   rows disappeared on reload. The owner's two records were unchanged.

## Radar reads and stale results

For each row below the driver checked initial navigation, **Reload Radar** and
a full page reload against the workspace Radar GET. It compared the latest job
and result IDs independently with the controlled history and checked that no
refresh was open. The first two cases had no jobs. For the remaining cases,
the driver inserted six terminal legacy job records and corresponding inputs,
batches and observations as applicable into the attested disposable database.
These are synthetic read fixtures. All competitor and membership changes came
from UI actions. No app responses or sign-ins were mocked.

| State or action | Observed on all three reads |
| --- | --- |
| Empty workspace | `no_competitors`, 0 active, “Add a competitor to use Radar” |
| A v1 mapped, no provider | `configuration_unavailable`, 1 active, “Research is unavailable”. Selecting A left Refresh ads disabled. |
| Failed job without history | `failed`, “Research failed”, no successful result |
| Completed empty batch | `zero_results`, “No ads returned”, 0 delivered. Only this case showed the zero-result message. |
| One observation for A v2 | `observations`, one visible finding with target v2, evidence revision 1, capture and observation times |
| Later failure | `failed_previous_results`, previous finding and last success time retained under “Previous research findings” |
| New successful batch | Current finding and updated success time returned |
| Edit A to v3 in Brand | GET marked the v2 observation stale. The excerpt disappeared. Radar still showed `observations` and “1 delivered observations · 0 unavailable”. |
| Failure after that edit | “The latest refresh failed” and “Previous research findings are shown separately.” No previous finding was visible. The count stayed at 1 delivered and 0 unavailable. |
| Archive both targets | 0 active, no excerpt and 0 delivered. The failure and previous-findings message remained. |

**Finding on `a690fb5e`.** The stale record was withheld, but the panel gave no stale
label or explanation for the missing result. This leaves the
[AC2 stale-label requirement](https://github.com/f1shyfang/pitstop/blob/a690fb5e774fbfd78a5d665c41d355b249c8fae6/docs/slowlane/feature-planning/intelligence/prd.md#L33)
unmet on the tested revision. The [legacy projection](https://github.com/f1shyfang/pitstop/blob/a690fb5e774fbfd78a5d665c41d355b249c8fae6/apps/web/src/modules/intelligence/infrastructure/drizzle-repository.ts#L2378)
flags stale rows and counts them as delivered. The [client filter](https://github.com/f1shyfang/pitstop/blob/a690fb5e774fbfd78a5d665c41d355b249c8fae6/apps/web/src/modules/intelligence/presentation/competitor-radar.tsx#L700)
drops those rows while the [footer](https://github.com/f1shyfang/pitstop/blob/a690fb5e774fbfd78a5d665c41d355b249c8fae6/apps/web/src/modules/intelligence/presentation/competitor-radar.tsx#L1252)
uses the snapshot counts. This finding concerns legacy history. The Pilot
delivery ledger was outside this run.

## Remaining acceptance for #377

A separate [Radar recovery change](https://github.com/f1shyfang/pitstop/commit/3ca7e5e9133d7ce4f2a0cce92f8c619441c3d164)
adds stale-result messaging and component coverage for a failed refresh.
The browser run above predates that change. Keep #377 open until a follow-up
run on a revision containing the fix verifies the edit, failed refresh and
archive across initial navigation, **Reload Radar** and a full page reload.
Check that stale excerpts stay hidden, the panel explains unavailable findings,
counts agree with visible results and a failure never claims to show missing
history. Record the tested revision and compare the UI with the legacy GET.

## Isolation and cleanup

The private driver extended the verify-slowlane multi-member recipe. The Next
process received an ephemeral local Intelligence idempotency key for writes.
Radar reported missing research and erasure keyrings, Meta configuration,
durable worker and competitor policy. No research request was submitted, and
the only Intelligence writes observed in the browser were competitor actions.
No live research, worker, Relay, payment or external delivery was exercised.

Two earlier attempts stopped before completing the matrix. The first create
returned 503 when the launcher override was lost. The next run queried access
before the second actor finished bootstrap and received 409. The final fresh
run set the launcher override after the environment helper and waited for
successful bootstrap. It completed the matrix with no page errors. The stale
display finding above comes from the recorded panel text and ARIA snapshots.

All three runs closed browser contexts and removed their exact owned Clerk
fixtures before stopping Next and PostgreSQL. Six disposable users were removed
in total. No organizations were created. Each manifest confirmed cleanup and
the absence of its scratch directory. Doctor, action and network records,
screenshots and ARIA snapshots remain outside Git.

## Local checks on the original application revision

- Node 24.22.1 and pnpm 12.14.0. `pnpm install --frozen-lockfile` succeeded.
- `pnpm --filter @repo/web exec vitest run src/modules/intelligence/presentation/competitor-radar.test.tsx`
  passed all 54 tests in one file. These component cases use controlled inputs.
- `./tools/ci/pr.sh --fast` passed install, trust, policy, lint and types in 115 seconds.
  Biome reported file-size warnings.
- The shared `./tools/ci/pr.sh` run on the SHA above took 1,000 seconds.
  Install, trust, policy, lint, types, web-1, web-2, workspace and build passed.
  Web-3 exceeded the 22-second actor-provisioning dependency scan deadline.
  `./tools/ci/pr.sh --only web-3` passed in 572 seconds with the same limits.
  The tree comparison excluded only this report and generated local hooks.
  The shared run did not test the Markdown report.

| Suite counted once | Passed | Skipped | TODO |
| --- | ---: | ---: | ---: |
| Web 1 | 1,931 | 347 | 0 |
| Web 2 | 2,055 | 414 | 0 |
| Web 3 rerun | 2,108 | 396 | 1 |
| Workspace packages | 117 | 6 | 0 |

Of the 1,157 web skips, 1,118 were in files named for PostgreSQL, integration or
native testing, three in Social browser suites and 36 in other suites including
Brand, Creative, Identity, Pilot capacity and schema checks. The TODO covers the
approved Meta callback. The six package skips require the dedicated Dataset
history database. Skips and TODOs supply no acceptance evidence.
