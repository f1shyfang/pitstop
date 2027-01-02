# Private attachments in Planning workspace chat

[Planning-P18](https://github.com/f1shyfang/pitstop/issues/398) remains blocked on
[Creative uploads #394](https://github.com/f1shyfang/pitstop/issues/394).
The application under test was [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b).
The [#394 branch report](https://github.com/f1shyfang/pitstop/pull/506) at [631d4170](https://github.com/f1shyfang/pitstop/blob/631d4170c2709e475bed9a9d133782c50dfc80cf/docs/verification/issue-1/media.md)
records Library upload failures on an earlier revision. It supplies no ready
image or clip. [#452](https://github.com/f1shyfang/pitstop/pull/452) covers
development sign-in separately.

## Signed-in browser observations

I used the [Slowlane launcher](../../../.agents/skills/verify-slowlane/SKILL.md)
with PostgreSQL 17.12, pgvector 1.0.0, Node 24.22.1 and pnpm 12.14.0.
The first launch timed out compiling Next.js and cleaned up. A fresh launch
with a longer readiness wait passed the unchanged Doctor checks against the
owned listener, 52 migrations and zero workspaces. A temporary driver used
the skill's development Clerk fixture and form flow with the Cloud proxy.
Live Relay, populated producers and workers were off.

| Action | Observation |
| --- | --- |
| Sign in and open Home | The first sign-in wait expired. After fixture cleanup, SQL found zero users and workspaces. The retry recorded a page chunk timeout, then reached empty Home with an app bootstrap POST returning 200. |
| Create and rename a workspace in Settings | The renamed selection survived reload and matched the workspace list GET. |
| Open `/home/planning/new` and click **Attach workspace media** then **Choose from Studio** | The selected workspace's Creative media GET with `forMessage=true` returned 200, an empty list and no next cursor. |
| Choose an owned 886-byte PNG, then a 69,108-byte MP4 | Each POST to `/api/workspaces/:workspaceId/creative/media/uploads` matched the selected workspace, `context: composer` and the file's declared size. Both returned 503. The picker showed “Private media upload is not configured.” and **Retry upload**. |
| Reload the composer and reopen the picker | The same scoped GET again returned 200 with no media or next cursor. There was no ready version to preview or submit. I did not click Send. |

Read-only SQL on this disposable cluster found one actor and one workspace.
Media, media effects, storage and Pilot reservations, Planning threads,
messages, message media, receipts, requests, attempts and Relay operations
all had zero rows. All ten Pilot usage rows had zero used and zero held,
including storage bytes and Relay. These counts describe failed upload
initiation. No revoked message was submitted in this browser.

### Member removal

A separate fresh `VERIFY_MULTI_MEMBER=1` launch passed Doctor with 52
migrations and zero workspaces. The harness created exactly two development
Clerk users with email delivery disabled and local invitation capture
configured. Owner bootstrap returned 200, then workspace creation returned
401. A read-only SQL check before cleanup found one actor and zero workspaces. No invitation was created
or sent. Member acceptance, removal and stale picker checks did not run.

The harness deleted its owned Clerk fixtures before local cleanup, including
both users in the member run. All three launch manifests recorded cleanup
and their scratch directories were absent. Logs, screenshots, ARIA snapshots
and action records stayed outside Git.

## Local request and persisted readback

The focused media-selection boundary suite passed 4/4. The first standalone
PostgreSQL 17 run of `message-media.postgres.integration.test.ts` hit five
15-second test timeouts and a cleanup deadlock. All six cases passed on a
fresh allocation with 120-second test and hook limits. Both disposable
clusters were stopped and removed. This reruns the controlled coverage from
[PR #313](https://github.com/f1shyfang/pitstop/pull/313) with test identity,
local file storage and a controlled probe.

- The Planning POST accepted two PNG references in Library then composer
  order. History GET returned both in that order. Reversing them under the
  same key returned 409. The versioned preview redirected with 302 and
  `Cache-Control: no-store`. The retrieved bytes matched the PNG digest.
- The general request was accepted as pending. Its stored prompt excluded the media
  IDs, filename and private path. No worker dispatched the request.
- After a source version change or grant withdrawal, an exact accepted retry
  returned the original IDs with `changed: false`. A new key returned 404.
  History marked attachments unavailable and omitted the ID. SQL found no
  fresh receipt and no additional request or Relay operation. Removing
  membership separately denied history and send (404) and preview (403/404).
- Storage usage equalled two PNG lengths with zero held **before** the
  version change. The suite did not compare usage across denial or exercise
  a browser cache or genuine clip.

## Remaining browser checks

1. The Creative owner of #394 needs to establish an approved isolated private
   store, a working decoder and owned test media. Repeat in a fresh signed-in
   workspace with workers and paid dispatch disabled. Confirm both uploaded
   sources are ready and eligible in **Choose from Studio**.
2. Select the image and clip in order. Check image decoding and actual video
   playback. Compare each preview's media ID and version with the ordered
   `mediaIds` entries (ID, kind and version) in the local message POST.
   Only submit with a verified local path that cannot dispatch paid work.
3. Reload the saved workspace thread. Compare both previews and their content
   with the originals and the ordered references returned by
   `GET /api/planning/threads/:id/messages?workspaceId=<UUID>`.
4. Leave a second selection open. Revoke access through the authorized UI,
   then submit the stale selection with a **fresh idempotency key**.
   [#313 review](https://github.com/f1shyfang/pitstop/pull/313#discussion_r5062315247)
   distinguishes this from replaying an accepted receipt. Check the denial,
   then distinguish loss of media access from loss of membership. With
   membership intact, check draft retention and unavailable media in history.
   After member removal, require draft and preview clearance and denied
   history. Challenge the warm browser cache, the prior signed target both
   within and after its 120-second lifetime, and a fresh preview separately.
   Keep signed URLs out of evidence.
   Compare message, receipt, operation, quota reservation and usage records
   immediately before and after denial. A redirect marked no-store alone
   cannot prove the browser or storage target withheld the bytes.

## Local checks

The Cloud wrapper ran the repository checks against application source
`92c6030b`. The fast gate passed. The standard gate passed install, trust,
policy, lint, types, workspace and build. All three web shards failed in
the combined run. Individual `--only` reruns gave the following results.

| Shard | Initial passed / failed / skipped | Rerun passed / failed / skipped |
| --- | --- | --- |
| web-1 | 1,922 / 53 / 418 | 2,040 / 6 / 347 |
| web-2 | 2,182 / 49 / 446 | 2,264 / 0 / 413 |
| web-3 | 2,094 / 49 / 500 | 2,247 / 0 / 396 |

Web-3 also had one TODO in both runs. The workspace tests skipped six
Dataset history PostgreSQL cases. Skipped suites, including separately
configured database and provider cases, remain unverified. Web-1 retained
five 15-second timeouts and a missing private account option in Relay
policy refresh. The CI and affected module owners should isolate those
failures before review.

The web-2 rerun passed all 32 Relay visibility tests, including draft
recovery after interruption, unavailability and membership removal. Two
standalone file runs each passed 30/32 including those attachment cases.
Selecting the draft cases alone failed on missing JSDOM `scrollTo`.
The Planning UI test owner should move that setup from preceding cases to
shared setup in `relay-visibility.integration.test.tsx`.

Native install, Biome and web types passed. All six remaining native checks
failed initially and on individual rerun. Core stopped in Brand tests before
message media. Creative deletion and research missed database readiness on
retry. Linked draft ended without a test summary. Parity timed out on the
OAuth foreign key and catalog checks (87/89 passed). Social hit hook and
editor timeouts before the later groups and build. The standalone 6/6
result above covers only the attachment suite.
