# Brand profile saves across membership loss

[Issue #373](https://github.com/f1shyfang/pitstop/issues/373) · [Epic #1](https://github.com/f1shyfang/pitstop/issues/1) · Brand-B01, Brand-B02 and BRAND-K15

On 28 December 2026, all 15 text controls passed on
[`8ac98ccb0cfd1410663ddaf753bd45352c365cc8`](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8).
The owner's last save set revision **18**. Removing the other member prevented
both a reviewed retry and an already submitted edit from changing it. A fresh
owner session recovered the same complete profile after two workspace switches.

## Setup and evidence

- One isolated Next.js development run used PostgreSQL 17 and Chromium.
  Only `VERIFY_MULTI_MEMBER=1` was enabled. Before sign-in,
  `python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"`
  reported `ready-public`, Node 24.22.1, 52 migrations and zero workspaces.
- Two disposable development Clerk users signed in through the real form.
  Each initial app bootstrap returned 200 with the expected actor and zero
  workspaces. The owner created the primary workspace in Settings and
  opened **Brand** from the sidebar. The selected workspace matched the
  profile's workspace ID, with revision 0 and no fields.
- A private Playwright extension used the [Brand field helper](../../../.cursor/skills/verify-slowlane/scripts/brand-fields.mjs)
  and the [multi-member recipe](../../../.cursor/skills/verify-slowlane/features/brand.md#distinct-member-access-and-revocation).
  All edits used UI controls. Read-only, uncached GETs of
  `/api/brand/{workspaceId}/profile` corroborated the rendered state.
  Request pauses delayed forwarding original browser PATCHes without
  replacing responses. No sign-in, membership or Brand response was mocked.

## Field matrix on `/brand`

For every row, the owner typed a distinct draft and clicked **Cancel**.
No profile PATCH was sent and the complete profile matched the pre-edit GET.
The owner reopened the dialog, entered a different field-specific value,
and clicked **Save**. Each PATCH returned 200, the dialog closed, and a
page reload and fresh GET showed the saved text and one revision increment.

The last column records the number of characters submitted with **Save**,
one over the field limit. Each returned 400, retained the entire invalid
draft in the editor and left the complete saved profile unchanged. The
owner cancelled that draft before continuing.

| Field | Cancel at revision | Save and reload | Rejected length |
| --- | ---: | ---: | ---: |
| Name | 0 | 1 | 201 |
| What you do | 1 | 2 | 4,001 |
| Country | 2 | 3 | 101 |
| What you sell | 3 | 4 | 4,001 |
| Price point | 4 | 5 | 4,001 |
| Why they choose you | 5 | 6 | 4,001 |
| Who buys | 6 | 7 | 4,001 |
| Niche | 7 | 8 | 4,001 |
| Reviews | 8 | 9 | 4,001 |
| Figures | 9 | 10 | 4,001 |
| Stock and dates | 10 | 11 | 4,001 |
| Logo | 11 | 12 | 4,001 |
| Colours | 12 | 13 | 4,001 |
| Other links | 13 | 14 | 4,001 |
| Assets | 14 | 15 | 4,001 |

## Conflicts and membership

1. **Authorized retry.** At revision 15 the owner kept a **What you do**
   draft open. A second tab saved **Country** (200, revision 16). The
   first tab's Save returned 409. Its draft survived and the stored profile
   kept the new country and prior description. **Reload current version**
   fetched revision 16 and rendered the new country and current saved value.
   Save was disabled. **Apply my draft to the reviewed version** enabled
   Save without writing. The retry sent `expectedRevision: 16` and returned
   200. All 15 values matched revision 17 after reload and after visiting
   Support and returning through the Brand sidebar link.
2. **Membership control.** The owner invited the second test user in Settings.
   The local delivery runner claimed and reconciled one attempt through an
   in-memory email adapter. The link remained in memory. No Clerk invitation
   request or email was sent. Before acceptance the invitee's profile GET
   returned 404. After **Accept invitation** (200), the distinct member
   saw all 15 values and read the owner's complete revision 17.
3. **Same-field conflict.** The member clicked Save on **What you do**.
   With that revision-17 PATCH paused, the owner saved a different value
   for the same field (200, revision 18). Forwarding the member's PATCH
   returned 409. The member's draft survived. Both readers saw the owner's
   value and the other 14 fields were unchanged. Reloading the current
   version displayed the owner's new value with Save disabled. Applying
   the draft explicitly enabled Save and left revision 18 unchanged.
4. **Removal before retry.** A second member tab submitted **Country** at
   revision 18. With that request paused, the owner confirmed **Remove
   member** in Settings (DELETE 200) and the member row disappeared.
   The first tab then retried the reviewed draft with `expectedRevision: 18`
   and received 404. Forwarding the pending Country PATCH also returned
   404. Fresh member reads before and after reload returned 404. Reload
   showed **Choose a workspace** and zero Brand field buttons. The owner
   reopened Brand and reloaded. All fields and the full profile still
   matched the revision-18 read taken before removal.

## Fresh session and workspace boundary

A new browser context signed in again as the owner. The Clerk user matched
and the session differed. Bootstrap returned 200 with one workspace.
Opening Brand showed all 15 values, and the full read matched revision 18.

The owner created a second workspace through Settings. Its selected ID
differed, the Name control showed **Add name**, none of the first workspace's
values appeared, and the profile had no fields at revision 0. The other
user had never joined this workspace and received 404 on its profile GET.
Switching back via the sidebar restored the primary selection and all 15
values. The owner repeated the round trip using **Switch** in Settings,
reloading Brand in each workspace. The secondary profile stayed empty at
revision 0 and the primary profile again matched revision 18 exactly.

## Reconciliation and cleanup

The profile network log contained 18 successful PATCHes, 15 validation
errors, two conflicts and two access denials. Four profile GETs returned
404 as expected. No uncaught page errors were recorded. The browser closed
before exact-owned Clerk cleanup deleted both test users. No organizations
were created. The launcher stopped the owned app and PostgreSQL cluster.
The manifest reported cleanup complete and the disposable directory was
absent. Doctor, action and network records, readbacks, and 68 screenshot
and ARIA pairs survived outside Git.

Logo and Assets were text controls only. This run covers the canonical
profile destination and membership checks. Private media, rich onboarding
imports, live email, Relay and other live providers were outside scope.
All epic deferrals remain unchanged.
