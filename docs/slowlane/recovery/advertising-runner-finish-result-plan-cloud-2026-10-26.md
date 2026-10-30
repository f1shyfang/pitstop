# Advertising runner finish-result enforcement — proposed

Status: proposed plan only, requiring fresh independent GPT-6.1 Sol medium PLAN review and explicit root ownership/source GO before isolated GPT-6 Luna high implementation. Root alone integrates, commits and publishes master. This document grants no source, test, database or provider authority. Root's combined round7 remains undisturbed.

## Inspected source and actual defect

Inspected root HEAD `b50479457980de6a09704f96263e0bdc71378de1`; runner blob `80f1bf1903d71d9b2f67e76afcc5d8d04d7a5ed2`, server-composition blob `5e065ed9030920c9a9477854e2e97c78c5cc5b74`, operations-repository blob `0f80c1528eb0b25f3d1a032ae8c973e6d18b391c`. Root must select/recheck the exact implementation base and scope collisions before GO. Accepted parent-binding and budget-projection work remains unchanged.

Actual runtime path: internal Advertising job/CLI → `runAdvertisingJobBatch` → server composition `runBatch` → `runWorkspaceOperation` → `runAdvertisingOperations` → `makeRepository.finish` → `finishAdvertisingOperation`. The real repository returns `false` when operation state, lease owner, fence or lease expiry no longer authorizes finish; composition passes that boolean through. Every runner finish call currently ignores it and appends the requested outcome. A successful provider readback followed by a failed fenced finish can therefore report `accepted` without a durable accepted transition, and `runBatch` counts that optimistic acceptance. Rejected/manual/reconciliation summaries have the same defect. This is a source-confirmed counterexample, not an executed failure or native concurrency result.

The Advertising technical spec requires fenced current outcomes, stale-worker inability to overwrite newer state, durable acceptance distinct from uncertainty, and no redispatch of possibly sent steps. This package only enforces the existing finish result at its consumer; it does not extend terminal authority or repair unrelated repository clock behavior.

## Exact two-file implementation allowlist

1. `apps/web/src/modules/advertising/application/runner.ts` — only a local checked-finish helper inside `runAdvertisingOperations` and routing all existing finish branches through it before outcome reporting or continuation.
2. `apps/web/src/modules/advertising/application/runner.test.ts` — direct real-runner offline regressions and positive controls for this behavior, retaining all existing assertions.

No other source/test file, repository/composition implementation, domain/public API, worker capability, schema/migration/history, provider/OAuth/credential/media implementation, Billing/Planning/Identity/Creative/Publishing contract, UI, route/configuration/package or deployment change. Existing suites are later root regression targets, not write targets. Any necessary expansion returns for amended ownership review first. No worktree reservation or source ownership is inferred from this plan.

## Required checked-finish behavior

Define one local helper that accepts the existing finish input type, awaits the existing `input.repository.finish` once, and throws a fixed sanitized error when it returns `false`; proposed static text: `Advertising operation finish was not persisted.` Do not include token, provider response, actor, request, snapshot or arbitrary supplied error text. Let repository-thrown errors propagate unchanged, preserving current throw behavior; do not catch them to invent an outcome.

Every current finish branch must use this helper. Append its result entry and continue only after a successful `true`. Cover paused/activation acceptance, reconciliation acceptance/proven-no-effect/unresolved/manual escalation, missing activation/reconciliation contracts, pre-dispatch denial, prior reservation, budget expiry, heartbeat/reserve failure, activation verification failure, provider rejection/unknown response, missing remote ID and incomplete final readback. No branch may retain an unchecked direct finish call.

On `false`, stop that runner invocation immediately: no success-shaped return, optimistic terminal/result entry, second finish, retry, subsequent claim, next provider dispatch/readback/reconciliation or additional repository mutation. Preserve all effects already performed before the failed finish; do not attempt rollback of external I/O or compensate/reopen/requeue the operation. Existing expiry/quarantine/reconciliation machinery retains authority. The helper does not grant stale workers terminal writes.

Preserve existing repository rejection/error propagation, all successful outcomes, public types/return shape, provider sequencing, unknown-response no-redispatch rules, existing deadline behavior and successful boolean semantics. Existing composition already catches candidate failures and increments `blocked`; it must not count the failed finish as `accepted`, `rejected`, `manualResolutionRequired` or `unresolved`. No composition source change is authorized. The existing broad catch and unauthorized-job callback remain as currently implemented; this package does not redesign that reporting contract.

## Meaningful offline verification — proposed, not run

Call the actual `runAdvertisingOperations` with deterministic repository/provider test ports. Do not mock the runner or checked helper. A controlled finish returning `false` models the real repository's explicit failed-fence result; it does not establish PostgreSQL fencing or Identity authorization. All transports are synthetic/rejecting; no real HTTP, credentials, database, environment change or provider activation is required.

Required case table:

| Actual runner branch | Required failed-finish evidence |
| --- | --- |
| Confirmed paused creation and exact paused readback | `finish=false` rejects; no returned `accepted`; exactly one finish, no later claim/dispatch/readback. |
| Read-only reconciliation returns accepted | Same rejection/no acceptance; no redispatch, second reconciliation or finish retry. |
| Synthetic activation succeeds through final ACTIVE readback | Same rejection; explicitly synthetic test-only activation ports, not production activation authority. |
| Definitive pre-dispatch denial | Rejection instead of returned `rejected`; zero provider dispatch and no subsequent claim. |
| Unknown delivery / incomplete final hierarchy | Rejection instead of an unpersisted reconciliation summary; no repeated provider write or readback. |
| Manual escalation / absent required contract / reconciliation attempt cap | Rejection instead of unpersisted manual result; no extra effects. |
| Bounded-window stop, failed heartbeat/reserve or prior reservation | Rejection at attempted finish; no later claim, reserve, dispatch or finish retry. |
| Repository finish throws | Preserve the original error object; no wrapping, optimistic result or extra work. |
| All corresponding `finish=true` controls | Preserve requested outcome and existing positive return shape/continuation. |

For each applicable negative case assert exact one finish, the expected pre-failure provider/repository call counts and zero calls after the failed finish; use event ordering where necessary. Do not incorrectly demand zero historical effects from a branch that already dispatched. Retain existing unknown-response no-redispatch, revoked uncertain-reconciliation, reservation-before-I/O and exact-readback assertions. Prove the static false-result error exposes no synthetic token/provider payload.

Composition aggregate evidence belongs in the same allowed `runner.test.ts`: invoke the actual `createAdvertisingServerComposition().runBatch` with a nonempty synthetic persisted candidate and the real runner. Use isolated module-boundary repository doubles for claim/finish and explicit synthetic service/transaction fixtures; do not mock the runner, `runBatch`, or the finish helper. An actual pre-dispatch denial followed by `finish=false` must reach the existing catch and yield `blocked=1`, with `accepted`, `rejected`, `manualResolutionRequired` and `unresolved` all zero, no second finish and zero provider dispatch. Pair with `finish=true` to show the same branch counts its durable rejection. Restore module mocks/isolation. These are offline boundary fixtures, not genuine Identity authorization or database persistence. Existing `server-composition.test.ts` is a regression run target only; its empty-candidate control is not failed-finish evidence. Independent source review also checks that the actual catch remains before result aggregation. If this fixture needs a write outside the two files, return for explicit allowlist amendment rather than silently expand scope.

After root GO and release of the heavy-test window, root schedules focused `runner.test.ts` and existing composition/operations regressions with installed dependencies and one worker, plus scoped formatting and appropriate type checks. No tests, dependency install, PGlite/native jobs or wider batches are authorized during planning or root round7. Record exact implementation pin/command/nonzero execution evidence later; skips/unrun are not passes.

## Preserved blocked gates and sequence

Production credentials, Billing/Planning policies and provider prerequisites remain unavailable. Do not remove default denials, activate financial/provider effects, import archived runtime wholesale, or change accepted parent/budget behavior. Persisted credential-owner and terminal-only authorization design, private immutable image delivery, verified provider facts, missing OAuth/account/activation workflows and UI, Performance owner contracts and live proof remain separate gates. All ten domains remain unaccepted. Preserve original chats/refs/worktrees.

Sequence: fresh independent Sol medium PLAN review → explicit root ownership/GO and exact base → isolated Luna high two-file implementation → independent Sol medium exact-source review → root-scheduled offline/type/regression verification → root integration/commit/publication. No source or domain completion follows from this proposal. Only this new planning document was written; no source/worktree/commit/test/database/provider operation was performed by its author for this task.
