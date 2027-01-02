# Workspace onboarding and selection with 102 choices

[Issue #364](https://github.com/f1shyfang/pitstop/issues/364) covers Identity-I3 and
Identity-I4 in [#1](https://github.com/f1shyfang/pitstop/issues/1). On
[`8ac98ccb0cfd1410663ddaf753bd45352c365cc8`](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8),
two concurrent submissions of one create intent produced **one workspace**.
Both the member at position 101 and the owner at position 102 could be selected
and reopened. Removing the selected membership restored the earliest remaining
workspace on reload. A stale tab could not undo that recovery.

## Setup and evidence

The isolated multi-member launcher ran Next.js in development with Node
24.22.1, pnpm 12.14.0 and PostgreSQL 17.12. Before sign-in, Doctor verified the
owned process and listener, landing page, all 52 migrations and zero workspaces.
A private Playwright 1.64.1 driver extended the workspace recipe in Chromium.
It used the development Clerk form in separate browser contexts. Bootstrap
results came from the app's own POSTs. Read-only queries checked the run's
database directory and compared the UI and GET responses with persisted rows.

The first actor created the first and last workspaces through the UI. To stay
within two free Pilot slots per actor, 50 other disposable owners each created
two workspaces and invited the first actor through Settings. The production
delivery runner used the recipe's in-memory email adapter. The first actor
opened each local link and clicked **Accept invitation**. All 100 acceptances
returned 200 and produced distinct member rows. Before each acceptance, the
same actor's direct workspace read returned 404. No email or Clerk invitation
was sent. No live Relay, paid action or other provider was enabled.

## Identity-I3 · Empty account and concurrent creation

| Action | Observed result and persistence |
| --- | --- |
| Sign in, open Home, follow **Create a workspace**, then reload `/home/new`. | Bootstrap returned 200 with zero choices. Settings showed **No workspaces**. The setup form survived reload, the list GET was empty and the stored selection was null. |
| Submit spaces, then enter a padded name and submit. | Spaces produced no create POST. Playwright interrupted the first named submission at the network boundary. The form displayed an error, retained the draft and enabled retry. |
| Click **Create workspace** again without changing the name. | Playwright forwarded the held UI request with the page's same-origin and JSON metadata while releasing the browser retry. Both carried the same trimmed name and operation ID. PostgreSQL reported a blocked backend during the race. Both real POSTs returned 200 with the same workspace ID and owner summary. |
| Check the resulting Home view, reopen Workspaces and reload. | Home showed **What should we work on?** and the **Message Guido** textbox. SQL counted one workspace, one membership, one matching `workspace_create` operation and one `identity.workspace.created` event. The sidebar and disabled **Current workspace** control agreed with the owner row and the stored preference at version 2 on both reads. |

## Identity-I4 · Paging, switching and revocation

Positions below follow membership join time and workspace ID. The app loads
continuations automatically. A separate read-only traversal of
`GET /api/identity/workspaces` followed the returned cursors until exhaustion.
The ordered IDs, names and roles matched SQL. Each expected choice appeared
once with its role in Settings.

| Action | Observed result and persistence |
| --- | --- |
| Reopen after 100 joins, then create workspace 102 and switch back to the first via the sidebar. | The initial bootstrap supplied 100 rows and a cursor GET supplied one. With 102 choices, reload returned 100 plus two. The first workspace was current at version 4. The independent list returned pages of 25, 25, 25, 25 and 2, comprising two owner and 100 member choices. |
| In Settings, switch to owner choice 102, reload, then switch back through the sidebar and reload. | Both preference PATCHes returned 200. The detail GET and stored selection matched 102 at version 5 and the first workspace at version 6. With 102 selected, bootstrap included the selected owner alongside the first 100. Fetching the two remaining rows still yielded exactly 102 unique choices. |
| Read the list with a malformed cursor and a cursor dated February 30. | Both returned 400 with no workspace data. Another signed-in owner saw only its two workspaces and received 404 for the first actor's private workspace. |
| Switch to member choice 101, reload, then return to the first owner choice via the sidebar and reload. | Both PATCHes returned 200. At version 7 the member selection survived the same 101 plus two overlap, with 102 distinct rows. The detail GET confirmed member access and Rename was absent. At version 8 the original owner selection and enabled Rename returned. |
| Leave a second tab at version 8. Select 101 again, reload, then remove the member from the owning account's People section. | Selection returned 200 and persisted at version 9. Removal returned 200. SQL showed 101 memberships left and the old selection still stored at version 9. A fresh read of the removed workspace already returned 404. |
| Reload the affected tab, then click **Switch** for the removed choice in the stale tab. | Bootstrap repaired the selection to the earliest remaining membership at version 10. The list ended with one row on page five, with two owner and 99 member choices overall. The stale PATCH returned 409. Both tabs dropped the removed row and showed the first workspace. Reload kept version 10, the removed workspace still returned 404, and its owner retained both choices and the original selection at version 3. |

## Earlier attempts and cleanup

Five preliminary runs stopped before completing the matrix. Two forwarded
requests lacked required origin or JSON metadata (403, then 415). Creating a
third workspace as one actor reached the Pilot limit (409). Opening consecutive
links on the same acceptance screen timed out before the second POST. An
extra OPTIONS warm-up returned 401. The completed run used the original JSON
content type and same-origin metadata, separate owners, navigation through
Workspaces between links and one initial route warm-up. No page errors or
unplanned retries were recorded in that run.

The completed run retained 133 screenshot and ARIA pairs, action records,
network statuses, readbacks and lifecycle logs outside Git. The first 49
temporary owner contexts were closed and their exact Clerk fixtures deleted
as setup progressed. Final cleanup closed the remaining browser contexts
and deleted the last two owned users. Organizations were disabled. Across
all six runs, cleanup accounted for all 67 disposable users, including
exact-ID recovery after the acceptance timeout. That interrupted run lacked a
final result file. Each local cleanup followed auth cleanup, stopped the owned
Next and PostgreSQL instances and left a cleaned manifest with the disposable
directory absent.

## Local checks on the tested revision

- `pnpm install --frozen-lockfile` passed. The requested
  `pnpm --filter @repo/web exec vitest run src/components/fastlane/settings.test.tsx`
  passed all 10 tests with no skips.
- `./tools/ci/pr.sh --fast` passed all five checks in 89 seconds.
- `./tools/ci/pr.sh` passed all ten checks in 758 seconds, including the
  production build. Lint reported 1,010 warnings and 167 informational
  diagnostics. No check needed a rerun.

| Test group | Passed | Skipped | TODO |
| --- | ---: | ---: | ---: |
| Web shard 1 | 1,931 | 338 | 0 |
| Web shard 2 | 2,055 | 412 | 0 |
| Web shard 3 | 2,032 | 396 | 1 |
| Other workspace packages | 117 | 6 | 0 |

Of 1,146 web skips, 1,070 were in files named for PostgreSQL, three in
Social browser harnesses and 73 in other suites, including repository,
storage and extractor checks. Identity contributed 26 skips across the two
Pilot creation suites, actor preferences, service provenance, Settings
preferences and invitation creation. The dedicated native database targets
were outside this standard run. The TODO concerns Meta callback approval.
All six package skips were in Dataset history's PostgreSQL suite. No skipped
case counts as browser proof. Results apply to the linked source revision.
