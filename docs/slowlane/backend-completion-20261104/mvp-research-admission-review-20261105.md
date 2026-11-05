# Source research admission candidate review

Verdict: **PASS for the isolated coordinator candidate.** No confirmed defect requiring repair before the next integration step. Native admission/rollback/concurrency proof and real route/runtime composition remain pending; this is not feature acceptance.

## Exact scope

Read-only review in `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`, branch `MichaelF/backend-research-admission-20261105`, base `bbea92ed2eb5c9465cea3cfec8c3a8a5c1fa7a17`. The actual status showed only the two new untracked leased files. Verified SHA256:

- `apps/web/src/modules/intelligence/infrastructure/pilot-research-admission.ts`: `2c833a7a8806475c031ce9a945da0c1e654387b3bbdb39dec2d5f6dac9a7ee45`.
- Adjacent `.test.ts`: `dcefc44b86c1bc41cd5a7405d560ab1df4b7c0dcc385e6c9eb1299fbf5eefc2c`.

Read both complete files and the actual Identity workspace checker, keyring/parser/digest/query contracts, Billing admission scope and repository adapter, repository workspace/generation/receipt implementations. Also read `/tmp/mvp-research-admission-implementation-20261105.md`. No source/index edits or DB/browser/auth/provider effects. Only this report was written.

## Verified behavior

**Identity and replay.** The supplied actor is snapshotted before awaits and passed to actual `requireWorkspaceInTransaction(...,"owner")`, which locks the real Identity workspace and reloads workspace ownership and membership rather than trusting the supplied role. Permanent replay checks happen before entering Billing, active-grant availability or current readiness/config checks. They use all retained key-derived request digests within exact workspace+actor, reject missing retained-key coverage, ambiguity, scrubbed state and changed command, and reload only content-free status from the original pilot job/operation. SQL predicates plus validation bind job, requested_by, source type and accounting protocol. No TTL receipt or reusable-active-job result grants replay authority.

**Rotation and unresolved work.** The frozen keyring is re-parsed from its secrets and its derived IDs checked; the reviewed same-ID/changed-secret forgery is refused. Coverage is not silently truncated. For new work, unresolved scope coverage is workspace-wide and matching checks consider every retained key. They use `final_revision_id IS NULL`, independently of job failed/cancelled status, so an unknown semantic operation continues to hold its slot. Configuration, generation or operation changes cannot evade the existing semantic digest contract. Request and scope domains are distinct.

**Order and transaction.** Existing Identity workspace lock precedes the real Billing prefix, then repository Intelligence state locking. The real Billing adapter itself takes current-owner/grant/research-usage locks before yielding its scope. The coordinator repeats replay/coverage after entering that scope; the real private prepared token is passed unchanged to commit. No transaction is opened here. The repository currentGeneration call reuses the supplied transaction and workspace state lock; no independent connection is used.

The new job UUID, one-child source plan and canonical intent are internally constructed. Only source types are accepted, with existing bounded query validation and matching Tavily readiness; disabled Meta/synthesis is not opened. The writes are job → operation → child → permanent request binding → committed safe receipt → Billing commit/hold/audit → queued audit. Raw client request keys are absent from persisted identifiers; the receipt carries job ID/outcome and HMAC command identity rather than plaintext query. The accepted query remains in the job's content-bearing input_refs as designed. Prepared IDs/hash shape and the returned Billing reservation/state/policy/intent binding are checked. Unexpected Billing replay without the permanent binding is rejected rather than adopted.

All awaited failures propagate. There is no fallback new slot, swallowed commit/audit error or producer write after Billing commit. The caller must await this function within the actual outer AppTx and return a successful API response only after that transaction commits. Deferred family constraints, receipt birth checks and actual rollback are not proven by this isolated function's resolved promise.

## Independent verification and test limits

- Focused Vitest actual command `node node_modules/vitest/vitest.mjs run src/modules/intelligence/infrastructure/pilot-research-admission.test.ts`: **34/34 PASS**.
- Root-installed Biome check on both files: PASS, no fixes.
- `git diff --check`: PASS.
- Full TypeScript checking was reported PASS by the author; not repeated in this focused review.

The tests exercise the real Identity checker and private prepared-capability implementation with controlled SQL/repository/Billing adapters. They validate ordering, exact-token identity, retained-key replay with disabled readiness/unavailable grant, post-prefix replay, ownership/membership rejection, missing keys, changed/scrubbed/ambiguous/foreign bindings, unknown scopes, source-only dispatch, invalid preparation and failure propagation at each major write/commit/audit boundary. These assertions support control flow and SQL construction; the mocked result rows do not prove native query execution, database rollback or concurrent visibility.

## Integration gates retained

Next proof must use the actual coordinator against canonical SQL and real Billing, including exact replay after revocation/readiness change, held admission with required receipts/audits, mutation/audit/commit failure rollback, concurrent same-request/semantic admission and key rotation. Include the real repository's receipt conflict behavior and state initialization, not just mock write counts. Real default composition, genuine current authenticated actor, full server-retained keyring, configured readiness and route handling remain caller responsibilities. No production admission, provider dispatch or successful feature journey is claimed by these two files.
