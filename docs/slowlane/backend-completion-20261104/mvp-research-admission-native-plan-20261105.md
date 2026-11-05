# Canonical native admission coverage — source-only preparation

Reviewed source committed only in boundary checkout as `5e1b638fa564a7a99667e5a1ec95dd85c28c9089` on `MichaelF/backend-research-admission-20261105`; no push. Commit hooks preserved the reviewed source/test hashes. Root integrated it separately as d9e839af.

New untracked candidate: `apps/web/src/modules/intelligence/infrastructure/pilot-research-admission.postgres.integration.test.ts` in `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`. SHA256 `876a3634937405a0c77b0f70e988de63c499fd494e2e6eb779605dbb6c4934b0`.

## Shared fixture dependency

Read-only inspected the evolving `pilot-research-protocol.test-fixture.ts` in `/Users/mf/dev/fastlane-research-protocol-tests-20261105`. The candidate imports its openResearchFixture/ResearchFixture exports; it does not copy or modify that fixture. Root must first integrate its frozen reviewed four-file change and provide the resulting base. It currently supplies actual canonical18-migration isolated schema, exact approved local/CI database identity checks, real Identity owner enrollment/grant, real IntelligenceRepository and Billing runtime with registered verifier, and finally exact schema/connection cleanup. This source candidate does not call its synthetic reserve/newCommand helpers: every accepted job is created through the actual coordinator.

No native execution, provider/app/auth/browser action occurred. Biome passed for the new file. Full type checking and native discovery/execution remain pending fixture integration; missing import is expected until Root provides that base. Existing two reviewed admission files remain unchanged.

## Prepared cases

1. Real admission transaction commits job/op/child/permanent binding/receipt, one original held line, research usage and exactly the required held/queued audit actions. Assert native input_refs is a JSON array containing the approved query and call canonical assert_family. This deliberately reproduces any postgres-js JSON parameter issue before authorizing a source repair.
2. Genuine Identity checker reloads membership/ownership: a foreign actor without membership, then a member falsely supplying owner role, cannot write in the target tenant.
3. Existing permanent old-key replay survives explicit receipt expiry, rotated active key with retained old key, revoked actual grant, disabled readiness and invalid new config; counts/usage unchanged.
4. Missing retained key, same client key with changed command, and scrubbed permanent binding are rejected without new effects.
5. Unresolved semantic scope rejects a new key despite rotation, changed config and generation; original hold preserved.
6. Concurrent same-key real transactions converge on one job/hold with one readonly replay. Concurrent different-key/same-scope transactions yield one success and one unresolved-scope conflict, without double hold.
7. Inject failure after the real receipt write and after the real queued audit write, inside actual outer transactions; read back job/op/child/binding/receipt/reservation/audit counts and all usage rows equal to the preattempt snapshot. Unlike the pure tests, these cases are intended to prove actual rollback once run.

## Next bounded sequence

Root integrates frozen shared fixture and provides base; preserve this new untracked test while updating the branch only as directed. Run full types/format/import checks, inspect any fixture API changes, then freeze exact candidate for independent review. Only after Root GO run the canonical suite with exact approved local URL under the native lease. Preserve actual failure output and identify whether a failed gate is implementation, test construction or fixture; do not patch admission on suspicion. Any source repair requires reproduced failing invariant and renewed review. Native deferred constraints, rollback and concurrency remain unproved until that run passes.

Further route/default composition and real provider dispatch remain Root-owned subsequent work. This test does not activate Meta/synthesis, exercise external providers or claim live product acceptance.

## Shared fixture integration update

Authorized cherry-pick of cb79f8d6fb7b5767b210f4bc22f6b9b58e970900 completed as e742394a on the existing admission branch. Shared fixture bytes match that commit; the new untracked admission suite was preserved unchanged. Pure/import-only Vitest with both native environment variables explicitly removed:34 passed,9 native cases skipped. This confirms import/discovery without database effects; skipped cases are not native proof. Biome passed.

After independent source review and explicit Root GO, from boundary `apps/web`, the bounded intended command is:

```sh
PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL=postgres://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 PILOT_RESEARCH_NATIVE_REQUIRED=true node_modules/.bin/vitest run src/modules/intelligence/infrastructure/pilot-research-admission.postgres.integration.test.ts --maxWorkers=1 --no-file-parallelism
```

Only the dedicated admission file is selected. Shared fixture rejects any other local database/cluster identity, caps connections at5, statement timeout15s/lock timeout3s/connect timeout5s and uses an exclusive random namespace with exact finally drop/readback/connection close. Suite setup timeout120s. Preserve full test failure output and schema identity/cleanup report. No native command has been executed; W01 owns the active effects lease. No source repairs are authorized merely by the input_refs hypothesis.

Final source-only verification: full web TypeScript checking passed after replacing raw fixture workspace UUIDs with the actual branded owner-context workspace IDs in the two foreign-context tests. No production files changed. Final candidate SHA256 supersedes the initial preparation hash: `1b863dab9424321449775b5943ac71b844eab3a9a836bd97dcda12bb3238a016`. Biome and whitespace checks passed. Base HEAD `e742394a02076c2f8f1a007e0841d61c2280f219`; only the new native admission test remains untracked. Native execution is still pending review/GO.

## Independent review repairs (source-only)

Reviewer recovery_native_fallback identified two proof gaps. Both are repaired only in the new native admission file. Foreign actor/member tests now require exact real Identity codes and messages (`NOT_FOUND`/`Resource not found`, then `FORBIDDEN`/`Workspace owner access required.`). Unrelated SQL errors cannot satisfy them.

Both concurrency cases now use a shared bounded gated transaction: first actual coordinator call completes inside its still-open outer transaction, retaining its actual locks; second transaction records a distinct backend PID and attempts the same coordinator. A polling read requires `pg_blocking_pids(secondPid)` to contain firstPid before release (2s observation deadline, shorter than fixture3s lock timeout). The first gate has5s timeout. All transaction promises are rejection-observed immediately, and finally always clears timer, releases gate and drains both transactions. Fixture15s statement/3s lock timeouts remain active; concurrency cases have30s test budget. After observed blocking, same-key must replay exact job; different-key must return the specific unresolved-scope conflict. Both read back exactly one family/hold.

Final amended SHA256: `5c14fb5a45b3294233e1191ca52fc65e1e24b45d3b591e6c533958ea5b13da5b`. Full web tsc, Biome and whitespace checks passed. Native-env-unset import/pure run34 passed/9 native skipped. No native execution or other effects; renewed independent review and Root GO remain required.
