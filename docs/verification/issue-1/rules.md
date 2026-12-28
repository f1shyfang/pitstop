# Brand voice rules and pronunciation

[Issue #374](https://github.com/f1shyfang/pitstop/issues/374) covers Brand-B03 and
the text confirmation part of Brand-B05 in [#1](https://github.com/f1shyfang/pitstop/issues/1).
Tested [8ac98ccb0cfd1410663ddaf753bd45352c365cc8](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8)
on 28 December 2026. Both lists retained their order in a fresh session.
A removed member's pending confirmation and subsequent read both returned 404.
The owner's profile stayed unconfirmed at the same revision.

## Setup and evidence

- Installed with `pnpm install --frozen-lockfile` using Node 24.22.1 and pnpm 12.14.0.
  The tracked checkout was clean. The verify-slowlane launcher copied it into
  a disposable Next development instance with its own loopback PostgreSQL cluster.
- Enabled only `VERIFY_MULTI_MEMBER=1` at launch. Before sign-in,
  `python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"`
  reported `ready-public`, the tested revision, 52 migrations and zero workspaces.
- Used the Brand multi-member recipe with a private Playwright driver and the
  repository's unchanged `verifyGuidance` helper. Two disposable development
  Clerk users signed in through the real form. Each sign-in, including a second
  owner sign-in in a fresh context, produced a successful app bootstrap (200).
  The owner created both workspaces in Settings. An anonymous GET of the primary
  Brand profile returned 401.
- All changes used UI controls. Compared rendered state after reload with
  uncached browser GETs of `/api/brand/{workspaceId}/profile`. Screenshots,
  ARIA snapshots, action records, network statuses and profile reads stayed
  outside Git. No browser page errors were recorded in the completed run.

## Brand-B03 · Do and Don't

The owner saved a name at revision 1. Each list used ten distinct numbered
phrases in ascending order. The duplicate was an uppercase version of the
first phrase with extra internal spaces.

| Action | Do | Don't |
| --- | --- | --- |
| Add the first phrase, then submit the duplicate | Revisions 2 → 3, one Do | Revisions 14 → 15, one Don't |
| Fill through ten, type a nonempty eleventh draft and reload | Revision 12, ten Do | Revision 24, ten Don't and nine Do |
| Remove the first row and reload | Revision 13, nine Do | Revision 25, nine in each list |

Both duplicate submissions returned 200 and advanced the profile revision.
Each retained the original ID, text and ordinal without adding a row. At
`10 of 10`, Add stayed disabled for the extra draft. The browser sent 22 rule
POSTs in total, including the two duplicates. Each removal sent one DELETE
for that list's first ID (200) and enabled Add for a new draft. The service
test separately exercised the above-cap validation error.

After both removals, the UI showed phrases 2 through 10 in each list. Each
saved list matched its ten-row snapshot with the first row removed and
ordinals reassigned to 0 through 8. The second removal left the Do list intact.
The owner then saved, confirmed and edited pronunciation. A newly created
second workspace had revision 0, no name, no rules and no pronunciation text.
Switching back restored the complete primary profile at revision 28.

A new Clerk sign-in for the same owner used a different session, checked in
memory. After reload, both rendered lists and all 18 persisted IDs, texts and
ordinals matched the revision 25 lists. The full profile matched the first
session at revision 28. The same list comparison passed for the accepted
member and again after revocation and the owner's final confirmation.

## Brand-B05 · Confirmation and loss of access

| UI action | Result after reload and profile read |
| --- | --- |
| Save `zee-ya`, then click “Yes, that’s right” | PUT 200 at revision 26, unconfirmed. POST 200 at 27, owner recorded, timestamp and matching fingerprint present, button disabled. |
| Change the pronunciation to `zee-yah` | PUT 200 at 28. New text persisted. The fingerprint, confirming actor and time were null and confirmation was available again. |
| Invite the second user and check profile access before accepting | The signed-in nonmember's direct profile GET returned 404. Acceptance through the invite page returned 200. The distinct member actor read the same revision 28. |
| Confirm as the member | POST 200 at 29. Both member and owner saw the same confirmed profile with the member as confirming actor. |
| Change the Brand name as owner | PATCH 200 at 30. Both users saw the new name and unchanged pronunciation. All three confirmation fields cleared and the button was enabled. |
| Click confirm as the member, then remove that member in Settings | Playwright paused the browser's pronunciation POST with action `confirm` and expected revision 30 before transmission. The owner confirmed removal, the membership DELETE returned 200 and the row disappeared. Releasing the original request unchanged returned 404. |
| Reload as the removed member, then reopen as owner | The member saw “Choose a workspace”, no Brand fields and a fresh profile GET of 404. The owner's entire profile equaled the pre-removal snapshot, still unconfirmed at 30. |
| Confirm as owner | POST 200 at 31. Reload showed the owner confirmation, matching fingerprint, timestamp and disabled button. |

The production invitation runner claimed and reconciled one local attempt.
The recipe captured its link in memory at the external email boundary.
No Clerk invitation API or email delivery was used. The pause exercised
authorization after removal, before server processing. No response was
substituted. This run covered text only. Audio, media storage, live delivery,
Relay, workers and other #1 journeys remain outside this proof.

## Local checks

- `pnpm --filter @repo/web exec vitest run src/modules/brand/presentation/pronunciation-receipt-route.test.ts`
  passed all four tests. This checks receipt handling with mocked dependencies.
- `pnpm --filter @repo/web exec vitest run src/modules/brand/application/brand-service.test.ts`
  passed 12 tests including duplicate normalization, stale revisions and the
  eleventh-rule rejection. One PDF fixture skipped because `pdftotext` was
  unavailable. The focused tests overlap the shard counts below.
- `./tools/ci/pr.sh --fast` passed install, trust, policy, lint and types in 96s.
  Web lint reported 1,010 warnings and 167 informational diagnostics.
- `./tools/ci/pr.sh` passed all ten checks in 554s, including the three web
  shards, workspace tests and production build. The figures below are from
  that run. The report was finalized afterward. The separate native CI mode and
  live provider suites were outside scope.

| Standard CI suite | Passed | Skipped | TODO |
| --- | ---: | ---: | ---: |
| Web 1 | 1,931 | 338 | 0 |
| Web 2 | 2,055 | 412 | 0 |
| Web 3 | 2,032 | 396 | 1 |
| Web total | 6,018 | 1,146 | 1 |
| Non-web workspace | 117 | 6 | 0 |

The standard web shards supply `TEST_DATABASE_URL_UNPOOLED` for PostgreSQL 18.
Of 33 Brand skips, 27 require the separate `TEST_DATABASE_URL` (13 route,
eight repository, five media repository and one refresh), one requires the
native upgrade flag, one a social database, one the public extractor opt-in,
two the PDF opt-in and one the missing PDF utility.

The remaining web skips were Intelligence 263, Publishing 187, Creative 170,
Performance 121, Billing 94, Advertising 81, Planning 66, Provisioning 43,
Identity 26 and shared auth, schema and social checks 62. These include
separately configured native and browser suites. The TODO concerns Meta
callback approval. The six workspace skips require a dedicated Datasets
history database. No skipped case counts as acceptance.

## Cleanup and rerun

The first attempt stopped after the text save because the private driver
expected an explicit null for absent audio. The profile omitted that field.
The driver accepted either representation and repeated the full matrix on
a fresh instance. Both runs closed browser contexts, deleted exactly two
owned Clerk users each (zero organizations created), then stopped their
owned app and database through `control.py cleanup`. Both manifests recorded
`cleaned`, both scratch directories were absent, and Doctor and result
records survived cleanup.
