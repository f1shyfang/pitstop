# W01 exact cache-invalidation observation

Source base1c751017, only four leased helper/test files changed. No app/browser/auth/provider/native effects, environment reads, dependencies changed, commits or pushes. Run10 remains FAIL; missing historical action header cannot be reconstructed from its route/status. Original diagnosis: `/tmp/mvp-w01-run10-server-action-diagnosis-20261105.md`.

## Exact classification
A candidate must be POST to the owned exact `/sign-in` URL without credentials/query/fragment. It is not immediately accepted. The only request header reads are `headerValue("next-action")` and `headerValue("accept")`; ID must be40 lowercase hex and Accept exactly text/x-component. No action request body, cookies, router-state headers, RSC body or manifest encryption key is retained.

A bounded current owned `.next/dev/server/server-reference-manifest.json` read (max1MiB, fail closed) must uniquely map this ID to invalidateCacheAction and the sign-in worker. The filename realpath must equal the installed module resolved from that owned app's node_modules. Installed source bytes are bounded16KiB and must hash to reviewed `0024a67c69cafa514a031efb6d02a84f943ad430820ccc67c2c7201c72d8665b`. Duplicate/edge/foreign/export/worker/ID/source mismatch fails. Safe projection retains only protocol, action ID, source path/hash, raw manifest hash, export and worker; never raw manifest.

Header/manifest work and response content-type observation are bounded5s and tracked. Only actual finished2xx plus RSC content-type settles the classified request. This attests a known cache-invalidation invocation and finished RSC transport ONLY, never successful business handling. Existing UI/session/DB acceptance assertions remain the authority. Unknown actions, wrong response type,4xx/5xx, missing finish and failed transport still block. A conditional existing bounded drain before the next auth effect prevents pending asynchronous candidate classification from passing the durable effect barrier.

Python independently resolves and hashes the installed module and current owned manifest, rebuilds exact safe projection, validates request route/ID/header/finished2xx/RSC metadata and compares every binding field. It does not trust a JS accepted boolean. Conservative limitation: if the dev manifest changes bytes after observation, stopped verification refuses its hash mismatch, even if logically equivalent; no stale manifest reuse or blanket waiver. Missing uncompiled action entries also fail closed.

## Verification
- `/tmp/mvp-w01-cache-action-red-20261105.log`: new imported binding regression failed against original helper (missing implementation).
- `/tmp/mvp-w01-cache-action-green-20261105.log`:162 JS pure/extracted-function tests PASS.
- Python pure validator suite:6 PASS, including temporary local manifest/source fixture and independent binding recomputation. No database or process operations.
- Actual extracted ledger tests cover valid settled transport, missing/wrong action IDs, missing manifest, wrong Accept/content-type,400/500, failed/missing finish, query/foreign origin and no body read. Extracted auth barrier test proves no next effect on pending classification failure. Projection negatives cover source/hash/export/worker/duplicate/edge ambiguity. Python additionally rejects forged retained projection and changed installed source.
- Node syntax and git diff --check PASS. Biome formatting completed; preexisting informational suggestions/one optional-chain warning remain (no unsafe rewrite).

## Frozen SHA256
- `identity-session-bootstrap.mjs`: `4a256a8e32e2b5a85779d6438082baafa70bb65d222f16621056c84dfa1e6604`
- `identity-session-bootstrap.test.mjs`: `7945cc18d5ec9d43dea831cf41c1e21e6c259265039fff7fcdf48ff8dbf2f79e`
- `identity-session-lifecycle.py`: `392ed2847613b5e5c2d45b9ae35a85fb09dbefabd151b0b3c7481297cc7d7f11`
- `identity-session-lifecycle.test.py`: `dfae807a3f0c9453e3acb22b4d80dfaa3023e853e696d445e642d22441244fe7`
