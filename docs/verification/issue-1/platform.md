# Publishing-P09 · Platform request receipts

On 28 December 2026, an owner and a member each saved ten platform requests
through Settings. Each author’s exact replay returned the original receipt. Neither
actor could retrieve the other's requests. This checks
[#427](https://github.com/f1shyfang/pitstop/issues/427) against the
[Publishing-P09 clause in #1](https://github.com/f1shyfang/pitstop/issues/1)
at [`a690fb5e774fbfd78a5d665c41d355b249c8fae6`](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6).

## Setup and delivery boundary

A private Playwright driver extended the [connections recipe](../../../.cursor/skills/verify-slowlane/features/publishing-connections.md)
and [multi-member recipe](../../../.cursor/skills/verify-slowlane/features/brand.md#distinct-member-access-and-revocation).
The isolated Next.js development instance used PostgreSQL 17.12 and only
`VERIFY_MULTI_MEMBER=1`. Doctor reported `ready-public`, 52 migrations and
zero workspaces at launch. Three disposable development Clerk users signed
in through the real form in separate Chromium contexts. Each had a successful
app bootstrap and a distinct application actor.

The owner created the shared workspace in Settings and invited the second
user through Members. The production invitation runner claimed one attempt
and reconciled it as accepted. The recipe replaced the external email adapter
with an in-memory capture. The invitee opened the local link and accepted
through the UI. A third user created a separate workspace. No Clerk invitation
or email went out. Platform requests used the application's own local save
path with no delivery provider.

## From Settings to a saved request

For each row the actor opened Settings and clicked the named link, then
**Request a
platform**. They selected each choice and entered distinct details. **Save
request** stayed disabled with blank details. For Other it also stayed
disabled until the platform name was filled. Each count below represents
five separate UI submissions.

| Actor | Settings link | Choices exercised | Saved | Reloaded | Identical replay |
| --- | --- | --- | ---: | ---: | ---: |
| Owner | Integrations | TikTok, Instagram, YouTube, LinkedIn, Other | 5 | 5 | 5 |
| Owner | Account setup | TikTok, Instagram, YouTube, LinkedIn, Other | 5 | 5 | 5 |
| Member | Integrations | TikTok, Instagram, YouTube, LinkedIn, Other | 5 | 5 | 5 |
| Member | Account setup | TikTok, Instagram, YouTube, LinkedIn, Other | 5 | 5 | 5 |

Each save returned HTTP 200 with `saved: true`, `sent: false`, a request ID
and the UI command key. The form confirmed “Platform request saved. Nothing
was sent.” For each of the four Other saves, Chromium dropped the response
after the server returned 200. **Retry exact platform request** sent the
same body byte for byte and returned the same receipt. No response was
fabricated.

After every full reload, reopening the form showed the actor's latest five
requests or fewer, newest first. Each history GET matched the stored IDs,
platforms and timestamps and reported `sent: false`. No details, custom
names or keys appeared in the summaries. The rendered list matched each
platform and timestamp. After reload, the driver resubmitted the original
UI body in the signed-in browser to the same workspace's
`/api/publishing/workspaces/{id}/requests` endpoint. All 20 returned the
original receipt. Changing only the details under the same key returned
409 in every case.

## Receipt isolation

All access challenges used the actual signed-in context for that row.
The replay checks reused the other actor's complete UI command, including
its original key. Each rejected response omitted receipt data.

| Actor and action | History and replay result |
| --- | --- |
| Invitee before accepting | History and all ten owner commands returned 404. |
| Member after accepting | History returned 200 with an empty list before the first member save. All ten owner commands returned 409. Adding the owner's actor ID to the history query returned 400. |
| Owner after the member's saves | Both Settings links still showed only the owner's last five summaries. All ten member commands returned 409. Querying by the member's actor ID returned 400. |
| Owner of a separate workspace | Shared history and all 20 shared commands returned 404. The shared owner also got 404 reading the separate workspace's history. |
| Member after the owner used Members → Remove → Remove member | The open form's **Refresh recent platform requests** returned 404. After reload the app showed “Choose a workspace” without a request button or history. A fresh GET and all 20 commands, including the former member's own ten, returned 404. |

The owner reopened Integrations after removal and still saw the original
owner summaries. Read-only SQL checked the database after each save and
replay pair and again after removal.
There were exactly 20 rows in `publishing_platform_requests`, 20 matching
`publishing_commands` receipts and 20 `publishing.platform.requested`
audit events. The stored actor, workspace, details, platform, timestamp,
command key, receipt and custom name matched the original submissions.
Each audit matched the actor and target and contained only platform metadata.

## No activation

Before and after the journey the owner's capacity read showed zero used
and zero held out of five slots. Accounts and recoverable flows were empty.
The UI continued to show no connected accounts. SQL showed zero accounts,
OAuth flows, vault entries, connection results, policies, placements, jobs
and attempts throughout. The only Publishing POSTs went to the request
endpoint. The run used no social providers, publishing workers, Relay,
spend or live publication.

## Run history and cleanup

The first attempt stopped after removal because the driver expected a
longer heading than the app's “Choose a workspace”. The second attempted
the pre-acceptance GET before app bootstrap completed and received 409.
The completed run used the actual heading and waited for the invitee's
successful bootstrap and empty Home before the first access check.

No uncaught page errors occurred. The completed run recorded four deliberate
response drops and 133 aborted background GETs for account, capacity, flow,
Pilot and identity data. No request-history GET was aborted. Doctor,
action and network records, database counts, cleanup receipts and 76
screenshot and ARIA pairs for the completed run remain outside Git.

Each attempt closed its browser contexts, removed its exact owned Clerk
fixtures and then stopped its Next.js and PostgreSQL instances. Cleanup
confirmed deletion of three, two and three test users respectively, no
organizations created and all three disposable directories gone.

## Local checks

Tested `a690fb5e774fbfd78a5d665c41d355b249c8fae6` with Node 24.22.1
and pnpm 12.14.0. The frozen install and
`pnpm --filter @repo/web exec vitest run src/modules/publishing/client/platform-request-focus.test.tsx`
passed with 21 of 21 tests. This worktree's `./tools/ci/pr.sh --fast`
passed install, trust, policy, lint and types in 110 seconds.

The shared `./tools/ci/pr.sh` baseline used that same commit. The tree
comparison excluded only the evidence report and generated hooks. In
1,000 seconds, nine checks passed including the production build. Web
shard 3 exceeded the 22-second limit on its actor-provisioning
preflight. The shared `./tools/ci/pr.sh --only web-3` rerun passed in
572 seconds with unchanged limits. Web lint reported 1,010 warnings and
167 informational diagnostics.

| Suite | Passed | Skipped | TODO |
| --- | ---: | ---: | ---: |
| Web 1 | 1,931 | 347 | 0 |
| Web 2 | 2,055 | 414 | 0 |
| Web 3, rerun | 2,108 | 396 | 1 |
| Non-web packages | 117 | 6 | 0 |

Of the 1,157 web skips, 1,077 were in `.postgres.` files. The other 80
covered database or schema checks (73), social browser modes (3), PDF
checks (2), S3 (1) and public website extraction (1). The TODO concerns
approval of the Meta callback. The six non-web skips were Dataset history
PostgreSQL tests. These counts include the successful third shard once.
