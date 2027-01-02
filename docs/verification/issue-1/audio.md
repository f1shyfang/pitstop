# Brand pronunciation recording and private playback

[Brand-B06 · #395](https://github.com/f1shyfang/pitstop/issues/395) remains blocked.
Tested [92c6030b11e3281636199aeff78d332b4ff4c92b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b)
from a clean checkout. Changes through `64a3d344` touched only a Publishing
scheduling test and other verification reports.

## Isolated run

Used the verify-slowlane Brand recipe with a private Playwright extension,
Node 24.22.1, pnpm 12.14.0 and disposable loopback PostgreSQL 17 with vector.
No producer fixtures, worker profiles, mocked responses or provider opt-ins
were enabled. Doctor passed before sign-in with 52 migrations and no workspaces.
The first run timed out during Clerk verification with network errors. The
harness deleted the owned Clerk fixtures before instance cleanup. The fresh
run preserved Cloud proxy and CA settings for Node and used the Cloud proxy
for browser requests outside loopback.

## Browser observations

The disposable user signed in through the development Clerk form. The app
bootstrapped the session (200). The owner created and selected a workspace in
Settings and opened Brand. Each profile check below used an uncached browser
GET scoped to that workspace.

| Action | Observed result |
| --- | --- |
| Open the empty profile, then cancel a Name edit | Revision stayed at 0. Choose audio recording was disabled without pronunciation text. |
| Save the name and pronunciation text, reloading after each | Both values reappeared. The pronunciation had no confirmation timestamp or fingerprint. |
| Click “Yes, that’s right” and reload | The UI showed confirmation, and the profile had a confirmation timestamp and fingerprint. Only text was confirmed. The picker was enabled. No Record button or audio element was present. |
| Select a text file, then a 10 MiB + 1 byte audio input | Each showed `UPLOAD_FAILED` and a retry control. Neither initiated a Creative upload. |
| Choose a generated 1-second mono PCM WAV (16 kHz) | Upload initiation returned 503. The UI showed `SERVICE_UNAVAILABLE` and retained the selection. The first progress observation was inconclusive. |
| Click Retry recording upload | “Uploading recording” appeared. The same idempotency key was reused. The second POST to `/api/workspaces/{id}/creative/media/uploads` also returned 503. |

Each failed selection and retry left the entire pronunciation unchanged at
revision 3 with no audio. The final reload encountered a 500 reading the
profile. A read-only query of the owned database after reload found one
profile at revision 3, still confirmed, with no audio and zero pronunciation
media links. This establishes persisted state only. The run also logged a
hydration error. The HTTP failures do not identify a unique root cause.

No ready asset or private URL was issued. Attachment, playback, audio
confirmation, replacement, removal and denial of an old URL remain unverified.

## Follow-up on the report branch

A third isolated launch on [b532cbbd](https://github.com/f1shyfang/pitstop/commit/b532cbbd952be51c376ad2762cd1487fdcd435a2)
changed only this report relative to the first browser revision. Doctor
started at 52 migrations and zero workspaces. Two later Doctor requests
timed out. Each drive ran after a successful check. Four independent
development sign-ins reached bootstrap (200).

- The first two workspace creation requests returned 401. After waiting for
  bootstrap before opening Settings, the two subsequent creations succeeded.
- On the third attempt the Name save returned 200, then the profile GET
  returned 500 on reload before any audio selection. The reload fault can
  occur independently of Creative uploads.
- On the fourth attempt pronunciation save and confirmation returned 200,
  then an uncached profile read returned 401. The session did not reach the
  planned second WAV or stale-text retry control. Neither is credited.

Identity should trace the intermittent 401s with Brand on a stable development
session. Brand should reproduce the profile reload separately from uploads.

## Cleanup and local controls

All six drives closed their browser contexts and cleaned up the exact owned
Clerk fixtures before launcher cleanup. All three manifests report cleanup,
all disposable directories are gone, and Doctor, network and result records
remain outside Git with screenshots and ARIA snapshots.

The required Brand media service suite passed 30/30. The Brand client, Creative
upload adapter, pronunciation receipt route and Brand service suites passed
119/119 together. The fast gate passed install, trust, policy, lint and types.
These checks do not establish provider acceptance.

## Local gate results

The full gate on `92c6030b` failed in 8756s. Install, trust, policy, lint,
types, workspace and build passed. Each failed shard was rerun separately
with `/workspace/pitstop-tools/pr --only web-N` on
[868e057c](https://github.com/f1shyfang/pitstop/commit/868e057c1ec329947c164f8507ee64ab345dc0cc).
Only this report changed between revisions.

| Check | Passed | Failed | Skipped | TODO |
| --- | ---: | ---: | ---: | ---: |
| Full web-1 | 1899 | 80 | 414 | 0 |
| Full web-2 | 2183 | 64 | 430 | 0 |
| Full web-3 | 2090 | 82 | 471 | 1 |
| Workspace | 185 | 0 | 6 | 0 |
| Rerun web-1 | 2043 | 3 | 347 | 0 |
| Rerun web-2 | 2263 | 1 | 413 | 0 |
| Rerun web-3 | 2247 | 0 | 396 | 1 |

The Brand telemetry, snapshot, migration and receipt failures cleared on
rerun. Four 15-second timeouts remained. Creative owns generation jobs
and generated-output terminal evidence, Intelligence owns insight citation
edits, and Planning owns angle lifecycle SQL. Reproduce those files under
shard load. Running the four files together with `--no-file-parallelism`
passed 86/86 at the same SHA. The full gate remains red. Skips and TODOs
are unverified. Native and all modes were outside this report-only change.

## Outstanding work

- **Brand UI owner.** The pronunciation section in
  `apps/web/src/modules/brand/client/brand-client.tsx` provides a file input
  and conditional attachment and removal controls. It has no Record action or
  private player. Add capture through the existing upload port and playback
  authorized for the attached version, with focused component tests.
  Separately reproduce the reload under normal load and trace the profile
  read and hydration failure before assigning a cause. The final Name
  assertion timed out while the full web shards were running.
- **Creative private media owner ([#394](https://github.com/f1shyfang/pitstop/issues/394)).**
  [Draft #506](https://github.com/f1shyfang/pitstop/pull/506) documents the
  shared runtime check at `631d4170`. Both factories require private R2.
  A generic S3 endpoint cannot select that path. Its filesystem adapter
  exercise did not establish a browser upload. No approved configuration
  is available to reuse. Resume only with the approved private test bucket,
  origin-specific CORS, session secret, quota and recovery wiring and a
  compatible decoder host. The default launcher omits storage secrets.
  Independently, `createDecodedMediaProbe()` failed before inspecting
  bytes. Its first sandbox check (even `/usr/bin/true` under the probe limits)
  returned a namespace creation error (resource temporarily unavailable).
  The required bind source `/etc/ImageMagick-6` is also absent on this
  ImageMagick 7 host. A separate bind check confirmed the missing path.
  No decoder policy was relaxed.

## Retest after both dependencies

Use two distinct owned samples. Exercise Record and file selection, observe
upload and readiness, and compare the exact attached ID and version with a
fresh profile read. Play the private bytes, confirm, reload and check playback
and confirmation again. Replace the sample, check confirmation invalidation,
then reconfirm, remove and reload. Verify authorized playback before revocation
and denial of the same old URL after revocation, including a fresh request
without cached bytes. Record denial immediately and after the documented
120-second URL lifetime, distinguishing the app route from any issued URL.
Detaching a Brand reference alone cannot prove revocation.

[Merged retry work](https://github.com/f1shyfang/pitstop/pull/162) covers
attachment recovery. [#301](https://github.com/f1shyfang/pitstop/pull/301)
used controlled media infrastructure. [#452](https://github.com/f1shyfang/pitstop/pull/452)
and [#456](https://github.com/f1shyfang/pitstop/pull/456) established sign-in
and text controls. [#495](https://github.com/f1shyfang/pitstop/pull/495)
checked decoder configuration. None establishes this browser playback or
revocation journey. All #1 deferrals remain in effect.
