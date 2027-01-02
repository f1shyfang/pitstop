# Library paging and catalog readback

Partial evidence for [#437](https://github.com/f1shyfang/pitstop/issues/437), Creative C01 and C02. Tested [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b) from main. No renderer, live generation, paid allowance or synthetic producer profile was enabled.

**Draft paging passed on recovery. Artifact readback remains blocked.** Both signed-in workspace catalogs matched the disabled configuration. Intermittent server and authentication failures remain unresolved.

## Evidence boundary

Main includes the development sign-in proof [#452](https://github.com/f1shyfang/pitstop/pull/452) for #363 and the selection and approval guards [#446](https://github.com/f1shyfang/pitstop/pull/446) for #362. [#328](https://github.com/f1shyfang/pitstop/pull/328) exercised submillisecond cursor ordering and invalid IDs with controlled identity. [#303](https://github.com/f1shyfang/pitstop/pull/303) established the catalog mapping. The renderer registry merged in [#494](https://github.com/f1shyfang/pitstop/pull/494) with renderers disabled.

Creative C02 still owns #421. Draft [#502](https://github.com/f1shyfang/pitstop/pull/502) at `81b05070` exercised the route with controlled boundaries. Its changes are absent from the tested main. Repeat the signed-in comparison after integration. Through `64a3d344`, main added reports and a Publishing test. Main then reached `abb2f10d` with [#513](https://github.com/f1shyfang/pitstop/pull/513), which reads the current workspace abort signal in the Custom builder. Its controlled upload tests do not close #394. That fix was not in this browser run. The [#400 script report](https://github.com/f1shyfang/pitstop/pull/474) separately records stale script and archive gaps.

## Signed-in catalog

The [verification launcher](../../../.agents/skills/verify-slowlane/SKILL.md) copied tracked source, started owned PostgreSQL 17.12 with pgvector 0.8.0 and launched Next.js on loopback. A temporary wrapper preserved Cloud proxy and CA settings for development Clerk. Doctor confirmed the owned listener, 52 migrations and zero workspaces at launch. Node was 24.22.1 and pnpm was 12.14.0.

A temporary Playwright driver used the skill's Clerk fixture lifecycle and real sign-in form. After bootstrap, the new actor had an empty workspace list. Create a workspace in Settings, reload, match the sidebar to the owner workspace returned by the identity GET and open `/studio/create`. Wait for availability to resolve. Compare every card's actual link and reason against a fresh authenticated GET of `/api/workspaces/:workspaceId/creative/capabilities`.

The GET returned 200. The 46 distinct links matched the [F01–F08 inventory](../../slowlane/recovery/mvp-creative-visible-flow-source-plan-20261029.md) exactly. Matching by format key and mode consumed all 47 distinct rows once. Both AI tabs use key `ai`. Custom has one card and two rows with the same reason. Cards expose availability reasons. Model and option counts below come from the API. Individual controls were not exercised in every builder. Every row had `available: false`, an empty model list and an empty option list. The first literal comparison failed because `.credit-stamp` uppercases the visible text. Comparing the retained strings in the same case passed for all rows.

| Family and catalog slug | Mode | Observed unavailability and remaining artifact gap |
| --- | --- | --- |
| F01 `ai?tab=images` | `ai:image` | Image generation unconfigured. No private still or recovered output. |
| F02 `ai?tab=videos` | `ai:video` | Video generation unconfigured. No playable output or recovery. |
| F03 `slideshow` | `slideshow` | Ordered draft only. No rendered slide order or caption proof. |
| F04 `wall-of-text` | `image` | Static composition unavailable. No rendered overlay. |
| F04 `cutting-fruit`, `on-a-walk`, `netflix-documentary` | `video` | Named rendering unavailable. No timed text or template proof. |
| F05 `talking-head-ugc`, `ugc-reaction`, `product-spokesperson`, `unboxing`, `street-interview`, `notes-green-screen`, `speaking-hook`, `talking-head-green-screen`, `green-screen-mobile-app`, `news-anchor`, `ted-talk`, `podcast`, `baby-podcast`, `comment-reply`, `ask-me-a-question`, `casual-car-ride`, `yapper`, `three-takes`, `two-people-car`, `whiteboard-explainer` | `video` | Named rendering unavailable for each. No verified speaker, dialogue, product or composite effect. |
| F06 `claymation`, `lego`, `barbie`, `felt`, `talking-objects`, `talking-animals`, `talking-puppet`, `skeleton`, `studio-ghibli`, `zack-d`, `comic`, `paper-cutout`, `chalkboard`, `singing-ad`, `pixar`, `pixar-green-screen` | `video` | Named rendering unavailable for each. No verified styling, synchronized audio or compositing. |
| F07 `video-hook-and-demo`, `character-swap` | `video` | Stitching and character replacement respectively unavailable. Neither effect verified. |
| F08 `custom` | `image`, `video` | Source drafts use no generator. No private source preview or retained version proof. |

For each named rendering row the reason was the format name followed by “rendering is unavailable. You can save a draft.” These are workspace observations. No output, reload of a rendered artifact or recovery was demonstrated for any slug. F09 persona approval and training sit outside the 46 links.

## Drafts and workspace isolation

In workspace A, open AI Images, enter a unique draft title and matching prompt, then click **Save draft**. Use a fresh builder for each save. The driver used titles `Readback 01` through `Readback 26` and filled missing titles after checking the saved list. It never clicked Save and generate. Additional tabs shared the same signed-in browser context. All 26 successful variant POSTs returned 201. Read-only PostgreSQL found 26 distinct titles, all `ai:image`, in one workspace.

| Action | Observed UI and persisted result |
| --- | --- |
| Open Studio and inspect Your latest | The successful read showed 16, 15, 26, 25, 24 and 23. Drafts 15 and 16 were saved last during recovery. Order followed creation time, not title. |
| Follow Library › and click Show more | 24 became 26. Show more disappeared. The first 24 and final two IDs from the two GET pages exactly matched the 26 IDs from a separate limit-100 read and SQL ordered by `created_at DESC, id DESC`. The second page had no continuation. |
| Reload Library, expand again and open 01 | Reload restored the first 24. The oldest card reopened with its title. The variants GET matched the original prompt, “Blue ceramic cup number 1”. This verified the original draft, not later script edits or output recovery. |
| Search for `Readback` with surrounding spaces, choose Image and click Show more | The driver checked the request URL during the click. The continuation sent the cursor with trimmed `search=Readback` and `kind=image`. All 26 card titles matched the unfiltered order. |
| Change to Video, then Slideshow | Each returned an empty view for that search. All formats restored page one. These are negative controls only. |
| Search for 01 by full title, then an absent term, then clear | The older title was the only match. The absent term showed No saved drafts. Clearing restored 24. |
| After expanding, search for `Readback 1` | Ten rows matched the filtered GET in order with no Show more. Clearing restored 24 and the continuation control. |
| Create B in Settings, open Library and reload | B's GET was empty. The empty state persisted on reload. Its 47 capability rows exactly matched A's. Comparing the cards' DOM text directly in B matched the original reason strings. |
| Switch B → A in the sidebar, apply the combined filter, expand and switch back to B | A showed all 26. B cleared the search and had no cards or continuation. Reload stayed empty. Returning to A and reloading restored exactly the first 24 in order. |

The two workspaces belonged to the same disposable actor. This checks selection isolation, not access revocation. There were no uploaded media, sets or personas to page. The [Studio recipe](../../../.agents/skills/verify-slowlane/features/studio-library.md) was extended outside the repository for the catalog comparison, multi-page saves, cursor checks and switches.

## Failures and cleanup

- The first sign-in wait expired during cold compilation. Later setup attempts lost the signed-in UI during Rename or timed out waiting for workspace selection. Doctor confirmed the first workspace persisted. SQL showed the second workspace selected in the interrupted selection attempt. The final actor started with no memberships in the same isolated cluster. Each earlier identity was cleaned up before the next attempt.
- In the final browser network record, six capability reads, three draft-list reads, one media read and one Pilot read returned 500. These counts cover captured browser responses only. A failed Studio read showed **Availability unavailable** and **Workspace drafts are unavailable** with Try again. Fresh navigation later succeeded. The retry button itself was not tested. The capture also included 401s on chat, bootstrap, two list reads and one variant save. One tab showed **Workspace identity could not be loaded**. Only persisted saves counted. The driver recorded failed stages even though later checks recovered.
- Creative C01/C02 should trace the failed list and capability requests alongside Identity session refresh on a cold Studio load and verify retry without stale rows. Creative media and Pilot owners should correlate their failed reads. No root cause was established. The successful snapshots do not establish uninterrupted availability.
- Each attempt removed its owned Clerk fixtures before local cleanup. The final manifest reported cleanup, the owned scratch directory was absent, and Doctor, action, network, screenshot and ARIA evidence survived outside the repository. No external media, provider jobs or purchases were created.

## Local checks at `92c6030b`

The Cloud wrapper ran `tools/ci/pr.sh` in disposable snapshots. The only authored change is this report. Results cover the application revision above. The report was completed after the checks.

- The prescribed `pnpm --filter @repo/web exec vitest run src/components/fastlane/studio.test.tsx` passed 55/55 in 25.22 seconds after other checks finished. Four earlier standalone runs passed 54/55 and exceeded 15 seconds on the 100-selection set test. A longer diagnostic timeout was excluded from the pass. The web-2 retry also passed that file.
- The additional capability and format input tests passed 20/20. The builder suite passed 27/27 on retry after one timeout. These are controlled regressions.
- Fast passed install, trust, policy, lint and types. Standard passed those five plus build but failed all three web shards and workspace. Standard elapsed time was 12,916 seconds.

| Check | Standard passed / failed / skipped | Isolated `--only` retry passed / failed / skipped |
| --- | --- | --- |
| web-1 | 1835 / 103 / 455 | 2034 / 12 / 347 |
| web-2 | 2095 / 101 / 481 | 2256 / 8 / 413 |
| web-3 | 2025 / 122 / 496 | 2245 / 2 / 396 |
| workspace, datasets-infrastructure | 35 / 4 / 49 | 82 / 0 / 6 |

Web-3 also had one todo on each run. The first web-1 retry could not reach its disposable PostgreSQL listener. A second retry ran the tests. Workspace recovered, including 76 datasets and 27 environment tests. Skips include gated native and browser suites and cases skipped after setup failures. No skip or todo establishes acceptance.

Remaining failures include test timeouts, UI assertions, a Brand telemetry mismatch and the Identity dependency scan bound. The Creative media recovery timeout belongs with the Creative upload owner. The respective suite owners should reproduce the residual failures before review. No CI or application files changed.

## Required artifact readbacks

None of the five prerequisite reports is present at this revision. Recreate owned records in a new isolated run after the respective owners supply evidence. Keep the following checks open.

| Owner and dependency | Required comparison after reopening and reload |
| --- | --- |
| C09 #402 and #403 | Match the approved image and playable video to exact model, options, provenance and settled output. Check recovery against the original request. |
| C07 #399 | Compare saved order and retained references after a competing membership edit and archive. Reject stale selections. |
| C10 #401 | Compare uploaded and gallery persona bases after version change, revocation and archive. Draft review grants no training approval. |
| C11 #420 | Match the generated base and separate training approval to the recovered reservation and one ready model. |

These paths depend on the C04/C05 private upload proof in #394. C11 also needs reviewed-base admission in #419. To exercise independent continuations, cross the 100-record request size for Library media and sets and, separately, personas at `/studio/influencers`. Repeat workspace changes and reload for each collection.
