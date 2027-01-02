# Creative revision through scheduling

Partial evidence for [#424](https://github.com/f1shyfang/pitstop/issues/424) on [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b). Creative-C12, Publishing-P03/P04 and CREATIVE-AC11 remain open. There is no authenticated placement ID to hand off to [#425](https://github.com/f1shyfang/pitstop/issues/425).

## Local regression evidence

The following checks use independent fixtures. A Creative version identifies the source, a distribution content revision selects a caption and annotation for that source, and a placement revision identifies the schedule being approved. Matching one does not establish the other two.

| Action | Observed result and boundary |
| --- | --- |
| Edit a linked draft and read it back before review | In `application/linked-drafts.test.ts`, the repository returned the selected caption, distribution revision ID and content digest. Review used the same draft ID at expected revision 2. Confirmation used the returned revision and digest and invoked retention. The Creative adapter supplied controlled inputs. |
| Edit the schedule after review or change the selected variant during review | In `client/schedule-placement.test.tsx`, edits to Caption removed the review snapshot and sent no confirmation. A late response could not restore the previous variant's review. An expired review could be replaced without changing the intended fields. These are component checks. |
| Change a dependency between review and confirmation | In `application/scheduling.test.ts`, changing the account fingerprint, campaign version, brief, source provenance, immutable storage version or disclosure policy produced a conflict. Expiry and snapshot mutation also prevented approval. None of these changes demonstrates actual source revocation. |
| Confirm twice, then exercise rescheduling and cancellation in separate cases | PGlite recorded one approval and one job on confirmation replay. Rescheduling kept the placement ID, moved to draft revision 2 with a null approved digest and retired the old job with zero attempts and reason `rescheduled_before_claim`. A separate sequence confirmed revisions 2 and 3 and cancelled revision 3. A retention release failure rolled back cancellation. |
| Change Calendar display zone and challenge local times | Calendar reads used the current snapshot and preserved the stored schedule across display zones. Domain tests rejected Sydney's spring gap, required a fold offset and checked Lord Howe's half-hour fold. The execution deadline stayed 15 elapsed minutes after each Sydney fold choice. |

Reproduce from the repository root with Bash. The required component suite passed 39 tests. The second command passed 204 tests across seven files.

```sh
pnpm --filter @repo/web exec vitest run src/modules/publishing/client/schedule-placement.test.tsx
pnpm --filter @repo/web exec vitest run src/modules/publishing/{application/{linked-drafts,scheduling}.test.ts,infrastructure/{calendar-read,draft-detail-contract}.integration.test.ts,domain/{approval,time}.test.ts,client/placement-editor.test.tsx} --maxWorkers=2
```

The seven Creative `infrastructure/distribution-media.test.ts` tests passed with controlled transactions, including rejection of missing disclosure and a forged caption. The selected Settings test `uses initial version zero for the first member edit` passed with a mocked request containing only `expectedVersion: 0` and `tiktokAiLabel: true`. These separate checks leave the effect of optional labels on the same persisted placement unverified.

### Reconciliation with main

[PR #503](https://github.com/f1shyfang/pitstop/pull/503) changed the PGlite clock in the confirmation expiry tests while the initial checks ran. On [64a3d344](https://github.com/f1shyfang/pitstop/commit/64a3d3444e7e21d049baf5512d229ad08408df95), the required component suite passed again (39/39), and `application/scheduling.test.ts` passed 91/91 with one worker. At the exact review deadline the updated test reached retention, refused confirmation and never invoked the post reservation. No application or launcher code changed between these revisions. The [Calendar report](calendar.md) uses controlled unconfirmed drafts and leaves cancelled-day navigation open. It does not supply a confirmed placement for this run.

## Native PostgreSQL checks

On [295e97e6](https://github.com/f1shyfang/pitstop/commit/295e97e6bbbd8fd098e5c6a54d0dd6bea5efd7bf), the native gate and its isolated `--only linked-draft` rerun each passed all ten [generated revision tests](../../../apps/web/src/modules/publishing/infrastructure/generated-content-revision.postgres.integration.test.ts). They use disposable PostgreSQL and controlled external transports. They do not demonstrate a private upload, live dispatch or real entitlement.

- SQL rejected forged digests, immutable content revision edits and mismatched snapshot or retention bindings. The cancellation case matched the active distribution hold to the selected revision ID and content digest. The review hold was already released.
- With optional storage configuration removed, cancellation returned the same placement at revision 2. The distribution hold was released, fixture usage moved from zero used and one held to zero used and zero held, and the operation was cancelled. The job ended with `cancelled_by_member` and no effect start. Replay returned the same result and holds, preserved the generation proof and made zero publication calls in this case.
- The [linked workflow](../../../apps/web/src/modules/publishing/infrastructure/linked-draft-workflow.postgres.integration.test.ts) passed 17/19 initially and 18/19 on rerun. The two-destination case again returned 400 (“Choose a future publishing time”) at confirmation before the author-removal check. The first review uses a three-second lead truncated to seconds. Publishing test owners should stabilize the fixture clock across both reviews and confirmation, preserve the production future-time check and rerun the case. The later controlled publication group did not run.

The full core gate stopped in Advertising. A separate run used the repository's disposable PostgreSQL 16 setup and the scheduling group from `tools/ci/brand-core.sh`. The first extraction omitted extension setup and the fixture refused all three suites. Restoring the normal vector and pgcrypto setup on a fresh database gave 13/13 across scheduling, draft edit and draft list. Competing confirmations produced one winner with exact job replay. Reschedule, cancellation and claim ordering were checked in both directions. This focused result does not clear the core gate.

## Isolated browser run

Used the [scheduling recipe](../../../.cursor/skills/verify-slowlane/features/publishing-scheduling.md) with the default empty database and `VERIFY_FOCUS=studio,planning,publishing`. The temporary Cloud launch wrapper preserved the environment's proxy and CA settings for Next.js, and Chromium used the proxy with loopback bypassed. No app routes or authentication responses were replaced. No producer, rescheduling, live AI or worker opt-in was enabled.

| Action | Observation |
| --- | --- |
| Launch a fresh copy and run Doctor | Doctor reported `ready-public` on the tested revision with Node 24.22.1, PostgreSQL 17.12, 52 migrations and zero workspaces. |
| Sign in through the development Clerk form, create and rename a workspace, reload and switch between two workspaces | The application's bootstrap returned 200. The renamed workspace survived reload and the workspace list readback matched. Both selection entry points passed. |
| Save a Studio image draft and find it in Library | Draft search passed. Private video preview stopped at the missing ready-media prerequisite. No generation was requested. |
| Create an audience and campaign, persist five angles and resume the draft | Planning displayed “No organic accounts are connected.” The submit button stayed disabled. Approval was blocked and the follow-up Calendar journey could not find “Brief approved”. |
| Attempt the Publishing journey | The harness stopped before opening the schedule form because there was no producer baseline. The focused drive failed. There was no review, confirmation, reschedule or cancellation in the browser. |
| Check the manifest-owned loopback database before teardown | After matching the PostgreSQL data directory to the launcher scratch directory, a read-only transaction counted two workspaces and zero rows in each of `creative_media`, `publishing_accounts`, `publishing_placements`, `publishing_placement_snapshots`, `publishing_reviews`, `publishing_jobs`, `creative_distribution_retentions` and `publishing_pilot_post_operations`. |

The harness recorded successful Clerk cleanup before local teardown. The launcher marked the run cleaned and its scratch directory was absent. Doctor, action, network, screenshot, ARIA, count and cleanup records remained outside the repository. No real posting or allowance consumption occurred.

## Private media and account handoff

The checks above are independent of the shared upload matrix. [Draft #506](https://github.com/f1shyfang/pitstop/pull/506) for [#394](https://github.com/f1shyfang/pitstop/issues/394) reports browser evidence on `15e891c2` and a report head of `631d4170`. Library rejected initiation with 503 before storage. Custom reported “Workspace context changed.” Neither produced a ready asset. The separately controlled byte round-trip did not establish application upload, live storage acceptance or a schedulable source.

- **Creative media (#394)** owns the upload and revocation matrix. The [builder fix](https://github.com/f1shyfang/pitstop/commit/c3433abc5f7f26781a6a17f7c0eac3cdd36351a7) remains on its owner's separate branch. [#495](https://github.com/f1shyfang/pitstop/pull/495) improved decoder configuration checks. Neither supplies the missing asset. Resume private-media checks here when an approved private test store, functioning decoder and authorized quota are available and #394 can hand off a ready owned video with its workspace, media ID, asset version, immutable object version, checksum and preview evidence. Keep signed URLs and raw identifiers outside Git.
- **Provisioning and Publishing (#422)** reported in [draft #512](https://github.com/f1shyfang/pitstop/pull/512) at `e7116203` that Connect returned 503 and SQL found zero accounts. The controlled YouTube callback verified a fixture subject only. The coordinator needs an already approved test client, owner, expected subject and registered origin. Resume when #422 verifies the exact account, mode and readiness after reload. [#452](https://github.com/f1shyfang/pitstop/pull/452) established development login. [#468](https://github.com/f1shyfang/pitstop/pull/468) used a synthetic account for Planning.
- **Placement (#424)** must compare the handed-off version to the selected Creative revision and frozen snapshot, then challenge a stale review after authorized removal of source access. Verify denial without a new approval, job or hold. A changed-provenance conflict or revoked workspace read alone cannot prove this. Do not repeat the shared upload matrix.

## Remaining scheduling evidence

- For a controlled local rerun, obtain separate authorization for both `VERIFY_POPULATED_PRODUCERS` and `VERIFY_PUBLISHING_RESCHEDULE`. Use a new launch and Doctor. Keep Publishing workers and cron off. This profile runs local Creative generation contracts and uses synthetic accounting, including a one-unit hold. It does not establish real account or media readiness. Keep the original dependencies open until independently verified.
- Compare account, mode, approved brief, caption, visibility, mandatory disclosure and optional label before and after editing. Match the Creative version, asset and immutable object versions, and any selected distribution revision and content digest to the actual snapshot. Reject approval of stale or expired reviews and revoked sources. Check that no new job or approval appears for a rejected action.
- Record a sanitized placement identifier for #425 alongside each revision, digest, local time, IANA zone, offset, UTC instant and expiry. Challenge a gap and both fold choices. After explicit approval, reload Calendar and compare the job, deadline and retention with the approved snapshot. Reschedule under fresh approval, then cancel before claim. Verify the same placement, retired jobs and released holds after reload. Stop before dispatch.
