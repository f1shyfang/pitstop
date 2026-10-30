# Creative media policy independent source review

Date: 2026-10-26 UTC. Reviewer `/root/review_reconciliation`; no model substitution, delegated review or implementation edits.

**Initial SOURCE verdict: NEEDS CHANGES** on the nine-file manifest below. This does not grant actual decoder, storage, native database, browser or release acceptance.

## Findings requested for correction

1. **P2 — Shared ready-reference resolver rejects legitimate non-Brand videos.** `application/ready-media.ts` purpose=video unconditionally applies180000ms, including composer/custom contexts, whereas the upload validator and shared asset engine explicitly preserve600000ms for those contexts. Use context-aware library180000/demo30000/other-supported-video600000 limits and add non-Brand regressions. The helper currently has no production caller in this checkout, so no currently reachable downstream outage is claimed.
2. **P2 — Ready-reference measurement validation permits malformed values.** The same resolver checks upper bounds and truthiness but does not require positive safe integers for bytes/duration. A reviewer native Node probe transpiled the exact function in memory: a library video with duration_ms=-1 returned a ready reference; byte_size='NaN' returned bytes=NaN. Require finite positive safe-integer measurements and consistent immutable/version prerequisites before exposing a reference; cover negative/zero/nonfinite/unsupported-family metadata. These tests concern the server resolver contract, not client-submitted measured metadata or live decoder bypass.
3. **P2 — Policy ledger overstates effective accepted video dimensions.** The ledger claims8192×8192, but actual `inspectMediaBytes` caps videos at4096×4096. The raw decoder's8192processing ceiling is not the effective upload policy. Reconcile the ledger to actual effective code without implicitly expanding accepted dimensions.

## Source properties verified

Actual upload finalization reads sealed bytes, checks declared/measured byte equality, sniffs supported signatures, invokes the probe, requires matching kind/MIME, and validates safe integer dimensions/durations. Library video is50MiB/180seconds, demo100MiB/30seconds, image10MiB and pronunciation10MiB/60seconds; composer/custom retain10minutes in the upload/shared asset paths. Recovery invokes the same `inspectMediaBytes` validator through `application/media-recovery.ts`. Brand general footage and mixed past-ad video constraints additionally impose180seconds regardless of a source's upload context.

The Brand adapter uses explicit JPEG/PNG/WebP, MP4/MOV and MPEG/MP4/WAV/Ogg/WebM audio MIME allowlists. Past ads accept only the image/video union with a policy for each exact MIME; shared constraint validation rejects unqualified mixed families, unsupported MIME values and invalid numeric policy limits. Actual row matching applies the policy for the measured row MIME, preserving10MiBimages versus50MiBvideos and their duration bounds. Required pronunciation/demo contexts remain enforced. Shared asset mutation locks ready rows deterministically using the supplied AppTx and executes persistence while held.1/50collection values are explicitly code/API bounds, not Billing entitlement evidence.

Inspected supporting actual decoder source: container signatures/demuxer and codec allowlists, single expected stream/family requirements, full image conversion and ffmpeg decode, file-only protocols, sandbox/network/process limits. MPEG usesMP3, MP4audioAAC, WAVPCM_s16le/s24le/f32le, Ogg/WebMOpus/Vorbis; MP4/MOV video usesH264/HEVC/MPEG4/MJPEG. No real decoder fixture PASS is inferred from this source. The reviewer called the actual `isDecodedMediaProbeAvailable()` and receivedfalse. No sandbox bypass, storage-provider operation or actual bytes acceptance was attempted.

## Reviewer checks

From `apps/web`:

```sh
./node_modules/.bin/vitest run src/modules/creative/application/media-service.test.ts src/modules/creative/application/ready-media.test.ts src/modules/creative/infrastructure/brand-media.test.ts src/modules/creative/infrastructure/creative-asset.test.ts --maxWorkers=1
```

**4files56tests passed** (1.48seconds). Controlled probes/ready rows exercise policy behavior; they do not establish actual decoder or storage acceptance. The separate exact-function Node probes reproduced the two resolver findings, and actual sandbox availability check returnedfalse. Native database, signed-in browser and provider acceptance remain outside this review.

## Initial frozen exact manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/application/media-service.ts` | `66d106d5669188996e1e8dfd0c4c40e5648034e3cbb3f5183b85d7e01a35bcd0` |
| `apps/web/src/modules/creative/application/media-service.test.ts` | `b4232c7ce61ad973b7a394cc942b0bbf16195c31254353af79943b1cc9e0cbbb` |
| `apps/web/src/modules/creative/application/ready-media.ts` | `c8cb4912b9426f77fc594209de028c4456011062afb129964c3a2dac10885aeb` |
| `apps/web/src/modules/creative/application/ready-media.test.ts` | `4bbce18f48b0ff747beadf8a6b217340f5da967702b4700fdf76744c51cc5e11` |
| `apps/web/src/modules/creative/infrastructure/brand-media.ts` | `eb2795b1f7edbedfad80dc1180db58f364a8c847d110827285f9bc673ef79526` |
| `apps/web/src/modules/creative/infrastructure/brand-media.test.ts` | `86d87958a207b6a0c4a307943dfa2ae4a60b1c63e6fde8bf13e73c2ed23a6af7` |
| `apps/web/src/modules/creative/infrastructure/creative-asset.ts` | `706862ef9dfef1c3e9f13c6cc71b6e7f3d0a8ac5b29b0129a169b21a224a0db8` |
| `apps/web/src/modules/creative/infrastructure/creative-asset.test.ts` | `e69ec4cb8e734ab747182dab6f292b2eb35b7d674cfa55079cb97ea11e2c1395` |
| `docs/slowlane/domains/brand/creative-policy-reconciliation.md` | `b407991d36b33ef9c3ad140fdf472b5bfae868c4a783452b3a7745815f872ffc` |

Supporting actual decoder source:

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/infrastructure/media/decoded-media-probe.ts` | `8f033f6b92b0c7a73f69ad9493f8d98b003a4e37c1733fc291387dadc0a69848` |


## Final independent source re-review

**SOURCE PASS on the final frozen nine-file manifest below.** The three source findings are closed. The ready-reference resolver now uses180seconds for library,30seconds for demo context and600seconds for composer/custom/other video contexts. It requires positive safe-integer bytes/duration/requested version, matching valid stored version and valid bounded dimensions; the original negative/NaN bypasses no longer pass. The effective image/video4096dimension ceiling is truthfully documented. Added regressions cover non-Brand10minute media and malformed numeric/version/dimension metadata. The helper has no production callsite in this checkout, so this is a reviewed contract correction rather than a claim of a live consumer integration.

Reviewer reran the exact four focused files with local Vitest `--maxWorkers=1`: **4files58tests passed** (1.54seconds). Direct `./node_modules/.bin/tsc --noEmit` **passed**. All nine fresh author freeze hashes match independently hashed bytes. Existing actual signature/MIME matching, mixed-family per-MIME limits, dedicated pronunciation/demo contexts, same-AppTx ready row locks, Brand180second versus unrelated600second limits, and1/50API collection bounds remain sound on this source review. No further confirmed blocker was found.

Actual sandboxed decoder availability still returnsfalse in this environment. No decoding fixture acceptance, storage-provider/private bytes acceptance, native database, signed-in browser, integration or release approval follows from this SOURCE PASS. No sandbox restrictions were bypassed.

### Final nine-file byte manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/application/media-service.ts` | `66d106d5669188996e1e8dfd0c4c40e5648034e3cbb3f5183b85d7e01a35bcd0` |
| `apps/web/src/modules/creative/application/media-service.test.ts` | `b4232c7ce61ad973b7a394cc942b0bbf16195c31254353af79943b1cc9e0cbbb` |
| `apps/web/src/modules/creative/application/ready-media.ts` | `c8cb4912b9426f77fc594209de028c4456011062afb129964c3a2dac10885aeb` |
| `apps/web/src/modules/creative/application/ready-media.test.ts` | `4bbce18f48b0ff747beadf8a6b217340f5da967702b4700fdf76744c51cc5e11` |
| `apps/web/src/modules/creative/infrastructure/brand-media.ts` | `eb2795b1f7edbedfad80dc1180db58f364a8c847d110827285f9bc673ef79526` |
| `apps/web/src/modules/creative/infrastructure/brand-media.test.ts` | `86d87958a207b6a0c4a307943dfa2ae4a60b1c63e6fde8bf13e73c2ed23a6af7` |
| `apps/web/src/modules/creative/infrastructure/creative-asset.ts` | `706862ef9dfef1c3e9f13c6cc71b6e7f3d0a8ac5b29b0129a169b21a224a0db8` |
| `apps/web/src/modules/creative/infrastructure/creative-asset.test.ts` | `e69ec4cb8e734ab747182dab6f292b2eb35b7d674cfa55079cb97ea11e2c1395` |
| `docs/slowlane/domains/brand/creative-policy-reconciliation.md` | `b407991d36b33ef9c3ad140fdf472b5bfae868c4a783452b3a7745815f872ffc` |

Additional inspected recovery linkage (source input, not acceptance evidence):

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/application/media-recovery.ts` | `99445b3969d011536093e925fffe2155e383110df536d03215d0052fc9882b22` |
