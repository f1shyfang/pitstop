# Organic campaign draft recovery

**Partial result for [#387](https://github.com/f1shyfang/pitstop/issues/387).**
The saved draft survived every conflict, workspace switch and access check.
Two recovery paths lost unsaved format, pace and caption choices. PLANNING-C11
remains open.

Tested on 28 December 2026 at
[`a690fb5e774fbfd78a5d665c41d355b249c8fae6`](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6)
for [epic #1](https://github.com/f1shyfang/pitstop/issues/1).
Only this report changes in the evidence branch.

## Reproducing the two losses

1. **Follow the conflict alert.** Two member tabs opened Format and pace
   at v6 and selected slideshow, twice daily and captions off. In another
   session the owner saved video, daily and captions on through v8.
   Save and continue in each stale tab returned 409 `CONFLICT`. Both tabs
   retained the unsaved choices and displayed “Campaign changed. Reload
   to keep both edits.” There was no visible Reload current campaign
   button. Reloading one tab in Chromium showed video, daily and captions
   on, with no confirmation. The three local choices were gone.
2. **Tab through the end of the page.** In that freshly loaded v8 tab,
   select slideshow, twice daily and captions off again. Starting on the
   Spoken captions switch, press Tab through the remaining controls and
   back into the document. After ten Tab presses and one new app bootstrap,
   the pressed buttons were video and daily, and the switch was on.
   No save or discard was requested. The campaign GET still matched v8.
   This occurred on a current version, independently of a stale save.

In the other tab, Back also returned 409 against v6. All three rejected
PATCHes left v8 unchanged. Using Tab, Shift+Tab and Enter to reach
**Refresh research** exposed **Reload current campaign**. Its discard
dialog offered **Keep editing**, which preserved all three choices but
left the old version in the editor. **Discard and reload** explicitly
restored v8. The member had to re-enter the three choices to save v9.
That manual recovery does not satisfy lossless conflict recovery.

## Outstanding acceptance for #387

[PR #332](https://github.com/f1shyfang/pitstop/pull/332) covered saved
account versions across reload and Back. [PR #167](https://github.com/f1shyfang/pitstop/pull/167)
protected unsaved edits during research changes. Neither check establishes
that unsaved Format and pace choices survive the two paths above.

Keep [#387](https://github.com/f1shyfang/pitstop/issues/387) open for
PLANNING-C11. On a revision with a recovery fix, repeat both paths separately.
After a 409, follow the alert using the keyboard and verify that the member
can reconcile and save without retyping or silently overwriting the owner's
changes. On a current draft, verify that tabbing out and back preserves all
three choices without writing to the server. Record the revision and scoped
readbacks for each retest.

## Saved choices and resume

The owner created two workspaces in Settings, saved the goal “Reach urban
readers” in Strategy and used New campaign → Add audience → Plan for this
audience for “City readers”. The list grew from zero to one draft at v1.
Five new manual angles were automatically checked. After deselecting them,
the owner chose creation positions **3, 1, 5, 2, 4**. Save and continue
stayed disabled below five selections.

The driver used keyboard focus traversal and Enter for planner buttons and
Space for Spoken captions. For every successful campaign PATCH it checked
the expected version, HTTP 200, a one-version increment and an uncached,
workspace-scoped campaign detail GET. All twelve reads kept the same draft,
goal, audience and ordered angle IDs, with empty account references and
no review brief.

| Clause | Browser actions and persisted result |
| --- | --- |
| Planning-P07 | Save and continue reached Where it runs at v2. Organic → Save and continue reached Accounts at v3. Back saved v4 and Organic remained pressed after reload. Continue saved Accounts at v5, then Format and pace at v6. Accounts explicitly reported no organic connections. |
| Planning-P08 | The owner saved video / daily / captions on with Back to Accounts at v7. Reload, continue and reload again showed those choices at v8. After the conflict checks above, the member saved slideshow / twice daily / off at Review v9. Reload and Back to v10 preserved all three controls. |
| Planning-P08 and P09 | The member chose mix / three weekly / on and continued to Review v11. Save draft persisted v12. Reload and the owner's Strategy list link both opened the same review. Submit brief for review was disabled. |
| Planning-P09 | With v12 open, the owner switched to the second workspace. The scoped GET and keyboard Try again both returned 404. Campaign unavailable replaced the editor, the audience disappeared, and Strategy and the list GET showed no drafts. Switching back and opening the v12 list link restored the review. Reload and the member's separate list link matched it. |

The review showed the goal and audience above, then West, North, Central,
East and South pitch with their corresponding “Walk through district”
descriptions in order 3, 1, 5, 2, 4. The remaining fields were organic,
Accounts “Not set”, mix, `three_weekly` and On.

## Access controls

Before joining, the second signed-in user received 404 with no data for
both campaign detail and list. After UI acceptance the distinct member
resumed v6 and later saved the changes above. From v12 the member used Back
to save Format and pace at v13, then selected slideshow / twice daily / off
without saving. The owner removed the member in Settings (DELETE 200).
The still-open editor's keyboard Save and continue sent the pending v13
edit and received 404 `NOT_FOUND`. The editor disappeared. Both fresh
reads returned 404, and reloading the campaign showed Choose a workspace
without the audience or controls. The owner reopened and reloaded the only
draft. Its full detail still matched v13, including mix / three weekly / on.

## Environment, evidence and cleanup

A private Playwright driver extended the [campaign recipe](../../../.cursor/skills/verify-slowlane/features/campaign-planning.md)
and [multi-member recipe](../../../.cursor/skills/verify-slowlane/features/brand.md#distinct-member-access-and-revocation).
Doctor passed before driving the isolated Next.js development app with
PostgreSQL 17.12, 52 migrations and zero workspaces. Both development
Clerk users signed in through the real form in separate Chromium contexts.
Each initial app bootstrap returned 200 with no workspaces. Only
`VERIFY_MULTI_MEMBER=1` was enabled. The local delivery runner claimed and
reconciled one invitation using the in-memory email adapter. No external
invitation or email was sent. No app response was mocked. Paid, Both,
provider connections, Relay, submission, approval and publishing were
outside this check.

The completed run retained 44 screenshot and ARIA pairs, action records,
network statuses and scoped reads outside Git. There were no page exceptions.
The browser recorded 132 aborted requests. All campaign writes had observed
responses. The only HTTP errors were the three conflicts and seven expected
404s. Two earlier setup runs stopped on a Home link locator and a forward
Tab loop during workspace setup. Both were rerun from fresh instances.
Across all three runs, browser contexts closed, exact-owned Clerk cleanup
removed six users (no organizations created), then each local app and
database was stopped. All three manifests reported cleanup, the disposable
directories were absent and the evidence remained.
