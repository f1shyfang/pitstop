# Audience identity from Radar to Strategy

On 28 December 2026, a saved draft kept its selected audience ID through a
rename, reorder, save and reload. Planning rejected all three attempts to
start a campaign with a removed, archived or foreign ID. This covers
[Intelligence-I02 and I03 in #378](https://github.com/f1shyfang/pitstop/issues/378)
for [epic #1](https://github.com/f1shyfang/pitstop/issues/1) at
[`a690fb5e774fbfd78a5d665c41d355b249c8fae6`](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6).

## Setup and evidence

A private Playwright driver extended the [workspace](../../../.cursor/skills/verify-slowlane/features/workspace-identity.md)
and [campaign](../../../.cursor/skills/verify-slowlane/features/campaign-planning.md)
recipes for the Radar drawer. Doctor passed on each fresh Next.js development
instance with 52 migrations and zero workspaces. The real development Clerk
form led to an HTTP 200 bootstrap with no workspaces. One owner created two
workspaces through Settings and confirmed each selection and role after reload.

Two initial attempts stopped at the first Radar **Done**. The audience PUT
returned 503 `PROVIDER_UNAVAILABLE` and the drawer offered **Retry Done**.
The evidence and insights reads also returned 503. The default launch omits
`INTELLIGENCE_IDEMPOTENCY_HMAC_KEY`. The first attempt to supply it lost the
launcher setting during environment filtering. For the successful fresh run,
a private Node launcher generated this key in memory only for the isolated
Next process. The app, migrations and verification helpers were unchanged.
No authentication or API responses were mocked.

All writes used the UI. The driver compared request and response IDs, selected
option values and reloaded campaign details with read-only PostgreSQL 17.12
queries against the run's two workspaces. It checked audience rows, positions,
descriptions, versions, archive flags, set versions and campaign rows. The
names below are disposable labels. Workspace B had its own **Returning readers**
at set version 2, with an ID distinct from every audience in A. All subsequent
actions took place in A.

## Radar drawer and shared audience list

| Action | Visible and persisted result |
| --- | --- |
| Open **Research audiences**. Add and describe Subscribers and Prospects. Rename Prospects to Readers and move it up. | The descriptions moved with their rows. A still had zero stored rows before **Done**. One PUT returned 200 and saved Readers, Subscribers in that order at set version 2, both at row version 1. |
| Edit the first name and description, move it down, add a third row, remove Subscribers and click **Discard**. | Both original rows, descriptions and order returned. The saved set was unchanged. |
| Add another temporary row, remove Subscribers and rename Readers. Close, choose **Keep editing audiences**, then close again and confirm **Close and discard audience edits**. | Keep editing retained the staged values. Reopening and reloading restored the original set. Neither discard path sent a PUT. Neither temporary row acquired a stored identity. |
| Rename Subscribers to READERS and click **Done**. | The drawer required different names. No PUT occurred and set version 2 remained intact. Discard restored Subscribers. |
| Stage a rename in a second tab. In Strategy, open **Your audiences** and add Travelers. Click **Done** in the older drawer. | Strategy POST returned 200 and advanced the set to 3. The stale PUT returned 409. The edit stayed visible with Done disabled. **Reload current audiences** and **Confirm reload and replace edits** restored all three saved rows. |

## Campaign identity and history

Before renaming, the owner used **Start campaign** → **Open planner** for
Readers and Travelers, and **New campaign** → **Plan for this audience** for
Subscribers. Each POST returned 200 and created exactly one version 1 draft
with its own audience ID and snapshot. In the Readers draft, selecting
Subscribers without saving left the stored reference unchanged. Selecting
Readers again and saving the incomplete draft at Angles returned 200.
Reload showed Readers on campaign version 2.

In Radar the owner renamed Readers to **Returning readers**, edited its
description, moved it down and added Editors with a description. The edits
stayed local until **Done**. One PUT returned 200 at set version 4. Reopening
and reloading showed Subscribers, Returning readers, Travelers and Editors,
with the expected descriptions and row versions 2, 2, 1 and 1. The first
three retained their IDs. All three campaign rows were unchanged.

Reopening the Readers draft from **Campaign drafts** and reloading showed
**Returning readers** selected. The option value, campaign detail
`audienceId` and stored `audience_id` all matched the original Readers ID.
Another incomplete save returned 200 and advanced the draft to version 3.
After reload the selection still matched. The stored `audience_snapshot`
preserved the original Readers label and row version 1 throughout.

## Rejected references

| Identity | Action and result |
| --- | --- |
| Removed in Radar | **Remove** left Subscribers active until **Done**. The PUT returned 200 at set version 5. After reload the row was absent from the drawer and had an archive timestamp in storage. |
| Archived in Strategy | **Archive** on Travelers returned 200 at set version 6. The separate Travelers row had an archive timestamp. After reload Strategy and Radar offered only Returning readers and Editors. |
| Foreign to A | B's same-named audience remained active in B. Its ID never appeared in A's checked selections. B retained its original set and zero campaigns. |

With A selected, the owner opened each of the three audience-specific planner
URLs and clicked **Open planner**. Each POST submitted the corresponding ID,
returned 404 `NOT_FOUND` with no data and stayed on the start page. No
“Audience not found.” message was observed within 2.5 seconds on any of these
entry pages. The rejection was evident in the response and unchanged storage.

The two existing drafts for Subscribers and Travelers remained readable.
On reload each detail GET returned 200 with its historical ID and snapshot.
The selector showed **Choose an audience** and excluded the inactive ID.
Both drafts displayed “Audience not found.” Angle and suggestion reads
returned 404. **Save incomplete draft at Angles** submitted each historical
ID and both PATCH requests returned 404 `NOT_FOUND`. A second reload
confirmed both drafts were still version 1. Across all five denied writes,
the audience sets and campaign rows in both workspaces were unchanged.
The final reload of the valid draft still selected A's Returning readers.

## Checks and cleanup

- `pnpm install --frozen-lockfile` passed with Node 24.22.1 and pnpm 12.14.0.
- `pnpm --filter @repo/web exec vitest run src/modules/intelligence/presentation/audience-client.test.tsx` passed all 16 tests.
- Local `./tools/ci/pr.sh --fast` passed all five checks in 110 seconds.
  Web lint reported 1,010 warnings and 167 informational diagnostics.
- Shared `./tools/ci/pr.sh` on the pinned tree passed nine checks including
  the build. Web shard 3 exceeded the actor-provisioning dependency scan's
  22-second limit. `./tools/ci/pr.sh --only web-3` passed with unchanged
  limits. The comparison excluded this report and generated local hooks.
  Counting each passing shard once gives 6,094 web passes, 1,157 skips and
  one Meta callback TODO. Of the skips, 1,077 were in `.postgres.` files,
  77 in other app source suites and three in social browser modes. Non-web
  packages passed 117 tests and skipped six Dataset history PostgreSQL cases.

All three runs closed the browser, cleaned up the exact owned Clerk fixtures
before local teardown, stopped Next and PostgreSQL and verified the disposable
directories were gone. Doctor records, action and network logs, readbacks,
cleanup receipts and screenshots with ARIA snapshots stayed outside Git.
The completed run retained 46 screenshot and snapshot pairs and recorded
zero browser page errors. No live Relay, research provider, invitation,
worker, paid action, approval, scheduling or production flow was exercised.
