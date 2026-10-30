# Creative media, sets, and personas integration

This document describes the current media application and persistence boundaries. The S3 adapter and decoding probe are concrete, configurable implementations; the production Billing byte-quota adapter is still required and media upload stays unavailable until it is supplied.

## Upload lifecycle

`createMediaService` uses a transaction-bound workspace repository, private object storage, Billing quota, and a bounded media probe. Identity supplies the authenticated actor and workspace transaction. Media services do not read credentials or trust a workspace selector from the request body.

The upload flow persists its intent and deterministic workspace key, reserves declared bytes, then creates a server-owned S3 multipart upload. The begin response contains an 8 MiB part size, signed UploadPart URLs, their common `storageOrigin`, a 256-bit session token, and the expected part count. The browser sends parts directly to the configured S3-compatible endpoint and reports the ordered ETags to finalize. It cannot call CompleteMultipartUpload. The server locks the upload row, persists `complete_pending`, compares every client ETag and part number with S3 ListParts, checks each part size and total size, and completes the upload itself. The deterministic key and S3 metadata let recovery distinguish a completed object after an ambiguous response. Incomplete uploads are aborted and confirmed before quota is released.

Supported containers are JPEG, PNG, WebP, MP4, MOV, MP3, M4A/AAC, WAV, OGG, and audio WebM. The probe verifies decoded content, stream types, codecs, dimensions, and duration. Audio references reject any video stream.

| Use                 | Inclusive byte limit | Verification bounds                       |
| ------------------- | -------------------: | ----------------------------------------- |
| Images              |               10 MiB | 40 megapixels; no side over 4096 pixels   |
| General videos      |               50 MiB | 4096 pixels per side; 10 minutes          |
| Pronunciation audio |               10 MiB | One audio stream only; 60 seconds         |
| Demo videos         |              100 MiB | MP4/MOV; 4096 pixels per side; 30 seconds |

Finalization persists verified metadata and the immutable storage version before Billing commit, then marks the row ready only after a confirmed committed quota state. Ambiguous S3 completion and quota responses remain recoverable. Validation failures move to cleanup state; storage deletion/abort is confirmed before a held reservation is released. Repository reads and writes use the current Identity workspace transaction; storage and Billing requests run outside it.

Private reads require the exact current ready media version. The handler selects the ready row `FOR SHARE` in the workspace transaction and signs the stored immutable object version. Short-lived links remain bearer access until they expire.

## S3 and probe configuration

For Cloudflare R2, use [Configure private media on Cloudflare R2](private-media-r2.md). R2 uses its own bucket-scoped credentials and an explicit provider mode. The Billing quota and decoder requirements below still apply.

`createS3PrivateMediaStorageFromEnv()` requires `CREATIVE_MEDIA_S3_BUCKET`, `AWS_REGION` (or `AWS_DEFAULT_REGION`), and `CREATIVE_MEDIA_SESSION_SECRET` (at least 32 bytes). The AWS SDK uses the default IAM credential chain; explicit `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` may be supplied together. `CREATIVE_MEDIA_S3_ENDPOINT` is optional and must be HTTPS. Do not configure public bucket access. The application needs multipart create/upload-part/list-parts/complete/abort, head/get/put, list object versions, and delete permissions. Configure a bucket lifecycle rule to abort incomplete multipart uploads after one day.

Bucket CORS must allow only the deployed application origin, allow browser `PUT`, allow `Content-Type`, and expose `ETag`. The backend derives `storageOrigin` from the configured endpoint or AWS signer and rejects mixed origins. Redirects are rejected by the browser uploader. Signed part links expire no later than the upload session.

The default probe uses `bwrap --unshare-net` plus `prlimit` to isolate the decoder, cap CPU/address space/file size, and expose only the one input file. It uses ImageMagick for supported still-image decode and `ffprobe`/`ffmpeg` for allowlisted video/audio containers and codecs. If the network-isolated sandbox cannot start, the probe is unavailable and upload routes return 503. Deployments must provide `bwrap`, `prlimit`, `identify`, `convert`, `ffprobe`, and `ffmpeg`; paths can be overridden with `CREATIVE_BWRAP_PATH`, `CREATIVE_PRLIMIT_PATH`, `CREATIVE_IDENTIFY_PATH`, `CREATIVE_CONVERT_PATH`, `CREATIVE_FFPROBE_PATH`, and `CREATIVE_FFMPEG_PATH`.

Never log signed URLs, session tokens, raw prompts, provider secrets, or object credentials.

## Recovery and generated output

`application/media-recovery.ts` reconciles persisted reserve, multipart-create, multipart-complete, quota-commit, and cleanup states. The worker uses a narrow `creative.jobs.run` effect scope bound to the persisted media owner, deterministic upload key, quota key, and live row lease/fence. It performs quota/storage network calls outside database transactions, then commits only the fenced result. Unknown outcomes stay pending until Billing lookup and private-storage inspection confirm the result.

`creative_media_effects` records media side-effect intent and receipts. A committed-object cleanup records the deterministic delete command binding and current lease before touching S3, then stores the actual AWS request ID only after version deletion and absence checks succeed. If the delete response is lost, recovery retries the exact immutable version; the already stored logical operation/evidence ID is reused. Billing decommits committed bytes only through its same-transaction `deleted` reconciliation, after the Creative evidence verifier checks the persisted receipt, workspace, creator, object version, byte count, and live fence. If quota terminal reconciliation is not composed, committed bytes and media remain pending; storage is not deleted and quota is not relabeled as released.

`resolveReadyMediaReference(tx, {workspaceId, mediaId, version, purpose})` is the generation-ready reference resolver. For longer-lived transactional associations, `infrastructure/creative-asset.ts` exports `createCreativeAssetPort()`. Its `withReadyAssets(tx, requests, persist)` locks the requested rows in sorted workspace/id order with `FOR UPDATE`, validates current ready state, exact version and bounded measured policy, then awaits the persistence callback on the same `AppTx` before returning. Its internal `CreativeReadyAsset` manifest contains measured metadata, checksum, and immutable storage object/version references; it never contains a signed URL. `inspect` returns nonrevealing pending/failed/revoked/foreign/stale states. `privatePreview` takes a conflicting `FOR SHARE` lock and returns a versioned same-origin `/preview?version=...` path; that endpoint redirects to a short-lived private URL after the database callback and must verify the exact version.

Brand consumes `infrastructure/brand-media.ts` via `createBrandReadyAssociationPort()`, which delegates to the shared transaction-bound engine and applies Brand's usage-specific allowlists and limits. The browser-facing ready ref and upload state helper are exported from `client/workspace-client.tsx`; only the ready state exposes `{assetId, version, status:'ready'}`. Consumers pass media ID/version/context and do not persist signed URLs or object storage references.

Generated-output materialization can use `putImmutable` with a stable idempotency key. It is a private conditional write; retries return the existing reference only when size and checksum match.

## Ordered sets

`creative_sets` stores a workspace-owned name, kind, archive state, and compare-and-set version. Members are replaced in the Identity workspace transaction, preserving submitted order as positions `0..n-1`. Each member stores the exact media ID and version while the ready row is locked; that tuple is the source snapshot used by later quote/job resolution. Members must be ready, belong to the same workspace, and match the image/video kind. Updates require `expectedVersion`; stale writers receive a conflict without partial membership changes. Sets hold up to 100 unique members.

## Persona drafts and base review

Persona drafts persist a bounded name/traits and a version. Confirming a base is separate and requires the current persona version plus media ID/version. It locks the persona and verified media row, accepts image media only, records the reviewed version/time, and clears downstream training state. Updating traits also clears the review timestamp and training state.

Persona training remains unavailable until a verified training adapter, artifact format/version contract, Billing operation, job lifecycle, and artifact access rules are configured. Current providers support image/video generation only. A draft/base review is never reported as trained or ready.

## Application and persistence files

- `application/media-service.ts` validates upload contexts, size limits, multipart manifests, actual signatures, probe metadata, and quota flow.
- `application/media-recovery.ts` reconciles upload and quota intents after process crashes.
- `application/ready-media.ts` resolves exact ready media versions for server-side consumers.
- `infrastructure/media/s3-private-storage.ts` implements private multipart, immutable reads/writes, and confirmed cleanup.
- `infrastructure/media/decoded-media-probe.ts` implements bounded network-isolated decoding.
- `infrastructure/media/postgres-media-repository.ts` persists upload/finalization state with workspace predicates.
- `application/media-set-service.ts` and `infrastructure/media/postgres-media-set-repository.ts` implement ordered, versioned membership snapshots.
- `application/persona-service.ts` and `infrastructure/media/postgres-persona-repository.ts` persist persona drafts and verified base review.
- `presentation/media-handlers.ts` provides bounded, strict HTTP parsing over the Identity port.

The shared runtime must provide a real Billing quota adapter and wire the recovery runner before accepting uploads. Storage/probe configuration, deploy-time IAM/CORS, and the production scheduler remain deployment integrations. Database migration must run only through the approved pipeline; repository tests use PGlite and do not access production data.
