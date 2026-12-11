# W03 existing-event default delivery design review

Read-only design review of B’s proposed two-production-file increment (worker-runtime.ts and drizzle-repository.ts) in research-planning-default-delivery-20261211. No source edits, database/provider effects or tests. Source has not yet been frozen; this is a design disposition, not source/runtime acceptance.

Design bounded PASS; no substantive design blocker found. It implements the existing approved Planning cleanup propagation contract using the actual owning coordinator. It does not supply a new private-sharing readiness promise, activate source/opportunity resolution, fabricate retention policy or expand provider/Billing execution.

Actual existing default worker uses only overrides.planningInvalidation and selects all destinations beforeLIMIT. It reports sampled outbox length minus delivered, including maxOutbox0 returning apparent zero. Existing actual coordinator purpose-checks intelligence.jobs.run, locks workspace/Planning prefix, reloads persisted event, applies owning use invalidation, verifies exact stable receipt, ACKs matching generation and appends content-free audit in one transaction. Those actual guarantees must remain the sole success authority.

Proposed default actual coordinator binding, Planning eligibility beforeLIMIT, attempts/created_at/id selection and one bounded attempt per selected event fit the approved original obligation. A failed/ambiguous Planning event must remain pending and increment attempts in its own transaction only after the delivery transaction rejects/rolls back. This allows the next bounded invocation to select eligible later events instead of repeatedly starving behind the same ambiguity. Fair retry here is relative attempt ordering; it is not a new scheduler/backoff guarantee, persisted deadline or unbounded drain.

Source acceptance checks after B freeze:

- actual default import is used without test injection, while existing controlled override remains test-only; no generic acknowledgeInvalidation shortcut;
- planning destination filter precedesLIMIT, attempts ASC then deterministic created_at/id; unsupported destination retained;
- failure metadata updater validates genuine capability before and after effect, exact workspace/event destination and acknowledged_at IS NULL, incrementsattempts with one fixed content-free safe_error; raw exception/provider/customer text is never stored; invalid capability cannot leave mutation committed;
- original coordinator transaction is fully rolled back before the separate failure transaction; failure receipt/ACK/audit cannot leak or be guessed; a raced successful ACK makes failure update a no-op;
- actual total pending count, including unsupported and failed events, is reported at every worker return path (zero outbox budget, no research candidates, legacy dependencies unavailable, ordinary job completion); continuation reflects remaining work rather than onlyselected-page fullness;
- no immediate retry loop, extra provider dispatch, Pilot/paid unit, funding decommit or new source sharing. Existing Pilot considered/claimed/finished accounting, remaining legacy job budget, deadline/signal/batch limits and resolver/readiness unavailable defaults remain unchanged.

Finite proof must exercise actual default route/CLI dispatch into real coordinator, genuine existing persisted source correction/redaction producer, exact receipt/ACK/audit and rollback/replay, unsupported+ambiguous older events with maxOutbox1, failure retry ordering, maxOutbox0+expired budget, genuine capability denial/owner departure, preserved source-work accounting and no new-sharing activation. Portable5FAIL2PASS RED supplied by B is useful composition evidence but is not native default-delivery proof. C/root owns native execution under allocation guard. Broader retention/restore/private-sharing and wholeW03/MVP112 completion remain separately deferred.
