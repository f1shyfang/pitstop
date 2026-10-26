# Independent technical specification review — round 4

Reviewer `/root/spec_review`, separate from author `/root`. Date: 26 October 2026. **NEEDS CHANGES — one consumer-admission finding.** Full amended specification read against closed PRD/coverage and plan-round1 findings. Prior spec closure applies only to prior bytes. Model routing inherited, not independently provider-verified. No implementation/tests executed.

Reviewed SHA-256:

- tech-spec.md `f02a6170240e1ef2f14cfd03cc766c3b5dc46658bff3b6db215ca25026422e63`
- prd.md `0a1e178c8d98543a97545644d5afa91db255e9a596516bb1eb1f1318325f9204`
- coverage.md `8e31e94f0d039c6ba2cd020579efd10b51a8bcc5c7188895d365f5932c1a6a5f`

Independently inspected pinned Brand refresh job route and refresh-jobs.ts; Planning identity-runtime.ts, postgres-repository.ts appendMessage, postgres-relay-store.ts claim input reconstruction; Creative generation-handlers.ts, shared-identity.ts and generation-access.ts. Current Brand route actually uses POST apply, GET status and DELETE dismiss; known-ID lookup exists but recent discovery does not. Planning actual AppTx exists only before toSqlConnection; appendMessage itself owns the current idempotency claim/replay. Creative quote preparation and persistence are separated around outside-transaction quote issuance, with actual tx hidden by CreativeTransaction; the proposed closure/WeakMap bridge is labelled new rather than current.

## Verified closed cross-document findings

PLAN-R1-1 method correction is accurate. PLAN-R1-2 now has concrete bounded authenticated discovery/index/repository/client selection and reload/poll fences consistent with BK6. PLAN-R1-3 now identifies actual producer/worker files, snapshot persistence/hash preservation and genuine-AppTx consumer bridges, but its Planning admission ordering needs the correction below.

## SPEC-R4-1 — Medium — Planning pre-append capture cannot use appendMessage's private replay decision

The new consumer section says Brand adapter captures before invoking SQL-only appendMessage, while also requiring message/request idempotency lookup before capture. Actual appendMessage owns claimIdempotency/findIdempotency and can return an existing result without entering request creation. The described pre-call capture is not connected to that private decision; a lost-response replay could attempt capture first, fail on a stale expected revision or create unnecessary capture before discovering it is a replay. Merely adding snapshot to appendMessage's input/hash does not establish the required ordering.

Specify a proposed transaction-bound admission callback or equivalent explicit repository refactor: appendMessage validates/claims original command identity first; an exact replay returns before invoking Brand. On a newly claimed command it invokes a provided callback using the actual tx/context closure held by identity-runtime, after replay handling but before thread/business row locks/request writes; callback captures once and returns snapshot ID/payload/hash. Then appendMessage persists those fields without changing command identity to the newly observed result. Hash client selector fields (expectedRevision/product/schema/requestKey) with original text/intent for request identity; do not make replay hash depend on a newly captured snapshot. All operations remain in the same actual Identity AppTx and roll back together. Verify callback not invoked for exact replay, invoked once for a new admitted message, stale request fails without message/snapshot, and later SQL failure rolls back capture.

All other prior findings remain closed; full PRD/spec coverage and ownership/migration/runtime limitations remain coherent. Full final-byte re-review required after this amendment. Specification gate remains open.
