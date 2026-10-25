# Creative media, sets, and personas integration

This document describes the current application boundary for uploaded media and local media sets/persona drafts. It does not assert that a production object store, media scanner, Billing quota service, or persona training provider is configured.

## Upload lifecycle

`createMediaService` requires four injected ports: a workspace-scoped repository, private object storage, Billing quota reservation, and a bounded media probe. There is no in-memory or success-shaped production fallback. Composition must fail closed when any required adapter is unavailable. The Identity adapter supplies the authenticated actor and authorized workspace; media services do not resolve credentials or trust a workspace selector from the request body.

The upload flow reserves declared bytes before creating a private, expiring upload session. The begin response returns a signed URL, its required upload headers, and a short-lived session token; the browser PUTs the bytes directly to that URL, then submits the token to finalize. It supports JPEG, PNG, WebP, MP4, and MOV based on bytes, then asks the probe to decode/probe the actual container and enforce dimension, duration, and resource limits. The exact PNG/JPEG/WebP/MP4/MOV signature is checked before inspection. Image contexts reject video, and the demo video context rejects images. Generic library/composer/custom contexts may contain either supported kind.

| Kind | Inclusive byte limit | Verification bounds |
|---|---:|---|
| Image | 10,485,760 (10 MiB) | Maximum 40 megapixels and 4096 pixels on either side |
| Video | 52,428,800 (50 MiB) | Maximum 4096 pixels on either side and 600 seconds |

Finalization claims a staging row once, checks declared versus actual size, content type, context, checksum and probe output, commits quota, then makes the media row ready. Each DB read/mutation is run with a transaction supplied by Identity's current workspace callback; no repository starts its own transaction or holds a transaction open during storage/Billing calls. A quota commit or database failure with an ambiguous outcome remains `validating` for reconciliation; it is not presented as ready. On validation failure, bytes are rejected and cleanup is requested. Quota is released only after storage confirms deletion; cleanup failure leaves the reservation held. Production Billing must provide idempotent reserve/commit/release semantics and an expiry/reconciliation process for abandoned or interrupted uploads.

Access is issued only for a ready row in the resolved workspace. The injected storage adapter must keep objects private, issue short-lived read links or an authorized proxy response, prevent overwrite of finalized keys, validate upload token/session ownership, and support confirmed deletion. Do not log upload tokens, signed links, raw prompts, or object credentials.

## Media probe and storage adapter requirements

The current interface intentionally requires an external probe. A production probe must run with bounded memory, CPU, input size, and wall time; reject truncated/malformed files, MIME/container mismatch, unsupported codecs and executable disguises; and return dimensions/duration derived from decoding. Image and video decoding tools must not fetch remote URLs or follow arbitrary paths.

The storage adapter must use random workspace-scoped keys in a private bucket, short-lived upload permission scoped to one key, checksum/version checks, a bounded read path for verification, immutable ready bytes and deletion confirmation. `sealAndReadForVerification` must revoke the write token before returning bytes and the immutable storage object version; that version is persisted with the ready media row. Download links are bearer access until expiry; use a proxy when membership revocation must take effect immediately. Configure allowed HTTPS origins and redirect/IP checks for any future generated-output ingestion.

## Ordered sets

`creative_sets` stores a workspace-owned name, kind, archive state, and compare-and-set version. Members are replaced in the Identity-supplied workspace transaction, preserving submitted order as positions `0..n-1`. Each member stores the exact media ID and media version observed while the verified ready row is locked; this ordered tuple is the immutable source snapshot used by later quote/job resolution. A member must be ready, belong to the same workspace, and match the set's image/video kind. Updates require `expectedVersion`; stale writers receive a conflict without partial membership changes. Limits are 100 unique members per set.

## Persona drafts and base review

Persona drafts persist bounded name/traits and a version. Confirming a base is a separate explicit mutation requiring the current persona version plus media ID/version. It locks the persona and verified media row, accepts image media only, records the reviewed version/time, and clears any downstream training artifact/state. Updating traits also clears downstream training state.

Persona training remains unavailable until a verified training adapter, artifact format/version contract, Billing operation, job lifecycle, and artifact access rules are configured. The current provider set supports image/video generation only. A draft/base review is never reported as trained or ready, and no placeholder training success is returned.

## Application and persistence files

- `application/media-service.ts` validates upload contexts, byte limits, actual signatures, probe metadata and quota flow.
- `infrastructure/media/postgres-media-repository.ts` persists staging/finalization state with workspace predicates.
- `application/media-set-service.ts` and `infrastructure/media/postgres-media-set-repository.ts` implement ordered, versioned set membership snapshots.
- `application/persona-service.ts` and `infrastructure/media/postgres-persona-repository.ts` persist drafts and verified base review.
- `presentation/media-handlers.ts` supplies bounded, strict HTTP parsing over the Identity port.

Production storage/probe/Billing adapters, public route composition, durable orphan cleanup/reconciliation, archive dependency checks, and persona training are still integration work. Database migration must be applied only through the approved deployment pipeline; development tests use PGlite and do not connect to production.
