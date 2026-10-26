# Billing capture terminal reconciliation — proposed C1b amendment

Date: 2026-10-26. Author: continuation planning coordinator, GPT-6.1 Sol / medium. **Proposed contract amendment; no implementation, native execution, migration, integration or acceptance GO.** Fresh independent GPT-6.1 Sol / medium plan review and new-master ownership decisions precede code. Implementation uses GPT-6 Luna / high and exact-source independent Sol medium review. The new master remains sole integration owner.

Root ratifies the lookup-only intent. The first independent plan review required the routing, runner-disposition and provider-proof amendments below; this revision has **not** inherited a PASS. Source GO remains blocked until a fresh independent plan PASS and explicit ownership. This document changes no source.

Post-C1a ratification update: root also requires the precise result union and bounded native-test compatibility amendment below. This updated plan is **fresh independent review pending**, not source GO. C1a has no active writer; new ownership of the narrow composition/test portions is now proposed against its accepted integration.

## Source and execution boundary

Initial inspection used master `49c28b535e14049ac63bc78f8ab96661f5a6be15`, whose application source equaled `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98`. **Current proposed implementation base is exact post-C1a integration `f40247050fbdc5c8064796b9c7cd7df33779f090`** on `MichaelF/slowlane-cloud-integration-20261026` in `/workspace/slowlane-cloud-master`. C1a integration prerequisite is satisfied; any later base movement requires a staleness check before GO. No source, database, environment, provider, credentials, dependencies or network operations were performed by this planner.

C1a published checkpoint `3f1fd3078b062da694d5214f36b710405565477c` and reviewed checkpoint `fda099609ae0f003fcfb3ad8a0c0bf8540e75418` have identical tree `bb7abbaf35bf564fb911e2bb02bb26cce607b809`, independently checked here using local Git objects. Root relays native/default-factory plus three purchase/provider regression suites **23/23 passed, four files, 6.64 seconds**. This planner did not run them. Acceptance covers C1a's reviewed binding/testing scope, not C1b, complete capture recovery or all Billing requirements.

Staleness inspection confirms the post-transfer Billing source delta is C1a's real verifier binding plus its native test. The purchase actions, generic repository, dispatcher/runner, provider projection and Provisioning recovery/authentication seams described below remain the inspected existing contracts; Performance's six-file delta does not change those contracts. The binding is now available, rather than an unresolved dependency. Current C1a native coverage explicitly expects a still-`requires_capture` default retry to perform GET then another POST; C1b intentionally replaces that default-runner behavior with lookup-only retry/hold, so a narrowly scoped test amendment is necessary and authorized only through this revised plan's fresh review/GO.

Fresh root-relayed baseline results are **539 passed / 3 timeout failures / 76 skipped**, followed by focused **4 passed**, Identity native **12 passed**, and Billing summary native **7 passed**. These are root execution reports, not this author's results. The focused pass is not a full combined-green result. Historical transfer542/76 evidence remains historical. Root's new loopback55432 PostgreSQL18 container is available for future scheduled tests; the original stopped PostgreSQL17 instance remains preserved. No native execution is granted by this plan.

## Existing product/specification basis

- Billing technical specification §§3–4 separates trusted settlement of originally admitted work from current-member reads/new dispatch, requires no provider I/O inside locks, and retains original settlement authority after later revocation.
- Billing `purchase-authorization-addendum.md` requires original effect/key/proof provenance, lookup before retry, reconciliation of an ambiguous authorized send after deadline/revocation, and fresh proof/authority/expiry checks before an unsent attempt. A capture result cannot be inferred from authorization or checkout completion.
- Provisioning technical specification requires durable recovery reads when dispatch is disabled, authoritative lookup after ambiguous outcomes, exact operation binding and lease/fence checks. Financial observation cannot silently restore delivery/assignment eligibility.

The original capture addendum also requires current order/evidence revision and Identity fence for new capture admission. This proposal narrows the terminal path; it does not waive those admission requirements or invent supplier timing/protocol/configuration.

## Confirmed current blockers

1. Billing capture replay reruns current supplier verification before provider lookup; verifier depends on order recovery `clear`, current order version and unexpired local authorization.
2. Provisioning unknown capture calls `markOperationUnknown`, sets recovery `confirmation_pending` and increments order version. A truthful recovery transition can invalidate current replay proof before it retrieves remote cash truth.
3. Default Billing dispatcher obtains current-owner context before capture recovery.
4. Provisioning `claimNext` globally filters order creator to current owner/member and wraps all claims/results in current-owner transactions. Billing-only recovery cannot finish that projection after initiator removal.
5. Existing capture-effect rows store admitted supplier proof ID/revision/hash, original initiator and expected payment version. They do **not** establish a complete durable send-admission/owner fence. The existing generic repository `setEffectState` does not check worker lease when changing effect/outbox state.
6. `createBillingOutboxRunner.runOnce` currently completes any handler that resolves. A normally returned unresolved result would therefore incorrectly complete work. Conversely, a terminal transaction that already completes the outbox and consumes its lease makes ordinary `finish` return false and miscount successful completion.
7. Current Stripe `retrieve` can report full `paidMinor` from a paid Checkout Session without a PaymentIntent. `asEvidence` normalizes monetary state but does not establish the precise full-capture provenance required here. Neither is sufficient alone to admit terminal confirmation.

## Amendment A — Billing lookup-only admitted-capture reconciliation

Concrete root-requested result-shape ratification for fresh independent review. Exact spelling may adapt to safe existing types, but these discriminated semantics are mandatory:

```ts
reconcileAdmittedPurchaseCapture(
  capability: ServiceCapability,
  input: { outboxId: string; leaseToken: string },
): Promise<
  | { disposition: "lease_lost" }
  | { disposition: "retry"; observedEvidence?: PurchaseEvidence }
  | { disposition: "committed_completed"; evidence: PurchaseEvidence }
>;
```

This operation can retrieve financial truth and record the original effect. It cannot call capture, checkout, cancel or refund, create another authorization/effect, grant customer access or expose former-member financial reads.

`lease_lost` carries no evidence and grants no read projection. `retry` permits absent evidence when proof/payment selection is missing, legacy or inconsistent; optional `observedEvidence` must be an actual authorized persisted/normalized observation and never an invented placeholder. `committed_completed` requires actual evidence returned by the successful narrow atomic repository commit, including partial/full-refund state when applicable. Do not add a mandatory `PurchaseEvidence` field to all branches, cast missing data, invent financial rows, or return an independent state discriminator that can contradict disposition. Invalid inputs/forged capability fail with existing sanitized validation/authority errors; they do not fabricate a result. The dispatcher may project this result to the existing disposition-only runner union without returning financial evidence to a customer.

### Authority and authoritative selection

- Require a genuine currently enabled `billing.jobs.run` capability using existing Identity private-symbol assertion. Do not mint an ordinary purchase ServiceContext or bypass it using an object cast.
- Accept only a persisted claimed Billing `purchase_capture` outbox row with exact live lease/token. Validate strict IDs and bounded inputs before reads.
- Treat payload as locator/consistency data only. Under payment→effect→outbox locks load original operation/request/workspace/order/initiator/amount/provider identity from authoritative persisted rows; compare all duplicated payload values against them.
- Require the exact original capture effect, expected version and valid nonempty admitted supplier proof ID/revision/hash. Missing/incomplete/inconsistent legacy evidence remains held for explicit reconciliation; do not fabricate historical admission proof.
- Do not require current initiating-member status for this lookup-only authority. Current Identity purpose must remain enabled. Capability revocation before terminal commit denies commit and leaves work recoverable.

### Exact routing and absence of send authority

Every claimed `purchase_capture` with an admitted persisted valid-proof capture effect routes **exclusively** to reconciliation, before ordinary current-member context creation. This holds for pending/unknown effects, any attempt count, and exact already-confirmed duplicates. Existence of a payment/effect/outbox row, `pending` state, attempts/claim count, lease acquisition or a valid historical proof does not authorize any new send.

Unpaid/unresolved lookup never falls back to `captureVerifiedPurchase`, regardless of whether the original owner is still present or authorization remains valid. Incomplete/inconsistent legacy proof stays held by explicit retry/backoff without capture fallback. A genuinely new capture request must use the separate current-authority admission/dispatch path; C1b does not create or repair that path.

Already-confirmed duplicate work is validated against the same exact persisted identity/proof. The current rows do not retain the new explicit session/PaymentIntent capture projection, so a confirmed label or stored paid state alone cannot skip authoritative retrieval. Exact full-capture lookup can atomically complete this claimed outbox row while preserving newer payment/refund state, without unnecessary financial version churn or provider mutation. Contradictory/incomplete terminal evidence remains held.

### Immutable proof and current eligibility

The persisted admitted supplier proof fingerprint anchors this operation. Current `order.version`, recovery state or authorization deadline cannot replace it. Do not rerun current supplier-delivery verification merely to retrieve the already-ambiguous financial outcome.

Current supplier contradiction/revocation cannot erase real cash movement. Record exact financial truth without clearing quarantine, granting assignment, treating refunded delivery as eligible, or changing creator/owner identity. Existing effect proof is not retroactive proof of a durable send fence; this slice makes no such claim.

### Provider operation and terminal commit

- Release database locks before using only the existing provider `retrieve` operation. Retrieve the original persisted provider payment/session identity with exact immutable economics. No new provider endpoint/protocol is invented.
- Extend the internal provider result additively with explicit authoritative full-capture evidence, required by this terminal path. The actual Stripe provider must derive it from the original Checkout Session linked to the retrieved PaymentIntent: returned session ID equals the selected persisted session, session PaymentIntent ID equals returned intent ID, provider/currency match, and the intent proves full captured amount equal to the immutable order amount. For the existing Stripe protocol, require authoritative successful PaymentIntent capture state and exact full `amount`/`amount_received`; validate safe bounded monetary values and applicable charge/refund fields. Do not infer this evidence from Checkout `payment_status`, an arbitrary boolean, `settled`, normalized `state`, or `paidMinor` alone.
- Session without a PaymentIntent, incomplete/unlinked identity, partial capture, amount/currency mismatch, still-authorized/unpaid, canceled-unpaid or provider unavailability remains unresolved/held. `asEvidence` may normalize only after explicit full-capture validation; it cannot supply missing provenance. All unresolved cases prohibit capture fallback.
- Exact full historical capture remains confirmable after partial or full refund when provider evidence establishes that original full capture. Preserve cumulative original captured amount and the authoritative monotonic refunded amount; retain `partially_refunded`/`refunded` payment state while confirming the original capture effect. A refund is not a partial original capture. Neither result restores eligibility.
- Exact full capture evidence can confirm the original effect after local expiry, recovery/version changes or original-initiator removal. A stale lookup cannot overwrite a newer financial observation or reduce captured/refunded totals. Financial anomalies remain held for explicit reconciliation, not a new payment intent.
- Reacquire locks and revalidate enabled purpose, same live lease/token, immutable payment/provider identity and admitted proof fingerprint. Use payment evidence-version CAS; conflicting new evidence causes another lookup rather than stale writes.
- The narrow repository owns authoritative selection and one atomic lease/CAS terminal commit covering normalized financial evidence, exact original capture effect and its outbox completion. Do not implement terminal persistence as calls to generic `save`/`setEffectState`: those do not jointly fence lease ownership and financial writes. A stale lease cannot mutate financial state or completion. Return `committed_completed` only when that atomic transaction actually committed the matching leased row; return `lease_lost` when it did not own the fence.
- Keep paid/refunded/quarantined projections separate: confirmation of historical cash capture cannot revive eligibility after refund or supplier contradiction.

No migration is proposed for this lookup-only slice: existing proof fields, effect identity, payment version and Billing outbox lease provide its required anchors. If exact implementation discovers missing necessary durable data, stop and amend the plan rather than weakening proof or editing canonical SQL.

### Handler/runner disposition and outbox ownership

Extend `EffectHandler` compatibly to return ordinary `void` for existing noncapture branches or an explicit typed capture disposition:

```ts
type CaptureDisposition =
  | { disposition: "committed_completed" }
  | { disposition: "retry" }
  | { disposition: "lease_lost" };
```

The capture dispatcher must always propagate an explicit disposition; unresolved cannot resolve as ordinary `void`. Runner handling:

- `void`: retain existing ordinary handler completion for unchanged effect kinds.
- `retry`: call lease-fenced `finish(effect, "retry", boundedBackoff)`; increment retried only if it updates the claimed row. This is the explicit held/retry policy for incomplete legacy proof, unpaid or uncertain outcomes. No new unclaimable `held` state or release is introduced.
- `committed_completed`: the repository has already atomically completed the exact row and consumed its lease. Skip ordinary `finish`; count one completion from this validated successful commit result. Do not count it as a lost finish, retry it, or complete another row.
- `lease_lost`: do not finish, mutate or count completion/retry for another worker's row.

Thrown errors retain existing lease-fenced retry behavior. A crash after atomic commit but before handler return leaves a completed durable row; subsequent claims cannot replay it. A duplicate independently claimed row follows the exact already-confirmed validation path above. A failure before commit leaves the effect retryable. Tests must cover actual `runOnce` state and counters, not merely direct action return values.

### Bounded source scope at accepted post-C1a base

1. `apps/web/src/modules/billing/application/purchase-payments.ts` — additive reconciliation action, normalization reuse and minimal repository contract.
2. `apps/web/src/modules/billing/infrastructure/postgres-purchase-repository.ts` — authoritative selection and lease/CAS-fenced commit.
3. `apps/web/src/modules/billing/application/effect-dispatcher.ts` — route persisted capture recovery before ordinary current-member context creation; preserve other effect kinds.
4. `apps/web/src/modules/billing/application/purchase-payments.test.ts`.
5. `apps/web/src/modules/billing/application/effect-dispatcher.test.ts` — new.
6. `apps/web/src/modules/billing/infrastructure/capture-reconciliation.postgres.integration.test.ts` — new.
7. `apps/web/src/modules/billing/application/outbox-runner.ts` — explicit compatible handler/runner dispositions, retry ownership and accurate completion counters.
8. `apps/web/src/modules/billing/application/outbox-runner.test.ts` — new, including unchanged ordinary effect compatibility.
9. `apps/web/src/modules/billing/infrastructure/stripe-purchase-provider.ts` — additive exact full-capture evidence projection from the current real retrieve protocol; no new mutating operation.
10. `apps/web/src/modules/billing/infrastructure/stripe-purchase-provider.test.ts` — exact session/intent/full-capture/refund provenance regressions.
11. `apps/web/src/modules/billing/infrastructure/effect-runtime.ts` — narrowly wire the lookup-only action/capability into default effects composition under new exclusive C1b ownership. Preserve C1a's real supplied-AppTx supplier verifier and default direct capture factory; no unrelated subscription/cancel/refund/checkout changes.
12. `apps/web/src/modules/billing/infrastructure/effect-runtime.postgres.integration.test.ts` — **only** the existing default-runner still-`requires_capture` retry expectations and their directly dependent snapshots/replay fixture selection, as specified below. Preserve all other C1a coverage and guards.

C1a is integrated and its author is stopped, so the two narrowly described C1a files may receive new C1b ownership after fresh plan PASS/GO. This supersedes the earlier blanket prohibition on editing C1a's native test file; it does not authorize broad test rewrites. No existing shared consumer is weakened: preserve direct capture admission/proof/authorization and supplier behavior, make provider capture evidence additive for this terminal path, and retain ordinary noncapture handler behavior. Terminal dispatcher wiring must not silently invoke mutating capture replay when lookup reports unpaid. An unpaid admitted effect stays held until the separately approved dispatch-resolution path exists.

### Required compatibility change to C1a native retry coverage

At the post-C1a base the aggregate native test's `pi_recovery` scenario, around lines1127–1181, restarts the default runner after a response-lost direct capture remains `requires_capture`. It expects GET→POST, capture count2 and paid/confirmed/completed. C1b must retain the scenario and replace only that default-runner expectation:

- The restarted default runner retrieves the exact Checkout Session/PaymentIntent and performs **zero new POSTs**. The existing earlier direct attempt remains recorded; capture count stays1 and remote state remains `requires_capture`.
- Assert `runOnce` reports the owned row retried, with no completion; outbox is retry with bounded backoff and no live lease. Payment remains unpaid (no fabricated paid projection); original capture effect and supplier-proof fingerprint remain unresolved/unchanged.
- Adjust directly dependent transport-count and payment/effect/outbox snapshot assertions to the reduced GET-only operation. Keep the test enabled; do not remove the scenario, weaken to `claimed` alone, skip or delete assertions, simulate a second successful capture, or relax internal proof/authentication/lock checks to force a pass.
- The following completed direct-replay assertions currently reuse `recoveryOperationId`, which can no longer be paid under this policy. Preserve their original no-extra-HTTP/monotonic replay coverage by selecting the earlier genuinely paid direct-capture fixture (`operationId`/`requestId`/its original evidence ID) and taking corresponding before/after snapshots. Limit this fixture rebinding to those directly dependent replay assertions; do not manufacture a paid state for the held recovery fixture.
- Preserve the separate `pi_paidunknown` positive case: actual simulated remote success with lost local response is recovered by GET-only default lookup, with no duplicate capture and proper terminal commit. Preserve direct capture/proof negatives, SQL rollback, independent-session lock/no-I/O probes, missing-config/authority checks and real fixture/database guards unchanged.

Run the amended C1a native file together with the new terminal native suite under root scheduling, plus existing purchase/provider regressions. Both lookup-only unpaid hold and positive already-paid recovery must pass; no existing case is removed or skipped to accommodate the policy change.

## Amendment B — Provisioning capture-result projection

Separate ownership/implementation/review package after Amendment A's contract is accepted. Narrow the exception to persisted `payment.capture_lookup` work:

- Authenticate genuine enabled `provisioning.jobs.run`; discover capture lookup without current creator=owner/member filtering.
- Load original order/capture operation/outbox and verify exact workspace/order/original initiator/operation/lease/fence. Use a purpose-specific domain transaction wrapper, not a blanket relaxation of current `withWorkspaceMutation`.
- Use Billing's accepted terminal result contract and record only the exact admitted capture outcome. Root must ratify whether this port consumes Billing-persisted terminal evidence or requests lookup; it must not acquire a mutation-capable payment service by constructing a fake context.
- Retain current authority for supplier submit, initial capture admission, customer commands and unrelated jobs. Former members do not regain HTTP reads.
- Preserve newer cancellation/refund history, quarantine and `reconciliation_required`. Financial confirmation must not clear these or authorize assignment/publication.

Likely source scope, subject to a fresh bounded implementation plan: Provisioning `application/runner.ts`, `application/ports.ts`, `adapters/billing-purchase-payment.ts`, `infrastructure/drizzle-provisioning-repository.ts`, `presentation/runtime.ts`, and corresponding adapter/runner/native tests. Ratify the exact narrowed callback/port before implementation. Do not remove the global claim authorization without replacing it with this specific proof path.

## Separate initial-dispatch fence work

Lookup-only recovery does not repair new-send admission. A further centrally reviewed package must define current Identity workspace fence→payment/effect→Provisioning proof locking, current owner and exact current delivery proof/full authorization/expiry, and a durable admitted send identity/fence plus stable provider key.

Revocation winning before admission denies unsent work. An admission already committed/in flight retains original provenance and lookup authority; it does not promise recall of an external send. The precise linearization point must be explicit and tested. Terminal lookup never creates that admission or retries capture.

Existing columns do not establish the complete send fence. Root owns any durable representation/migration decision after metadata recovery; canonical0000–0011 remain frozen, reviewed0012 stays fixed, reserved Publishing0013 cannot be reused. No migration reservation or change is authorized here. Atomic customer order admission is another independent package and remains closed until its real same-AppTx consumer is adopted.

## Required verification

Amendment A:

- Remote capture succeeds/local result is lost; then authorization expires, recovery/version changes and initiator is removed. Lookup confirms original cash truth with **zero capture POSTs**.
- Provider still authorized/unpaid remains unresolved with zero capture POSTs. Terminal action has no path to checkout/cancel/refund either.
- Pending/unknown effects with valid admitted proof, attempt0/high-attempt claims and already-confirmed duplicates route only to reconciliation; incomplete legacy proof stays retry/held. No combination of existence, state or attempt count enables capture fallback.
- Checkout-only paid response without PaymentIntent, mismatched session/intent IDs, missing capture fields, partial capture and wrong amount/currency remain unresolved even if old normalization reports paid. Exact full capture followed by partial/full refund confirms the original effect while preserving cumulative paid/refunded values and refunded state.
- Forged/wrong/disabled capability; missing proof; foreign workspace/order/initiator/provider identity; tampered payload/effect bindings deny access or remain held without unauthorized provider calls.
- Lease expires/is stolen before lookup or between lookup/commit: no stale write. Disable service purpose between selection/commit: no terminal mutation.
- Competing native workers, changed payment version and newer refund/payment observations preserve CAS, cumulative evidence and refund/quarantine state.
- Real repository rollback proves evidence/effect/outbox are atomic. Independent-session locks prove no provider I/O under locks.
- Actual `runOnce` leaves unpaid/incomplete/uncertain work in retry with bounded backoff, never completed. Atomic committed terminal work consumes its lease/completes once and increments completed once without ordinary finish. Lost-lease results write/count nothing; thrown errors retry only the owned row. Ordinary noncapture handlers retain their previous completion behavior.
- Real default dispatcher/factory composition after C1a; mock only external Stripe transport, never internal auth/proof/repository boundaries.

Amendment B:

- Removed original owner's admitted capture lookup remains discoverable/claimable/recordable using exact persisted provenance.
- The same removed actor cannot initiate new supplier/capture dispatch or read the workspace.
- Forged workspace/order/operation/fence and stale leases fail; duplicate/reordered terminal results do not regress projections.
- Confirmation cannot revive refunded eligibility, clear quarantine or overwrite a newer cancellation/reconciliation state.

Initial-dispatch package must separately prove revocation-before-admission versus admitted/in-flight ambiguity, expiry while queued/unknown, canceled/conflicting intents, proof revision changes and stable-key retry behavior. No mocked/native skip count closes those gates.

Root schedules all native work in its exclusive heavy-test window on an approved isolated PostgreSQL18 target. Record exact integrated source/dependency pins, commands and executed/pass/fail/skip counts. Fresh Sol plan/source review, scoped tests, central combined/build/UI and configured-provider acceptance remain separate gates. No live financial/provider effects, production migration or all-domain completion is authorized or claimed.
