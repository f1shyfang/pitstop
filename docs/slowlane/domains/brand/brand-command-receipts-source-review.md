# Brand command receipt contract independent source review

Date: 2026-10-26 UTC. Reviewer `/root/review_reconciliation`; no model substitution, delegated review, or implementation edits.

**Historical five-file SOURCE PASS for the exact prior manifest below.** The final eight-file verdict appended below supersedes changed bytes and the prior pronunciation fast-path limitation. This supplements the earlier Brand source reviews; it does not inherit their verdict for changed bytes or grant native PostgreSQL, signed-in browser, provider, integration or release acceptance. All five frozen hashes independently match `brand-command-receipts.sha256`.

New core receipts persist only `{revision,result}`. Successful new commands return that committed revision separately as `committedRevision`; receipt replay returns stable original result/IDs/revision and reads the current profile through the supplied transaction. Legacy `{profile,result}` receipts contribute only their old revision/result; the historical profile is never returned as live UI state. The shared canonical operation/expectedRevision/payload hash, actor/workspace/key scope, advisory serialization and 24-hour receipt expiry policy remain unchanged. Matching replay returns before profile mutation callback, receipt insert, aggregate write or revision increment. Product wrapper projects media repository's retained revision into `committedRevision` while loading current profile on the same supplied transaction; no broader media repository receipt behavior changed.

Authorization remains outside this repository: actual route write composition reauthorizes current membership and takes Identity's workspace lock before invoking the command. Replay's current-profile read uses that authorized AppTx. The change does not add an authorization bypass or open another transaction for its live view. The existing route audit wrapper suppresses a second user audit when `replayed===true`; this source path was inspected, while the new repository test does not itself exercise real route audit insertion.

Existing clients consume profile/result/replayed and tolerate the additive committedRevision field. The special pronunciation-confirmation fast path still validates the matching operation/payload hash and expiry under its supplied transaction before audio-state checks, then loads current profile and returns replayed=true. Its lookup does not depend on receipt.response.profile, so both old and minimal core receipt formats remain compatible. This unchanged fast path retains its prior response envelope; this five-file review does not claim it gained the additive committedRevision field or normalize unrelated media command envelopes.

Reviewer independently ran from `apps/web`:

```sh
./node_modules/.bin/vitest run src/modules/brand/application/brand-service.test.ts src/modules/brand/infrastructure/drizzle-brand-repository-receipt.pglite.test.ts --maxWorkers=1
./node_modules/.bin/tsc --noEmit
```

**2files14tests passed** (5.86seconds); **TypeScript passed**. The new actual Drizzle Brand repository plus PGlite tests use real0000–0003SQL, two persisted members and a test-owned workspace-lock/membership gate. They verify stable saved product ID/original committed revision plus current facts after another member edit, unchanged receipt counts, legacy receipt decoding, and reuse after25hours as a new command. Existing service tests cover same-key changed-payload conflict. The fixture's membership gate is local test code, not a signed-in Identity route or native overlapping-session acceptance. No extra mutation callback or duplicate audit on replay follows the inspected branch; no native/provider acceptance is inferred from these tests.

No confirmed new source blocker found within this five-file receipt change.

## Exact reviewed manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/application/brand-repository.ts` | `62d307c59a0c415f618e6af52f111edd54d6217499883eccccd84019e0217c14` |
| `apps/web/src/modules/brand/application/brand-service.ts` | `fb58b87cb0055aa83be1b75e660e300b631d0280a8c1de60d0c6222dc6779707` |
| `apps/web/src/modules/brand/application/brand-service.test.ts` | `701817c5212c856a29e35b5ec323992980b8ba1b92e5bc382939a85cc90ad5af` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.ts` | `428d6b9eed1739a056d6c80d3a6f4851e6261670e9b52c798522417496db64c4` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-repository-receipt.pglite.test.ts` | `bd1fb1578bf20eda0a4d5b2cac76c7a7578a17d8aebdfd78fb5368c10bf792df` |

Supporting unchanged authorization/client/fast-path contracts inspected:

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/presentation/http.ts` | `ec245f1aee78ccdf504527b5394d7f01d4c749817dc5dc4222b5296170c9ea9e` |
| `apps/web/src/modules/brand/presentation/runtime.ts` | `b2696cb6fc474d70ae3df654d10143cb38211038f07d36c34462c0afb7098d75` |
| `apps/web/src/app/api/brand/[workspaceId]/pronunciation/route.ts` | `594faf31c607e87a906fcdd6e44c8580cfe7a28e1ec1807a8bc7830b590a59ac` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-media-repository.ts` | `21f09218ee787ca9521b96fc883cfc25f7496f77fe6119fc87fa319cae637796` |
| `apps/web/src/modules/brand/client/brand-client.tsx` | `22ec2b6a33910ad05eda8ee979c956da7d10841faa48f2a7b203d3c4023563ac` |


## Final eight-file independent re-review

**SOURCE PASS for the final eight-file manifest below.** This supersedes the earlier five-file receipt checkpoint for every changed path; unchanged earlier conclusions are not treated as automatic approval of new bytes. No implementation changes were made by the reviewer.

The prior pronunciation replay envelope limitation is now closed. `findPronunciationConfirmationReceipt` returns typed `{committedRevision}` or null; it decodes valid safe nonnegative committed revisions from new `{revision,result}`, explicit committedRevision, and legacy `{profile,result}` formats. It rejects missing/invalid receipt revisions with a conflict instead of fabricating the live profile revision. Operation/payload/key matching and24hour expiry checks still precede decoding. The route's matching confirmation replay returns the saved commit revision with a separately loaded current profile on the same authorized transaction, skips text/audio confirmation, and returns replayed=true for audit suppression. Initial audio confirmation also projects its stable media receipt revision into committedRevision. Core normal replay uses the same validated decoder, with no historical profile returned as current state.

The new always-runnable fixture invokes the actual pronunciation POST handler through actual `runBrandRoute`, with controlled Identity/composition/receipt/profile ports. Both text and audio replay branches return the original commit revision alongside current facts, invoke neither confirmation delegate, and append no audit. The real Drizzle+PGlite fixture independently decodes legacy text/profile and media/revision receipt encodings. Current core profile/id/revision replay, same-key changed-payload conflict, original authorization ownership and expiry behavior remain intact. This is source/controlled-composition evidence, not a native or signed-in authorization journey.

Reviewer reran from `apps/web`:

```sh
./node_modules/.bin/vitest run src/modules/brand/presentation/pronunciation-receipt-route.test.ts src/modules/brand/infrastructure/drizzle-brand-repository-receipt.pglite.test.ts src/modules/brand/application/brand-service.test.ts --maxWorkers=1
./node_modules/.bin/vitest run src/modules/brand/presentation/brand-route.integration.test.ts --maxWorkers=1
./node_modules/.bin/tsc --noEmit
```

Result: **3files16tests passed** (1actual-handler replay fixture +4PGlite receipt tests +11service tests;7.53seconds); **TypeScript passed**. The native route fixture reported **1file11tests skipped** without a configured test database and is not counted as execution acceptance. One attempted native-fixture invocation from repository root failed module alias resolution before tests; rerunning from the required `apps/web` cwd corrected the invocation. This is not an application regression or a native test pass.

All eight manifest hashes independently match the final frozen bytes. No confirmed source blocker remains in this receipt-contract change. No native PostgreSQL, live provider, signed-in browser, integration or release acceptance is inferred; broad media-repository receipt behavior remains outside this scoped correction.

### Final eight-file byte manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/application/brand-repository.ts` | `3dc946b9fd3ec11f5968c5e7add41d9cb867c20e4d46394970521dae5f523eeb` |
| `apps/web/src/modules/brand/application/brand-service.ts` | `8ae6c59b4728186e6ea389dcbb666128b52a1bb4d6934822ffae3cf0c2e141b3` |
| `apps/web/src/modules/brand/application/brand-service.test.ts` | `701817c5212c856a29e35b5ec323992980b8ba1b92e5bc382939a85cc90ad5af` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.ts` | `f74427365fcc722a5f91a0860200bf57c5f8b08c04608305ccb010f29a8f379c` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-repository-receipt.pglite.test.ts` | `e4444ec4779c0dd01b1a3968d01e4ffa7bbd7bcf35fc2173717026b920e24790` |
| `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` | `30b841f4733b2a1321401675e2bd42cfd042ac2c07b6172e13f295870b945f84` |
| `apps/web/src/modules/brand/presentation/pronunciation-receipt-route.test.ts` | `074b6f467907653ab7238480df291b2b20f02b2efec723045232346eb735b78d` |
| `apps/web/src/app/api/brand/[workspaceId]/pronunciation/route.ts` | `54914608f23825eb6818b1da4db79711acaec630be36f80f75a2f5d0bdc488c9` |
