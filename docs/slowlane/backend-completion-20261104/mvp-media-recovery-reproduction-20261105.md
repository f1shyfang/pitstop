# Brand ready-media reload reproduction — 5 November 2026

## Corrected result

The user-visible recovery defect reproduces on branch `MichaelF/backend-mvp-media-recovery-20261105`. The focused regression test now models the complete expected recovery journey and has a corrected mock fixture: the specific `/creative/media?` case is matched before the generic `/media?` Brand list case. The Creative ready list mock returns the uploaded `asset-new`, version 3.

Test: `apps/web/src/modules/brand/client/brand-media-library.test.tsx`, case `recovers a ready but unattached Creative asset after Brand reload`.

The test performs a mocked successful upload, observes “Ready in Creative · not attached,” unmounts Brand before association, mounts a fresh library, and attempts to open the explicit existing-media picker. It fails at the user-visible assertion because no “Browse existing Creative media” button exists. After that assertion, the test specifies the intended acceptance journey: list the ready existing asset, select ID/version, POST that exact ID and string version to Brand, confirm the saved association returns in the subsequent Brand reload, and keep the upload call count at one.

Corrected red output: `/tmp/mvp-media-recovery-reproduction-corrected-red-20261105.log` (1 failed, 23 skipped; failure is absence of the picker). The earlier `/tmp/mvp-media-recovery-reproduction-red-20261105.log` is preserved as an invalid fixture attempt: its generic `path.includes("/media?")` handler shadowed the Creative list mock and returned an empty Brand-shaped response. Do not treat that earlier log as reproduction evidence.

Command:

```sh
pnpm --filter @repo/web exec vitest run src/modules/brand/client/brand-media-library.test.tsx -t 'recovers a ready but unattached Creative asset after Brand reload'
```

## Repair proposal for review

Add an explicit, user-opened existing-ready-media picker for the Brand upload flows. For photos, query existing Creative `GET /api/workspaces/:workspaceId/creative/media` pages with `context=library`; for Brand demo video, use `context=demo_video`. The existing endpoint is authenticated and derives workspace from the current principal. Use the returned asset ID/version and truthful metadata; the response does not contain original filenames or preview URLs, so do not invent either or construct fake `File` objects. Selection remains transient and is reset/fenced when actor, workspace, generation, lane, or picker request identity changes.

Do not rely on `safeCreativeAsset` alone for list rows: it was built after local File validation, accepts arbitrary nonvideo MIME, omits dimension/context checks, and does not reject all non-finite or negative duration values. Validate list DTO rows explicitly for exact allowed MIME and expected context, ready status, positive safe version and measured bytes, media-type consistency, finite/non-negative duration, and required image dimensions/pixel ceilings before making a row selectable. Keep the existing server as final authority for stale, archived, foreign, version-changed, and usage-incompatible references.

Provide bounded pagination that can reach a matching item after pages containing only ineligible results; do not silently stop at the first fixed number of pages. Deduplicate rows and reset cursors and selections across scope/lane changes. A picker listing error needs visible retry; later-page retry should preserve earlier rows. Fence late listing and association results on current scope and request identity. A conflict or ambiguous association response should keep a safe recoverable selection or allow refresh/reselect without uploading again; preserve existing exact mutation key/revision replay behavior.

On association, adapt the recovered reference into the existing Brand selection/association path without a local file. Reuse the existing `POST /api/brand/:workspaceId/media` command and exact expected asset version. This path does not call `uploadCreativeMedia`, create a new upload intent, or mutate storage/quota. Make the mocked Brand POST persist a link and return it on the subsequent list response, as the regression test does, to prove the link survives the reload.

## Verification scope and limits

The corrected repro is a jsdom component test using mocked workspace transport and a mocked successful upload. It confirms the ready candidate is lost across a remount and the current UI has no user-visible recovery entry point. The expected success path in the test asserts exact asset ID/version, one upload call, and a saved Brand link returned after reload, but cannot pass until the picker is implemented.

This test does not prove actual multipart transfer, decoder/provider readiness, persisted quota effects, authenticated route execution, database transaction/association behavior, private preview, or live storage/browser acceptance. Creative list and Brand association server contracts were inspected as source; they were not executed in this reproduction. Server-side tenant and exact-version acceptance should be covered by existing authoritative tests or targeted additions if those contracts are not already covered.

Before calling a future repair complete, additionally cover photos and demo eligibility; malformed/ineligible MIME, status, version, bytes, duration and dimensions; target on a later page after all-ineligible pages; retry and cursor retention; workspace/actor/generation changes and overlapping requests; and conflict/ambiguous association retry without reupload. Actual provider/storage/decoder/quota/recovery-worker acceptance remains separate work.
