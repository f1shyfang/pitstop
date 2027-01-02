# Studio persona drafts and base review

Refs #401 and #1 (Creative-C10). Private media remains blocked by #394.

## Scope and setup

Tested [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b) with Node 24.22.1, pnpm 12.14.0 and PostgreSQL 17.12 with pgvector. The [isolated launcher](../../../.agents/skills/verify-slowlane/SKILL.md) copied the clean checkout. The temporary launch wrapper retained the Cloud proxy and CA for Clerk and excluded loopback. Doctor verified the owned listener, landing page, all 52 migrations and zero initial workspaces. No optional producer fixtures, storage credentials, model access or workers were enabled.

A temporary Playwright driver extended the workspace and Studio recipes for the unmapped Influencers page. It used the development Clerk form and test OTP in a fresh Chromium context. The app's bootstrap POST returned 200. From empty Home, the user opened Settings, created a workspace and reloaded. The workspace GET confirmed the owner role. All writes below used UI controls. Readbacks used the same workspace and the launcher's own database.

## Browser observations

| Owner action | Result after the action and reload |
| --- | --- |
| Open `/studio/influencers`, choose New influencer and enter age 17 | Save was disabled. The workspace had no persona, media, quote or job rows. |
| Set age 30, choose Woman, enter Iris and Coastal, then save and reopen from the reloaded list | POST returned 201. Detail GET returned 200. The same row retained the four values at version 1 with one create audit event. The editor required base review and marked training unavailable. |
| Open version 1 twice in the same session. Enter Stale in one tab and Mountain in the other. Save Mountain first. | Unsaved changes disabled archive. PATCH returned 200. The row advanced to version 2 with Mountain and one update audit event. |
| Save Stale from the older tab, then choose Reload saved persona | PATCH returned 409. The editor retained the stale text but disabled editing, saving and archiving. The row and audit count did not change. Reload restored Mountain and version 2 with base review still required. |
| Reopen version 2 after a full page reload and choose Refresh images | The editor showed Mountain. The media GET returned 200. The gallery reported no verified images, with no selection or base confirmation available. |
| Choose Upload base image with a run-owned 512 × 512 PNG | The upload POST returned 503. The editor said “Private media upload is not configured.” No media row appeared. |
| Reopen after upload failure, choose Archive persona, then Keep persona and reload | The profile remained active at version 2. Detail returned 200 with `training.available=false`. No archive event appeared. |
| Choose Archive persona again and confirm | DELETE returned 200. The reloaded list was empty and detail returned 404 `NOT_FOUND`. The same row had an archive timestamp at version 3. Its audit history contained exactly one create, one update and one archive. |

The second tab still listed Iris before refresh. Opening that stale entry returned 404 and removed the row. Reloading the second tab also showed no saved personas.

Throughout the observed lifecycle, the base ID, media version, review time, training job and artifact stayed null. Training status stayed `draft`. The workspace had zero Creative jobs and quotes. These observations cover an unreviewed profile only.

## Separate regression evidence

The required `persona-workspace.test.tsx` run passed 36/36. Three additional persona cases passed in the Studio, media runtime and PGlite deletion suites (65 unrelated tests filtered). The component checks use controlled responses for preview and exact review. [#161's original review](../../slowlane/backend-completion-20261211/w05-persona-draft-review.md) also separates controlled media from live acceptance. [#201](https://github.com/f1shyfang/pitstop/pull/201) covers recovery of previously submitted training jobs. New training admission remains deferred.

The native `pilot-storage-runtime.postgres.integration.test.ts` suite passed 20/20 on both core runs. With controlled media and real PostgreSQL, a wrong media version returned 409. Exact review advanced version 1 to 2 and reloaded with training unavailable. Stale edit, review and archive returned 409. Editing cleared review at version 3. A fresh review allowed archive at version 4, and detail then returned 404 with zero jobs recorded. Separate tests covered pagination and locked quoted profiles. These results do not establish the browser upload, preview or revocation paths.

## Local checks

The fast gate passed. The full local runner used the report tree committed as `1af5ffb7` on the browser source above. The following results predate this verification summary. Main later reached `64a3d344` with eight other reports and a Publishing scheduling test change. No persona or private media code changed in that interval.

| Check | Local outcome |
| --- | --- |
| Install, trust, policy, lint, types, workspace and build | Passed. Workspace suites had 185 passes and six skipped dataset history PostgreSQL cases. |
| Web 1 | One PGlite pool teardown exceeded 15 seconds. The isolated `--only web-1` rerun passed 2,046 with 347 skipped. |
| Web 2 and 3 | Passed 2,264 and 2,247 respectively, with 413 and 396 skipped. One Advertising Meta connections case remains TODO. The standard environment omits separately gated native suites. |
| Supplemental `--only core` | Publishing lease suite hit a statement timeout. On rerun that suite passed. Advertising remote stop then read fence 0 instead of 1 at `remote-stop.postgres.integration.test.ts:1161`. Later groups did not run. The Advertising owner should isolate the claim timing and rerun core. |

The combined run remains red. Separate reruns do not establish a clean full run.

## Remaining checks and ownership

The [#394 branch report at 631d4170](https://github.com/f1shyfang/pitstop/blob/631d4170c2709e475bed9a9d133782c50dfc80cf/docs/verification/issue-1/media.md) also records failed uploads. Its evidence is separate from this run. [#452](https://github.com/f1shyfang/pitstop/pull/452) resolved the Clerk prerequisite. [#495](https://github.com/f1shyfang/pitstop/pull/495) changed decoder provisioning checks and did not establish private upload readiness.

[Draft #506](https://github.com/f1shyfang/pitstop/pull/506) documents that the unchanged app requires private R2 and that the Cloud host failed the Bubblewrap decoder requirements. Michael confirmed there is no approved configuration to reuse. The shared transport test did not establish a browser upload. No populated media or provider outcome is claimed here.

1. The #394 Creative media owner needs to demonstrate an approved isolated multipart upload, sandboxed decode, ready image, private preview and cleanup. The default launcher omits storage keys. The read-only producer fixture cannot demonstrate this upload.
2. The #401 verifier should use the owner UI with both a fresh upload and an existing gallery image. Reopen after each change. Match the preview and confirmation to the exact media ID, media version and persona version. Check that only confirmation records review, that editing invalidates it, and that a stale confirmation cannot restore it.
3. The Creative media owner should identify the supported way to revoke an uploaded source. The persona editor exposes no such control. Revoke a reviewed source, reload and check that stale selection, preview and review cannot authorize reuse. Repeat archive on that profile. At every boundary compare detail, audit, training fields and job and quote counts. Preserve the training and other deferrals in #1.

## Evidence and cleanup

The retained screenshot and ARIA pairs include `owner`, `underage`, `reload1`, `dirty`, `conflict`, `recovered`, `reload2`, `gallery`, `upload`, `after-upload`, `cancelled`, `reload3` and `old-list-open`. The driver retried two field locators by accessible role. Browser diagnostics recorded 28 aborted requests and no page exceptions. The API trace contained no base review, training, job or quote request.

The browser closed before the exact-owned Clerk cleanup passed. The launcher then stopped its Next.js process and PostgreSQL cluster. The scratch directory was absent. Doctor, action records, readbacks, network diagnostics and 28 capture pairs survived outside Git.
