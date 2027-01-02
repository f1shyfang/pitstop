# Calendar verification for #390

Planning-P13 and Publishing-P05 in [#1](https://github.com/f1shyfang/pitstop/issues/1) · 28 December 2026 · tested `a690fb5e774fbfd78a5d665c41d355b249c8fae6`

**Two findings on the tested revision keep [#390](https://github.com/f1shyfang/pitstop/issues/390) open.** Opening a day with cancelled reviews reset Calendar to the current month and closed the day. Strategy → Calendar had no Key or legend on entry or on the populated month. I checked rendered text, accessible names, titles and the ARIA snapshots. The day cells distinguish planned drafts and placements by count, but there was no Key to open. This report changes no product code.

## Related work and outstanding acceptance

The tested revision already included [#257](https://github.com/f1shyfang/pitstop/pull/257). Its Calendar guard skips delivery reads for drafts. A cancelled row still triggers a read, which explains why the January 16 case below differs from the mixed day covered by #257.

The separate [day recovery change at `89ffc52f`](https://github.com/f1shyfang/pitstop/commit/89ffc52f7abf38ed3982f4c516d6384f7883225c) adds client tests for a delivery 404 with one cancelled row and with two after reload. It was outside this browser run and was absent from `main` at `15e891c239538d241191e8dbadada2243ed7f8e1`.

For #390, verify the Key on entry and on a populated month, then repeat the January 16 checks after retry and reload on the revision proposed for acceptance. Confirm that the selected month and day stay open and the rows match the persisted cancellations. Merging this report leaves both checks open.

## Setup and evidence boundary

I used the default verify-slowlane launcher, an isolated Next development checkout, a fresh loopback PostgreSQL cluster and Chromium. Doctor passed with Node 24.22.1, 52 migrations and zero workspaces. I signed in through the real development Clerk form, observed successful Identity bootstrap, created two workspaces in Settings and reloaded. The user owned both workspaces and the selected workspace matched Identity preferences. A and B below are disposable workspaces belonging only to this run.

I saved an unscheduled AI image draft through Studio. In Strategy I saved a goal, audience, five manual angles and an organic campaign draft. The following preparation ran separately from the browser checks, after verifying the run's database name, port, data directory, migrations, signed-in user mapping, selected workspace and ownership.

- A private setup script supplied a controlled account reference for the saved draft and used the Planning review service and repository to create one undated revision. It built the brief snapshot from the draft, audience and angles with synthetic account availability. This establishes a queue fixture only. It does not verify live account validation or browser submission.
- The script used the Scheduling review service with controlled account, media metadata and entitlement inputs. The stored account was disabled and had no credential. Workspace A held 109 unconfirmed dated drafts with 109 snapshots and zero Publishing approvals or jobs. Workspace B held one distinct draft on the same January day and no review campaign. No worker, live connection, Relay call, purchase, invitation or publication was involved.
- Browser reads used the running app. The independent SQL comparison joined each placement to its current snapshot by workspace, ID and revision, ordered by instant and ID. It checked each page against the selected local month, including its start and excluding the next start. I compared UTC instants, IDs, states, revisions, local dates, times, offsets, continuation and rendered grid counts. Browser diagnostics used read-only requests.

## Earlier attempts

In the first run, Previous month showed an empty November 2026 with the review queue still present. Today returned to December with the current day marked. Next month crossed into January 2027. The signed-out Calendar GET returned 401 and an A cursor on B's range returned 400 without data. The second tab read 50, 50 and 3 January rows. Manage schedule → Cancel unconfirmed review on row 50 succeeded. Re-reading the pages showed the cancellation and row 51 still in draft. Opening that day again produced a delivery 404 followed by bootstrap and a fresh Calendar request. The driver timed out waiting for row 51's editor response. I stopped that run, closed Chromium, removed the owned Clerk fixtures and verified local scratch deletion.

Each attempt used a fresh launch with the same Doctor checks and setup.

- In a second run I opened both editors in separate tabs of one context. After new bootstrap reads the original Calendar showed December again. The driver timed out looking for the first cancellation control. Neither cancellation POST was sent.
- In a third run I signed the same disposable user into a second browser context through the Clerk form. The second context cancelled row 51. SQL confirmed the new state. The driver navigated before the automatic Calendar read completed and could not read that response. Row 50 was never cancelled in that run, so the final two-cancellation assertion failed. A one-request queue interruption also failed to produce a visible Retry. I continued the independent checks below.

## Cursor retry and unexpected day closure

I repeated the setup in a fourth clean instance and signed in again through the Clerk form in a separate context with the same actor and selection. The editing session returned to December during setup, so I navigated back to January before editing. The reading session kept its original page one.

1. **Establish order.** January 2027 UTC contained 103 drafts. The first 50 ended with January 16 at 09:00. Page two began at 09:01. A group of 51 identical instants on January 23 crossed the second cursor. The editing session read 50 + 50 + 3. The signed-out 401 and cross-workspace cursor 400 repeated.
2. **Change both sides.** In the editing session I opened January 16, chose Manage schedule for the 09:01 draft and clicked Cancel unconfirmed review. Calendar automatically read page one again. I opened the 09:00 draft and cancelled it the same way. Each response identified the intended placement and SQL confirmed each cancellation. No direct status update was used.
3. **Interrupt page two.** In the reading session I clicked Load more placements with the next GET deliberately aborted in Playwright. The first 50 stayed visible with an error, Retry and the undated review. I allowed normal requests again. Retry sent the identical URL and cursor. Page two reflected the cancellation at 09:01. The already loaded 09:00 row still showed Planned draft. The final three rows exhausted the cursor. The ordered list contained all 103 original IDs exactly once.
4. **Reload.** I reloaded Calendar, returned to January, then used Load more placements twice. All 103 original IDs matched in order. Only rows 50 and 51 were cancelled. The other 101 remained drafts.
5. **Reproduce the failure.** Opening January 16 after retry briefly showed one draft and one cancellation. The cancelled row's delivery GET returned 404, bootstrap returned 200, the detail closed and the month returned to December 2026. After reload and paging, the same day briefly showed two cancellations. Two delivery GETs returned 404 and the same reset followed. Immediate and settled ARIA snapshots captured both transitions. An immediate attempt to advance again raced the refresh and the driver could not read that response. I reopened Calendar and verified all three pages again. The user loses the selected month and day even though the underlying records are intact.

## Independent failures and retries

I blocked just the queue reads on reload until Retry review queue appeared. The dated December row remained visible and the queue did not claim to be empty. After unblocking, Retry review queue returned the exact scoped brief, with no continuation. I then blocked just the next month's dated read. The queue stayed visible alongside Calendar's Retry without an empty-month claim. Unblocking and retrying returned all three January pages, including both cancellations. These were transport interruptions. No response bodies or app state were substituted.

The fourth run ended with the same 109 placements and 109 snapshots in A, exactly two released review holds and no Publishing approvals or jobs. The comparison of all 103 January SQL rows showed changes only at positions 50 and 51. IDs, revisions and instants were unchanged. The queue still matched its original brief. B still held one draft with no cancellation, approval or job.

## Calendar, queue and Library reads

The following checks succeeded in the third and fourth runs.

| Browser action | Observed result and cross-check |
| --- | --- |
| Move from January to February in UTC | January 31 at 23:59 was January's last row. February 1 at 00:00 appeared only in February. The server bounds and rows matched SQL. |
| Switch February to Tokyo and open February 1 | The same two IDs appeared at 08:59 and 09:00 with offset +09:00. Both showed the unapproved draft notice. January in Tokyo included the December 31 23:59 UTC row. Today returned to an empty December in Tokyo. The saved zone stayed UTC and reload restored it. |
| Open the undated review and reload | Its single revision-1 link matched the scoped campaign and current brief in SQL. The page showed the submitted brief and expected goal. The campaign stayed in review with the same brief ID and never appeared in a day cell. Neither browser run paged the queue. |
| Follow Library from Calendar and reload | The saved draft reopened by title. The scoped creative list and variants GETs matched the image mode and original prompt. |
| Open a January day in A and switch to B | The drawer and A's counts disappeared. B showed an empty December, an empty review queue and a single January 16 draft at 05:15 UTC with a distinct ID. B's Library showed no saved drafts and its list was empty. Reload kept B selected. Switching back restored A's December row and review. |
| Select New York, save as default, reload | The preferences PATCH succeeded. SQL showed the new timezone and an increased version. Reload used the saved preference version. December now contained both boundary records, bounded by December 1 and January 1 at 05:00 UTC. |
| Move through the 2027 DST transitions | March 14 jumped from 01:59 −05:00 to 03:00 −04:00. November 7 showed two distinct 01:30 entries, first −04:00 and then −05:00. The month bounds changed offsets as expected. Today closed the open day and restored the current December in the saved zone. |

## Local checks

- `pnpm install --frozen-lockfile` passed with pnpm 12.14.0.
- `pnpm --filter @repo/web exec vitest run src/modules/publishing/client/calendar-client.test.tsx` passed 121/121 in one file.
- `flock "$OUT/wave3-fast.lock" ./tools/ci/pr.sh --fast` passed in this worktree (79 s). Install, trust, policy, lint and types passed. Lint had warnings and informational diagnostics.
- The shared `./tools/ci/pr.sh` ran on the pinned SHA above. The comparison matched all application and CI inputs, excluding only this report and generated local hooks. The first run (1,000 s) passed install, trust, policy, lint, types, web-1, web-2, workspace and build. Web-3 failed the actor-provisioning dependency scan's 22-second preflight. The shared `./tools/ci/pr.sh --only web-3` rerun passed with unchanged limits (572 s including install).

| Suite | Passed | Skipped | Todo |
| --- | ---: | ---: | ---: |
| Web 1 | 1,931 | 347 | 0 |
| Web 2 | 2,055 | 414 | 0 |
| Web 3 rerun | 2,108 | 396 | 1 |
| Datasets, env, datasets infrastructure | 16 + 25 + 76 | 6 | 0 |

The standard run skipped gated suites including the native PostgreSQL Calendar read test and six dataset history tests. The todo concerns the Meta callback protocol. The Calendar client, embedded Calendar reads, projection, delegation and queue tests ran. No separate native, live-provider or hosted CI acceptance is claimed.

## Cleanup

For all four attempts I closed the browser contexts, deleted only the owned development Clerk organization and user, checked for pending Clerk fixtures, then ran the owned instance cleanup. The fourth PostgreSQL shutdown exceeded the first wait during its checkpoint. I retried the same manifest's cleanup with a longer wait. All four manifests report cleaned, all four scratch directories are absent, and Doctor, action results, request statuses, screenshots and ARIA snapshots remain outside Git. No credentials, session recordings or raw artifacts are included here.
