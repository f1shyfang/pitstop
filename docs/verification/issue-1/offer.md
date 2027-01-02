# Brand offer rollover and authenticated snapshot captures

On [a690fb5e774fbfd78a5d665c41d355b249c8fae6](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6),
the open Brand tab switched to **Expired** at the controlled UTC boundary.
The saved offer stayed at revision 3. Planning and Creative included the exact
offer one millisecond before expiry and omitted it at and after expiry.

## Evidence and remaining acceptance

These observations apply to the pinned run above. For [#1](https://github.com/f1shyfang/pitstop/issues/1),
Brand-B04 covers the UTC fallback rollover. Authenticated reads, reloads
and SQL confirmed that expiry changed eligibility while the saved offer
remained intact. For Brand-B13, the driver compared 13 Planning and Creative
snapshot pairs saved in private files. Their hashes verify those files only.

**Open follow-up · [#375](https://github.com/f1shyfang/pitstop/issues/375).**
Durable downstream retention remains unverified. To complete that check,
read back the original snapshots from an application-saved Planning brief
and Creative generation record after editing the Brand, archiving the
product and clearing the offer. Compare those stored originals with their
initial contents and with fresh captures at each step.

## Authenticated setup

On 28 December 2026 the [isolated launcher](../../../.cursor/skills/verify-slowlane/SKILL.md)
started a disposable Next development server and PostgreSQL cluster.
`python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"`
reported the pinned revision, 52 migrations, zero workspaces and `ready-public`.
Only development Clerk was enabled. A private Playwright driver used the
repository's form sign-in helper and a fresh disposable user. Clerk Organizations
was disabled. The app's bootstrap returned 200 with no workspace. Creating a
workspace in Settings and reloading returned the same actor, one owner workspace
and the correct selection in the sidebar. An anonymous GET of its Brand context
returned 401 without data.

All Brand changes used the UI. After reload the driver compared the rendered
state with uncached, authenticated profile and context GETs and read-only SQL
on the owned cluster. The completed run recorded 85 Brand GETs and ten Brand
writes, all 200, and no browser page errors.

## Brand-B04 · Three exact reads

The owner saved the Brand name, added a text product in Products and saved
`2 for 1 — code: SAVE  NOW!` through **2030-12-31**. The two spaces between
SAVE and NOW survived reload. The UI showed Active and the UTC fallback.
The driver left Brand open and issued three independent context GETs. A
process-local Node clock controlled the Brand repository's context read.
Each response's own `observedAt` had to equal the requested instant. No
browser or HTTP response was supplied by the driver.

| Observed UTC | Context | Planning and Creative | Saved profile and SQL |
| --- | --- | --- | --- |
| 2030-12-31 23:59:59.999 | Exact wording, expires at midnight | Both include the dated offer | Revision 3, original wording and date |
| 2031-01-01 00:00:00.000 | Promotion and expiry null | Both omit the offer | Same revision, wording and date |
| 2031-01-01 00:00:00.001 | Promotion and expiry null | Both omit the offer | Same revision, wording and date |

## Brand-B04 · Open-tab refresh

The explicit GETs above do not update the rendered page. For each timer
check the driver clicked **Refresh Brand context** once, left an unsaved offer
edit in the form and observed Chromium's automatic GETs. The tab kept the
same navigation time origin. No Brand write or further click triggered expiry.

- **Stepped server clock.** The initial response observed 23:59:53.000 UTC.
  The tab's own timer fetched context at 23:59:59.999, still active. After
  that response the driver advanced the clock to 00:00:00.000. The next
  automatic GET reported no promotion. The tab displayed Expired.
- **Advancing server clock.** A constant offset placed the initial read at
  23:59:51.298. The clock then advanced with elapsed time. Chromium refreshed
  once, at 00:00:00.181. The page showed Expired about 8.97 seconds after
  the initial response. This measured request timing separately from the
  exact comparison at midnight.

Both transitions kept the unsaved wording and date. A deliberate reload
at +1 ms restored the saved wording and showed Expired. Chromium timers,
Clerk and the host clock ran normally. The run used UTC fallback throughout.

## Brand-B13 · Fresh captures and driver-saved originals

For each of 13 reads the driver checked the browser session's active status
and user with the development Clerk Backend API. It matched the bootstrap
actor and selected workspace to the stored user and preference, then called
`requireWorkspaceInTransaction` for the owner on a repeatable-read transaction.
In that transaction it passed the current revision to the production
[Planning campaign capture](../../../apps/web/src/modules/planning/infrastructure/brand-snapshot-runtime.ts)
and [Creative source resolver](../../../apps/web/src/modules/creative/infrastructure/generation-access.ts).
The standalone process pinned capture time to the observed context instant.
These calls exercised the server adapters directly, outside the Next request
handler. No quote, generation, Relay request or provider call was required
for the captures.

| UI action and persisted result | New snapshots in both consumers |
| --- | --- |
| Save Name at revision 1, add a product at 2 and save the dated offer at 3 | Original name and product. The dated offer followed the boundary above. |
| Edit Name and reload at 4 | New name, same product, expired offer omitted |
| Remove only the last day and save at 5 | Original wording active again with no end date. Context had no expiry. |
| Replace the wording at 6 | Exact replacement including internal double spacing, no last day |
| Click Remove on the product at 7 | SQL retained the archived row. The active list, context and both captures had zero products. The replacement offer remained. |
| Click No offer at 8 and reload | No saved promotion, no current promotion and no offer in either capture |
| Restore wall time, save the offer through 2000-01-01 at 9 and reload | Expired in the UI. SQL retained the text and date. Both captures omitted it. |
| Click No offer again at 10 and reload | Saved and current promotion empty, product still archived, both captures empty of offers |

At every read both version 2 snapshots matched, including their content
hashes. A request for the preceding revision failed with Planning
`VERSION_CONFLICT` and Creative `GenerationConflictError`. The driver
reopened all earlier serialized pairs at each subsequent read and compared
their full bytes by SHA-256. It evaluated the originals with Planning's
promotion expiry check and Creative's in-transaction revalidation. The
original dated pair still contained its exact text and product after expiry,
edits, archive and clear. Planning flagged the original as expired and
Creative rejected reuse at midnight, while the new captures passed.

After cleanup, independent recomputation of all 26 content hashes yielded
nine distinct values. The two active revision 3 captures shared one hash.
All four expired revision 3 captures shared another. Reopening each pair
and projecting the Creative text locally reproduced the corresponding
saved name, active products and eligible wording.

The captured originals came from the real adapters. The application did
not store them in brief or job rows in this run. Planning review requires
a connected account. A Studio draft alone does not exercise a Brand-backed
generation request. No populated producers, connected accounts, paid actions,
live providers beyond development authentication, workers or messages were
enabled. [#349](https://github.com/f1shyfang/pitstop/pull/349) was read-only
context. Both of its test files stayed unchanged.

## Pinned run checks and cleanup

- Node 24.22.1 and pnpm 12.14.0. `pnpm install --frozen-lockfile` passed.
- `pnpm --filter @repo/web exec vitest run src/modules/planning/application/brand-snapshot.test.ts`
  passed all six tests.
- `./tools/ci/pr.sh --fast` passed install, trust, policy, lint and types
  in 130 seconds. Web lint reported 1,010 warnings and 167 informational diagnostics.

Four earlier attempts stopped on driver checks. One compared live objects
to deserialized JSON, two failed to apply the clock and one advanced it
more than once within a request. The completed run compared serialized bytes
and canonical hashes and stepped the clock between observed responses.
Only that run supplies the results above.

All five runs closed Chromium and deleted the exact owned development user
before local cleanup. Each launcher stopped its own Next server and PostgreSQL
cluster. Each manifest was marked cleaned and its scratch directory was gone.
Doctor, action, network and cleanup records remained outside Git, along with
20 screenshot and ARIA pairs from the completed run and the earlier failure
records.

## Historical shared local CI

The tree comparison for the shared `./tools/ci/pr.sh` run matched the tested
SHA above, excluding only this report and generated local hooks. Install,
trust, policy, lint, types, web-1, web-2, workspace and build passed. Web-3
exceeded the 22-second actor-provisioning dependency scan deadline. The
unchanged `./tools/ci/pr.sh --only web-3` retry passed. Counting only the
successful attempt for that shard gives these totals.

| Check | Passed | Skipped | TODO |
| --- | ---: | ---: | ---: |
| Web-1 | 1,931 | 347 | 0 |
| Web-2 | 2,055 | 414 | 0 |
| Web-3 retry | 2,108 | 396 | 1 |
| Workspace packages | 117 | 6 | 0 |

Of the 1,157 web skips, 1,081 were in files with `postgres` in the path,
one additional skip in a native suite, three in browser suites, 36 in other
integration suites and 36 in remaining suites. The TODO concerns the approved
Meta callback. The six package skips were in dataset history PostgreSQL tests.
These checks overlap the focused run. Skips and the TODO supply no acceptance
evidence.
