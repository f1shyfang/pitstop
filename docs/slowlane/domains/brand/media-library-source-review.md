# Brand media library independent source review

Date: 2026-10-26 UTC. Reviewer `/root/review_reconciliation`; no model substitution, delegated reviewer or implementation edits.

**Initial SOURCE verdict: NEEDS CHANGES.** Review covers the new library component/test and the narrow shared Brand bridge/copy region. Previously approved product files remain outside this change. Full native route, actual upload/probe/private bytes, browser and release acceptance are separate.

## Findings and requested corrections

1. **P2 — Mutation intent incorrectly included the changing displayed revision.** Initial `runMutation` passed `{...body, expectedRevision: currentRevision}` as the identity body to `BrandMutationKeys.begin`. A lost-response retry after a revision-changing library refresh therefore received a fresh UUID and command rather than the original exact receipt command. Requested stable path/method/body identity with the first attempt's revision retained. Author fixed this in the first follow-up and added an exact-key/body regression; final independent re-run remains below.
2. **P2 — Explicit capacity fallback needs a new attach intent after detach.** With stable retry identity fixed, a failed quota attach at revision7 remains cached. Explicitly detaching the old association commits revision8, but the subsequent separate attach would otherwise retain the failed revision7command and conflict. The user chose a distinct detach-then-attach workflow; reset its previous failed attach intent at that boundary while retaining the verified replacement. Assert actual next expectedRevision/new key, not just mocked success.
3. **P2 — Replacement stage must survive and reconcile current library reloads.** After successful attach and old-link DELETEfailure/conflict, `loadLibrary` initially filtered out the attached replacement selection when its asset appeared in saved links. `readyCount` then became0and disabled Finish despite a retained stage. Finish initially checked only old-target existence, never its saved `newLinkId`: after collaborator loss of the new link and a rebase it could delete the old link; after a committed-but-lost old DELETEresponse and reload it instead looped asking for reload despite replacement already complete. Preserve the staged state, validate both saved link identities on reload, preserve old when replacement is absent, and reconcile oldmissing/newpresent safely. Add DELETE409/reload/delete-only retry plus these membership cases.

## Verified current contracts

The actual Brand route/service DTOs accept versioned bulkPOST `{usage, assets:[{assetId,expectedAssetVersion}], expectedRevision}`, classifyPATCH with usage/linkId/revision (route overwrites linkId from path), and strictDELETE with expectedRevisiononly. Shared UUID idempotency header generation is provided by the existing mutation helper. Attach/classify/detach are Brand association operations, not Creative byte deletion. Replacement deliberately uses attach-first followed by a separate old-link detach; full-capacity fallback explicitly asks the user to detach old before a separate attach and makes no atomic-replacement claim.

Library uploads use actual Creative helper with library/demo context, select up to20files across repeated selections, and retain failed selected files/ready refs for retry. Manual past-ad image/video selection matches the independently reviewed per-family Creative policy; server probes/readiness remain authoritative. Saved cards retain stable links/statuses for pending/failed/unavailable, suppress previews unless ready, and consume the server's sanitized nullable metadata. The scoped list traverses bounded50-item pages, explicitly errors on unsupported/incomplete traversal rather than claiming a complete empty library, and excludes product/pronunciation collections. The bridge remounts by kind and actual actor/workspace/generation key; actual shared API aborts and rejects stale scopes. Existing list-late-completion regression passes. Competitors delegation remains unchanged and auto-sorting claims were removed only from the authorized media region.

## Initial reviewer checks

`./node_modules/.bin/vitest run src/modules/brand/client/brand-media-library.test.tsx --maxWorkers=1` from `apps/web`: **1file13tests passed** (1.53seconds). Direct `tsc --noEmit` **passed**. These tests use mocked presentation, transport and Creative upload responses; they do not establish actual route/database/storage or browser acceptance. Additional staged/retry regressions were requested for the source defects above. No live provider or database was accessed.

## Initial author-frozen checkpoint

Hashes supplied for the reviewed pre-correction checkpoint; the final independently hashed freeze below supersedes them.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/client/brand-media-library.tsx` | `297e2476327a17dac80e3720f4723764b4146259610554201f6c2c6d5ec24e51` |
| `apps/web/src/modules/brand/client/brand-media-library.test.tsx` | `11c9307116ccad6f7a0285e1126f6f338964ff32a50dadd1855d4bad1da5e50a` |
| `apps/web/src/components/fastlane/brand.tsx` | `cd762f4c72bfe10bebe177191739ae8e46d31ebe6b73f5deeaa373604e6ce0fd` |


## Final independent source re-review

**SOURCE PASS for the final three-file manifest below.** All initial findings are closed. The shared helper receives stable mutation body identity and retains the exact first revision/key across incidental displayed-revision refreshes. Explicit conflict rebase resets intents; successful explicit quota detach resets the failed attach intent before the separate attach uses the committed new revision. The corresponding component regressions now assert exact serialized body/key retention and quota transition revision8/new key.

The staged replacement ref survives library reload without changing effect dependencies. With both links present the attached selection is retained and Finish issues only DELETE at the newly rebased revision/key; no second upload or POST occurs. If the new link disappears, reload clears the stale stage and restores a ready draft while preserving the old association. If the old link is already absent and the new link remains, reload recognizes completion and clears the staged draft without an extra write. These cases are covered by interaction tests and source inspection. Replacement remains a clearly separate attach-first/detach workflow, with explicit full-capacity fallback, not an atomic replacement guarantee.

Reviewer independently reran from `apps/web`:

```sh
./node_modules/.bin/vitest run src/modules/brand/client/brand-media-library.test.tsx src/modules/brand/client/mutation-request.test.ts --maxWorkers=1
./node_modules/.bin/tsc --noEmit
```

Result: **2files25tests passed** (17library component tests plus8mutation helper tests), **direct TypeScript check passed**. Independently hashed all final three files and verified the previous five product PASS files remain byte-identical. No further confirmed source blocker was found. Route DTO/header compatibility, manual mixed-family past-ad purpose, unavailable-card retention without previews, bounded truthful pagination, actor/workspace keyed bridge, request/upload aborts and existing Competitors delegation remain as assessed above.

Tests use deterministic presentation/upload/HTTP substitutes. No actual decoder, upload/probe/private preview/storage, native database, signed-in browser or release acceptance is implied. The source verdict is bounded to this exact freeze and inspected supporting contracts.

### Final three-file byte manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/client/brand-media-library.tsx` | `4c9b3d10242e7b0bdbaf77cbe0a2a7bc692636df14d19ff9d74fe73e49e9db16` |
| `apps/web/src/modules/brand/client/brand-media-library.test.tsx` | `0b058a7aaa39196a16ad1afbeb7c8a81962b4e241e793cd0d4ad20bbd565a5c2` |
| `apps/web/src/components/fastlane/brand.tsx` | `cd762f4c72bfe10bebe177191739ae8e46d31ebe6b73f5deeaa373604e6ce0fd` |

Supporting contracts inspected/used (not new implementation edits in this slice):

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/client/mutation-request.ts` | `c26e6321ef8f2ecf208d60a880e5b5a8de1eb6987bd2cbe4056b6e6b3d95230a` |
| `apps/web/src/modules/brand/client/mutation-request.test.ts` | `172d2426a2fcce1df02567f5e3aca29e157fc21efca4c0c39cfeb180c83f7e85` |
| `apps/web/src/app/api/brand/[workspaceId]/media/route.ts` | `55b47d4cd04906198f6d3ede4ac9fbdfdcb6cf2e454753d5495c63de5eb2793a` |
| `apps/web/src/app/api/brand/[workspaceId]/media/[linkId]/route.ts` | `def49d3397f95a12921a88394677b951158c9b2583a53c69cc7ba6b10b10288b` |
| `apps/web/src/modules/brand/domain/media.ts` | `9b0141eebcb75ea6a3adfa70a46ea107c61afc75d1f710b2075285a5ac9a3dd5` |
| `apps/web/src/modules/brand/application/brand-media-service.ts` | `2801104f9893fa0f4010096be4888b92fdac2827aa72ee14fb7d535571ee1e0d` |
| `apps/web/src/modules/creative/client/workspace-client.tsx` | `5b4bb5993ef947eba549915cc3ed33c21e9e440da4c7a8085b08fd0ef6d72184` |
| `apps/web/src/modules/creative/client/workspace-scope.ts` | `cd50139c8f2973ef7f0752dad337fe075cfbbf6be3d4032aac9af2aa66a0bfbd` |
| `apps/web/src/lib/client/api-fetch.ts` | `9ba509fd9e1e15f3bd7abc1d0b1cadfe1c9c3b3e8a1a8a25d88a5443d381f0e2` |
