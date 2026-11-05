# W01 private origin diagnostic delta review

Verdict: **PASS** for this bounded diagnostic-only delta. No confirmed finding requiring repair. This review does not approve fresh external effects; root retains fresh-run authorization. Original failed runs remain failed and their request origin is not inferred from these synthetic tests.

## Exact reviewed source

Checkout `/Users/mf/dev/fastlane-grant-recovery-20261105`; actual diff contains only two modified JS files. Untracked existing `__pycache__` was left untouched.

- `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.mjs`: SHA256 `5da53bc09bd7fed34c31547dda62e87e1ab02f31e5419c993208924cc2fd387e`.
- `.cursor/skills/verify-slowlane/scripts/identity-session-bootstrap.test.mjs`: SHA256 `d9d696462305cf549b7adec20f45ac3a22933f3d8e3b71e2e5e88055d878ac3b`.

Read the complete two-file delta and relevant request ledger, durable private persistence, freeze and final-proof paths. No source/index edits, browser/auth/provider/DB/process control or live rerun occurred; only this report was written.

## Privacy and authority checks

`privateExternalEndpoint` (caller lines 69–85) parses with WHATWG URL, permits only HTTP(S), caps serialized origin at 512 characters, and returns null fields on invalid/unsupported input. URL.origin excludes username/password. The fingerprint is SHA256 of pathname alone: no raw path, query, fragment, request body or headers are added. The fields are added only for unexpected nonlocal origins, excluding the exact expected Clerk frontend origin. An origin remains identifying metadata and an unkeyed path hash can be guessable; both are intentionally authorized private diagnostics, not anonymization or public evidence.

The actual request handler still calls `markMutationUnknown("UNEXPECTED_EXTERNAL_MUTATION")` before constructing these fields (lines 739–742). No allowlist, response classification, auth ownership, credential scope, bootstrap exception, observer surface or acceptance predicate changes. Completion of an unexpected 204 may mark the individual transport settled but cannot clear the sticky run-level unknown flag; durable auth barriers and surface freeze still reject it. The existing real-handler synthetic telemetry POST204 regression asserts this unchanged blocking behavior.

Records remain subject to the existing 2,048-entry ledger cap; overflow is blocking. Persistence uses atomic private JSON writes with mode 0600, under the existing 0700 evidence directory. Existing result/proof request copies do not introduce a public publication path. The assignment-expression split in `markMutationUnknown` is semantically equivalent: initializes the same array once, then retains the same 64-reason cap. Import reorder is inert.

## Independent verification

- Actual `node --test .../identity-session-bootstrap.test.mjs`: **69/69 PASS**, 0 failed. Importing the helper and extracting the real ledger into the existing synthetic VM harness does not invoke the live main entry point.
- Both changed files: `node --check` PASS.
- Actual checkout: `git diff --check` PASS.
- Retained `/tmp/mvp-w01-origin-diagnostic-red-20261105.log` shows the new actual-ledger origin assertion initially failed because the field was absent; that original RED remains retained. Current green tests check credential/path/query/fragment/body exclusion, query/fragment-independent hashing, different path hashes, invalid/non-HTTP(S) rejection, and sticky unexpected-origin rejection.
- Biome was not independently rerun: neither checkout had the attempted `apps/web/node_modules/.bin/biome` path. Both attempts failed before execution; this does not contradict the author/root report of its own exit-0 invocation. No lint-fix command was used.

Limits: this is source and pure-regression validation, not a new browser experiment or attribution of the actual run03 request. The diagnostic is sufficient to distinguish unexpected origins in a future authorized run while preserving failure classification and private evidence handling.
