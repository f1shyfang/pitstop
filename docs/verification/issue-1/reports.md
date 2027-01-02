# Analytics and Home across workspaces

Partial verification for [#433](https://github.com/f1shyfang/pitstop/issues/433), Performance-P1 and P8 in #1. Tested [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b). The [journey inventory](../../slowlane/recovery/mvp-operations-journey-inventory-20261029.md) defines a saved report as reopening the dashboard with its filters. Analytics remembers rolling range and platform in the same tab for the actor and workspace. Home starts at seven days and Analytics at 28. File export is outside the inventory.

## Isolated browser checks

Used the verify-slowlane launcher with PostgreSQL 17.12, pgvector, Node 24.22.1 and pnpm 12.14.0. The temporary launcher wrapper preserved Cloud proxy and CA settings for Clerk, with loopback local. Doctor verified the owned listener, 52 migrations and zero workspaces at launch. Doctor counted six existing workspaces from earlier disposable users before the final run, whose new actor started with none. No worker, provider profile or source seed ran.

The temporary Playwright driver extended the authenticated harness. Each signed-in run used a new disposable development Clerk user and new UI-created workspaces on the same isolated database. The app's bootstrap POST returned 200. After creating and renaming A, reloading, creating B and switching through both Settings and the sidebar, the selected name survived reload. The read-only workspace list identified both owner memberships. Request paths matched those workspace IDs.

### Home

For December 27, 2026 through January 2, 2027 inclusive (UTC), Home initially requested all platforms. Selecting YouTube issued a new scoped GET. Blocking only the browser's summary request during Refresh removed the previous totals and exposed Retry. Unblocking and clicking Retry, then Refresh, produced two successful YouTube reads. Switching to B and back to A issued separate all-platform reads. All six successful summaries showed five missing metrics with null values and `no_source`, including spend. No download event fired.

### Analytics and saved filters

| Action | Rendered state and fresh readback |
| --- | --- |
| Open A, change 28 days to seven, then select YouTube | Three separate successful measurement reads. The last returned the same UTC interval as Home. Views, likes, comments, impressions and spend showed “No active source” with partial coverage and missing freshness. |
| Block only the Analytics measurement GET in Chromium and click Refresh | The dashboard removed the totals and asked for a refresh. Unblocking the request, clicking Refresh and refreshing again returned two new seven-day YouTube results. The browser supplied no substitute response. |
| Reload A in the same tab | Seven days and YouTube remained selected. A fresh scoped GET returned the same missing metrics. |
| Switch to B, choose 90 days after recovery and reload | B started at 28 days and all platforms. The saved 90-day all-platform view read October 5, 2026 to January 3, 2027 UTC, end exclusive, before and after reload. |
| Switch back to A | Seven days and YouTube returned. After recovery the request used A's workspace ID and the December 27 start again. |

Both switches produced HTTP 500 on Analytics and Sources. Each time the dashboard showed a load error without the previous totals. One explicit dashboard Refresh restored the scoped measurement (200). This did not retry Sources. B's 90-day reload also returned 500 on Consent while the report succeeded. Five of the final run’s six PostgreSQL lock timeouts on `SELECT … FROM identity_workspaces … FOR UPDATE` clustered around those five failed requests. The later timeout remains unattributed. These are observations under concurrent local CI load. The lock holder and production impact are unknown.

In a separate signed-in attempt the decisions request on Analytics and Planning requests on Home returned 401. Both views replaced the workspace content with “Sign in to continue” and no download fired. This covers interrupted authentication only. No membership was revoked.

Across the final run, ten successful Analytics reads and six Home reads matched the expected workspace paths. All eight seven-day YouTube responses for A matched on range, totals, series, coverage, freshness, completeness, unmapped records, currencies and sources. Empty series provide no revision to compare. The browser recorded zero downloads. A separate chat read returned 401.

### Failed attempts and limits

- The first sign-in exceeded the form helper's wait during cold compilation. A Doctor recheck also timed out. Doctor passed again before driving a new user with longer waits.
- In the first signed-in run, Analytics returned HTTP 200 for the default 28-day measurement but conversions returned 500. PostgreSQL recorded a lock timeout on `identity_workspaces` during a locking read. The dashboard showed a load error. The driver stopped that check before Refresh. The Performance and Identity owners should reproduce concurrent cold reads and trace the workspace lock before attributing the failure to a specific handler.
- Taking the entire browser offline showed Home's Retry. Reconnection triggered another bootstrap and an all-platform read before the driver could click Retry. The targeted request block above isolates the failed read without changing connectivity or supplying a response.
- The next Analytics check timed out at 20 seconds while the workspace was loading. The subsequent driver waited for the selected workspace before reading filter controls.

Each of the five disposable users had a successful Clerk cleanup record before local cleanup. After closing the browsers and clearing owned Clerk fixtures, the launcher stopped its Next.js process group and PostgreSQL cluster. The scratch directory was gone. Doctor, network and action records, screenshots and ARIA captures remained outside the repository.

## Controlled regressions

Reran the three Vitest suites under `apps/web/src/modules/performance/client`. All 140 tests passed without skips. These exercise the changes reviewed in [#305](https://github.com/f1shyfang/pitstop/pull/305) (`1642f225`) and [#312](https://github.com/f1shyfang/pitstop/pull/312) (`07ff3c52`) with controlled responses.

| Suite | Actions and negative controls |
| --- | --- |
| AnalyticsDashboard (55) | Changed filters while reads were pending. Late successes and errors did not replace current results. A mismatched interval failed. Malformed preferences in B did not restore A's filters. |
| HomeSummary (7) | Rejected the wrong interval, retried through a network failure and recovered a measured zero. A stale report kept partial subtotals and USD and JPY definitions separate. Checked 28 days of YouTube from October 5 to November 2, 2026 UTC, end exclusive. Switching to denied B aborted A's refresh and hid A's zero even when the generation was reused. |
| analytics-sync (78) | After 403 or 404, explicit Refresh made the second read without a sync write. Demotion disabled the visible Queue sync button. Remount restored seven days of YouTube with a fresh read. Another actor started at 28 days and all platforms. |

## Remaining evidence

[#432](https://github.com/f1shyfang/pitstop/issues/432) needs existing approved organic and paid access from #422 and #428. The unavailable Advertising panel in [partial evidence #500](https://github.com/f1shyfang/pitstop/pull/500) provides no paid revision. The #432 owner must first verify exact source subjects, provider metadata and original revisions through refresh and recovery. Controlled source sync in #190 (`360a17b9`) cannot supply those revisions.

Then repeat with the same actor, workspace, platform and half-open UTC interval. Compare series and boundary revisions, coverage, freshness, totals and currency buckets on Analytics, reloaded Analytics and Home. Challenge a pending populated read with access loss and a workspace change. Check the visible data and requests before and after retry, including the absence of downloads. Keep #1 deferrals in place.
