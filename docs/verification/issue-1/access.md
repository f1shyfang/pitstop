# Workspace access during demotion and removal

[Issue #366](https://github.com/f1shyfang/pitstop/issues/366) · [Identity-I6](https://github.com/f1shyfang/pitstop/issues/1) · IDENTITY-12

At [8ac98ccb](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8), a rename already waiting in PostgreSQL returned **403** after ownership transferred. A waiting goal save returned **404** after membership removal. The original owner reloaded the same saved name and goal. Neither rejected write added an audit event.

## Scope of the evidence

The signed-out 401s cover workspace detail and rename. The goal checks used signed-in sessions, including B's session after removal. This run did not test signed-out goal requests or establish access behavior on later revisions. Acceptance of other consumers and the deferred checks in #1 remains open.

## Setup and controls

The isolated multi-member recipe ran on Node 24.22.1, pnpm 12.14.0 and PostgreSQL 17.12. Doctor verified the owned Next.js listener, landing page, revision, all 52 migrations and zero initial workspaces. Two separate Chromium contexts signed in through the real development Clerk form. Both bootstrap requests returned 200. The application actor IDs and Clerk sessions were distinct.

A created a private workspace and a shared workspace through Settings. Only A ever belonged to the private one. A saved a Brand name in the shared workspace and checked it after reload. A then invited B through Members. The local production delivery runner claimed and reconciled one attempt. The external email adapter captured the link in memory. No external invitation or message was sent. B accepted through the UI and saw the same Brand name.

The checks used workspace detail and rename at `/api/identity/workspaces/{id}` and the Strategy goal at `/api/planning/objective?workspaceId={id}`. Every save came from a rendered form. The foreign control below changed only the destination of one browser request. No authentication or application responses were simulated.

| Action | Route and UI result | Persisted check |
| --- | --- | --- |
| A tried a blank name and cancelled a different edit, then saved a valid name and goal. | Blank input disabled Save. Cancel preserved the original. Both saves returned 200. | Workspace stayed at v1 on cancel. Reload and SQL confirmed the new name at v2 and goal at v1. |
| B opened Home before accepting. | Workspace and goal GETs each returned 404 `NOT_FOUND` without data. | After acceptance, B read both with 200 and had the member role. |
| B opened Workspaces, then changed the goal in Strategy. | Rename was absent. Save returned 200. B reloaded Strategy and A reopened Home. | Both saw the updated goal. SQL showed two members, workspace v2 and goal v2. |
| A transferred ownership to B while another A tab submitted Save name. | Transfer returned 200. The waiting PATCH returned 403 `FORBIDDEN`. The editor disappeared. A's same session read the member role with 200 and submitted a second open rename form for another 403. | B read the owner role. SQL showed B as owner at workspace v3, both memberships and unchanged name and goal. |
| B targeted A's private workspace. | A detail GET as a member of the shared workspace returned 404. Once B owned the shared workspace, Playwright redirected a Save name PATCH from that form to the private workspace path. It returned 404 `NOT_FOUND`. | Both workspace snapshots were unchanged. The private one remained at v1 with one member and three audit rows. |
| B opened a rename form and transferred ownership back to A. | Transfer returned 200. B read the member role again. | SQL showed A as owner at v4, both memberships and goal v2. |
| A removed B while B submitted Save goal. | DELETE returned 200. The waiting PATCH returned 404 `NOT_FOUND`. B saw Choose a workspace, including after reload. | Only A remained. Workspace v4 and goal v2 retained the exact saved values. |
| B retried in the same signed-in session after removal. | Fresh workspace and goal GETs, a second open goal form and the earlier rename form all returned 404 without data. The editors disappeared. | A reloaded Strategy and read both resources with 200. The name and goal matched SQL. |
| A clicked Save name in one tab and Sign out from the account menu in another. | A Chromium breakpoint paused the save before dispatch. After sign-out the detail GET returned 401. Resuming the PATCH returned 401 `UNAUTHENTICATED` without data. Home redirected to a usable sign-in form. | Both SQL snapshots still matched, including versions, memberships and audit counts. |

## Transaction and audit evidence

For each race, a separate connection briefly took a `SHARE` lock on `identity_audit_events` in the owned database. It changed no rows. With the transfer or removal waiting to append its audit event, the other tab submitted the save. In both cases `pg_stat_activity` and `pg_blocking_pids` showed the membership transaction blocked on the audit table and the save blocked behind that transaction at `SELECT … FROM identity_workspaces … FOR UPDATE`. Releasing the lock allowed the membership change to commit before the save checked authority.

The [rename handler](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/apps/web/src/modules/identity/application/workspaces.ts) and [Planning objective handler](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/apps/web/src/modules/planning/infrastructure/identity-runtime.ts) use the [AppTx membership check](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/apps/web/src/lib/auth/workspace.ts). The pending goal update had already passed Planning's route-level membership check. The observed wait and subsequent 404 exercise the second check inside the transaction. Signed-out requests stopped at the authentication boundary.

Read-only SQL checked the following six shared-workspace audit rows in order, including actor kind `user` and exact metadata. Actor aliases replace identifiers.

| Action | Actor order | Metadata per event |
| --- | --- | --- |
| `identity.workspace.renamed` | A | `{"fields":["name"]}` |
| `planning.objective.updated` | A, B | `{"fields":["text"]}` |
| `identity.ownership.transferred` | A, B | `{}` |
| `identity.member.removed` | A | `{}` |

The total across all shared-workspace audit actions moved from 11 after B's goal save to 12 and 13 after the transfers, then 14 after removal. It stayed at 14 through sign-out. The selected events contained no edited values in metadata.

## Verification and cleanup

The focused `service-workspace-provenance.test.ts` suite passed all four cases. The native wait observations above came from the browser run. The private driver extended the [workspace recipe](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/.cursor/skills/verify-slowlane/features/workspace-identity.md) and [two-user fixture](https://github.com/f1shyfang/pitstop/blob/8ac98ccb0cfd1410663ddaf753bd45352c365cc8/.cursor/skills/verify-slowlane/features/brand.md).

An initial run timed out because the response listener still expected the original URL of the foreign PATCH. A fresh run with the corrected listener completed the matrix. It recorded no page exceptions. All 88 aborted API requests were GETs. Every asserted write returned a response. The completed run retained 20 screenshot and ARIA pairs, network and action records, Doctor and cleanup receipts outside Git.

For each run, browser contexts closed and exact-owned cleanup deleted two development users and zero organizations before stopping Next.js and PostgreSQL. Both manifests reported cleanup complete and both scratch directories were absent. Live Relay, external delivery, other providers, production and paid operations were excluded. This evidence covers the workspace and goal paths above. Other consumers of the shared contracts remain outside this check.
