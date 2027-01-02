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

## Cleanup and local controls

Both runs closed their browser contexts, deleted the exact owned Clerk
fixtures and then used the launcher cleanup. Both manifests report cleanup,
both disposable directories are gone, and Doctor, network and result records
remain outside Git with screenshots and ARIA snapshots.

The required Brand media service suite passed 30/30. The Brand client, Creative
upload adapter, pronunciation receipt route and Brand service suites passed
119/119 together. The fast gate passed install, trust, policy, lint and types.
These checks do not establish provider acceptance.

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
  Supply the approved isolated private storage and session configuration and
  verify the decoder on the target host. The default launcher omits storage
  secrets. Independently, `createDecodedMediaProbe()` failed before inspecting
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
without cached bytes. Detaching a Brand reference alone cannot prove revocation.

[Merged retry work](https://github.com/f1shyfang/pitstop/pull/162) covers
attachment recovery. [#301](https://github.com/f1shyfang/pitstop/pull/301)
used controlled media infrastructure. [#452](https://github.com/f1shyfang/pitstop/pull/452)
and [#456](https://github.com/f1shyfang/pitstop/pull/456) established sign-in
and text controls. [#495](https://github.com/f1shyfang/pitstop/pull/495)
checked decoder configuration. None establishes this browser playback or
revocation journey. All #1 deferrals remain in effect.
