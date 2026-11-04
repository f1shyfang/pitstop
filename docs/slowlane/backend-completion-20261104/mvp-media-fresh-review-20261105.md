# Independent fresh review — Brand existing-ready media recovery

Verdict: **PASS for the bounded implementation; no confirmed substantive regression found.** Reviewed commit `73a5fa8174322ff359a93ad8c5433f98e58c98be` in `/Users/mf/dev/fastlane-backend-next-20261104`, product commit `242a45a5`, against `6825373b`. Scope: Brand picker/component tests and new native journey. This is not browser, provider, CI or merge acceptance.

## Evidence

- Read the corrected reproduction and plan review, main checkout's applicable `apps/web/AGENTS.md`, installed Next `use client` documentation, changed implementation/tests, production caller, workspace transport, mutation-key machinery, Creative handler/runtime/repository/usage policy and Brand route/adapter composition.
- The recovery path explicitly opens Creative listing in `library` or `demo_video` context, retains exact numeric-list-version as a string reference, and selects without a File. `uploadSelected` excludes null-File references. Existing Brand association receives the original ID and exact version. The corrected remount regression persists its mock association and observes the saved preview affordance after Brand refresh, retaining one total upload.
- Ready-list validation checks context/status, allowed MIME/mediaType, positive safe version/measured bytes, finite nonnegative video duration, image dimensions and applicable bytes/duration bounds. Source comparison matches current Brand policies for this bounded flow. Server remains final authority for changed/foreign/revoked references.
- Listing pagination has user-driven continuation without an arbitrary page cap, including all-ineligible pages, deduplicates IDs, detects repeated cursors and resets across scope/lane changes. Later-page errors retain rows/cursor; retry uses that cursor. Listing results are fenced by scope, abort and request identity, including close/reset. Existing mutation command-key/revision replay is preserved.
- The only production `BrandMediaLibrary` render is `apps/web/src/components/fastlane/brand.tsx:83`, through `MediaUpload`; its key includes both `kind` and `workspaceScopeKey(workspace)` at line 84. Actor/workspace/generation/lane changes therefore remount the component. An initially suspected inherited `attachSelected` catch/finally setter leak under an artificial unkeyed rerender is not a confirmed production defect: the old component's setters cannot change the new instance. Real workspace APIs also abort old-scope transport. No fix is requested for that artificial scenario.

## Executed tests

Node 24 from `/opt/homebrew/opt/node@24/bin`, installed pnpm, no installs/source edits:

1. `pnpm --filter @repo/web exec vitest run src/modules/brand/client/brand-media-library.test.tsx src/modules/brand/client/mutation-request.test.ts`: **2 files / 38 tests passed**.
2. Preflight query verified allocated native DB `test_mvp_media_20261105`, OID `44703`, current/session role `backend_test`, address `127.0.0.1`, port `55484`.
3. `PILOT_CREATIVE_TEST_DATABASE_URL=postgres://backend_test@127.0.0.1:55484/test_mvp_media_20261105 pnpm --filter @repo/web exec vitest run src/modules/creative/infrastructure/media/brand-ready-media-native.postgres.integration.test.ts --maxWorkers=1`: **1 file / 1 test passed**. Existing loopback/test-name guard unchanged.
4. Post-run read-only inventory found **zero `creative_brand_media_*` schemas** in that allocated DB. Repository status remains clean.

The native journey executes real shared Identity membership, pilot enrollment/quota, canonical migrations, Creative upload/finalize/list service/repository, actual default-composed Brand POST/GET routes, transaction-bound Creative association adapter and persisted Brand links. It checks exact-version replay, unchanged storage usage/effect snapshots, foreign asset denial, stale version denial and member removal read denial. Auth is mocked at Clerk; storage and probe are deterministic substitutes. Its unique random schema is dropped; public extensions remain as authorized fixture setup.

## Limits, not additional merge requirements

The native Creative side uses the real handler factory with injected ports, rather than the top-level environment-driven media runtime. It does not prove provider enablement, actual multipart transfer, decoding, recovery worker acceptance, private redirect execution or a browser media render. Preview proof is the private exact-version URL returned by the real adapter/Brand list, not fetching provider bytes.

Component tests do not individually execute every malformed value/boundary, later-page failure retry, repeated-cursor case or overlapping same-scope close/reopen request. These paths were source-reviewed; no coverage percentage was generated. A malformed hypothetical `demo_video` image DTO is currently listed, but selecting it fails local usage validation and cannot attach. The production media service forbids that context/type combination; this is optional robustness coverage, not an established production defect.

No other database, provider, production setting, browser or external write was used. Root retains browser/CI/merge gates and the user's MVP deferrals.
