# Capture verifier witness and lock discipline — AMENDMENT PROPOSAL

Date: 2026-10-26. Author: GPT-6.1 Sol medium independent central reviewer. **Reviewable proposal only: central contract review and explicit root ratification precede any source GO.** No schema0014 reservation, implementation, tests, database/provider calls or production activation is authorized.

Initially inspected master `cc9d623b4c3fd9f2bbd10c1e737a970b20cdabd1`, application-source reference `2fda805`; writer-inventory follow-up inspected `d58f0be65d8f7bf335a03952da42da0f42b64ae9`. Recheck the exact application base and writer inventory before implementation. This proposal supplements, not silently ratifies, `billing-capture-send-admission-design-cloud-2026-10-26.md`, SHA-256 `59ca50dbf20dc48a0b48a43580d2f5a37c08be4606e0f68add722426d575e38a`.

## Required correction to the conceptual graph

Actual default C1a `captureVerifiedPurchase` calls repository `tx.find()` before invoking `verifyProvisioningDeliveryOnAppTx`. The actual `postgres-purchase-repository.ts` implementation of find locks Payment FOR UPDATE. Therefore default C1a is **Payment first**, not Event first. The verifier's later Payment lock is reentrant on that caller path.

The verifier alone begins with a joined Event/SupplierOperation/Order FOR UPDATE without table qualifiers; executor-dependent acquisition order cannot be treated as a proved Event-before-Order or Order-before-Event sequence. It then locks the purchase operation, reentrant Payment, Unit, Reservation and applied supplier Events. Its actual Unit -> Reservation -> Events tail is not Unit-last.

This amendment must not invent a universal total graph or infer a present deadlock from two suffixes alone. C1a, C1b and projection for the same exact payment serialize on Payment. Ordinary supplier writers do not take Payment and therefore do not benefit from that serialization.

## Actual relevant writer/reader matrix

Paths and line references below refer to inspected source, not executed contention evidence.

| Path | Actual relevant acquisition/read behavior | Consequence |
| --- | --- | --- |
| Identity service owner provenance | `identity/application/service-workspace-provenance.ts` calls real `requireServiceWorkspaceInTransaction`: Workspace FOR UPDATE, then current owner/version/membership reads and post-wait/final capability assertions. | A future capture admission must invoke this externally on its actual AppTx BEFORE Payment. Snapshot is not a send permit; current capability has no expiry or database configuration epoch. |
| C1a actual capture | `billing/application/purchase-payments.ts:captureVerifiedPurchase` -> `tx.find` -> `billing/infrastructure/postgres-purchase-repository.ts:83`; Payment -> broad verifier join -> purchase operation -> reentrant Payment -> Unit -> Reservation -> applied Events -> financial effect/outbox writes. | Preserve real caller prefix; remove no proof predicate merely to simplify locks. The broad join is not a deterministic ordering contract. |
| C1b reconciliation | `postgres-purchase-repository.ts:293` selection and `:469` final persistence: Payment -> exact CaptureEffect -> exact BillingOutbox. Provider retrieve is between transactions. | Preserve this accepted financial parent ordering and lookup-only recovery. No supplier/Order locks are added here. |
| Capture projection | `billing/infrastructure/provisioning-capture-projection.ts` plus `provisioning/infrastructure/capture-lookup-proof.ts`: Workspace KEY SHARE -> Payment -> CaptureEffect -> BillingOutbox -> Order -> HandoffOperation -> ProvisioningOutbox -> OriginUnit. Current Event/reservation/checkout witnesses are read-only. | Retain this exact accepted graph. There is no Admission row in it. Workspace KEY SHARE protects the later audit FK, not current-owner authorization. |
| Ordinary claim/result | `drizzle-provisioning-repository.ts:claimNext`, `lockJob:2020`, actual runtime `withServiceWorkspaceMutation`: Workspace -> Order -> selected operation -> outbox. | Existing worker commits claim before payment-port/provider work; result recording opens another owner-fenced transaction. Do not combine this locked suffix with a Billing call. Tuple weakness below blocks unconditional witness stabilization. |
| Supplier event processing/quarantine | `recordSupplierOutcome:1504` obtains lockJob; existing-event digest mismatch UPDATE at1536, stale-version INSERT at1614, ordinary event INSERT at1661. | Event mutation follows the selected Order, but matching that Order to the Event's true operation/order requires the tuple predecessor below. |
| Supplier delivery/reservation | `recordSupplierOutcome:1744` Reservation FOR UPDATE -> Unit FOR UPDATE -> Unit state update -> Reservation releasedAt/releaseEvidenceRef update. | Mutable reservation data is a candidate Order-stabilized witness only after exact ownership is proved. |
| Cross-order collision | `recordSupplierOutcome:1792` attempts Unit INSERT; on uniqueness conflict reads/locks the existing supplier/external-unit row at1819, quarantines it at1823. Its origin can be another order/workspace. | Owning Order alone never stabilizes current Unit state. Unit must be locked/rechecked last. |
| Cancellation/release | `requestCancellation:448` locks Order, may fail queued checkout/submit operations at510/516, releases Reservation at529/533 and reserved Unit at540. `releaseReservation:2310` locks Reservation then updates it and Unit, called by supplier terminal transition at1875 and definite payment failure at1943. | Preserve Order before reservation mutation; no Reservation lock may be acquired after the future final Unit lock. |
| Refund result | `recordPaymentCancellation:1358` lockJob -> assignments FOR UPDATE -> assignment changes/Unit quarantine, then origin Unit quarantine at1422. | Reads of cancellation/refund preservation state require current Order serialization; projection/capture must not revive eligibility. |
| Assignment/release | `assign:684` Order -> Unit -> assignment INSERT; `release:809` assignment lock/update, followed by a Unit read without Unit state mutation. Both use current-owner workspace wrapper in production. | No assignment lock is needed for delivery proof; do not infer payment/send authority from assignment reads. |
| New order | `createOrder:290` Offer -> new Order insertion -> local Unit reservation -> Reservation insertion at362 -> checkout operation insertion at371 -> Provisioning outbox/audit. Caller owns Workspace first. | Appending Billing reservation after this Unit/Reservation suffix would introduce a new Unit -> Payment edge. Full admission remains held. |
| Billing cancel/refund | Purchase actions use the Payment parent; generic effect/refund receipt/outbox mutations remain under that parent transaction. | No Provisioning Order/Event/Reservation lock is introduced by these financial methods. |
| Read-only order authority | `adapters/purchase-order-authority.ts` reads actual Order/checkout tuple without locks or writes; production composition remains unbound. | This is immutable tuple evidence, not a reservation/send/lease authorization. |

Ordinary Billing outbox claims complete their claim transaction before dispatching C1b; do not model an outbox claim as holding an Outbox -> Payment prefix across the action. Implicit FK/unique-index locks and audit workspace-parent existence remain part of review/native controls, not omitted from claimed global safety.

## Inventory finding: Order stabilization is currently conditional, not proved

**HOLD: a real persisted-tuple weakness prevents ratifying all Event/operation writes as protected by their owning Order.** Ordinary claimNext locks the selected Order by outbox.order_id/workspace but selects the operation only by payload.operationId (`:989`). It does not require operation.orderId/workspaceId to equal that Order. `lockJob` likewise selects operation only by operationId and outbox only by ID, then checks lease owner/fence, not the complete tuple.

A canonical-schema-valid legacy outbox payload can name another order's operation. ClaimNext can lease that operation and combine it with the local Order in mapJob. `recordSupplierOutcome` derives the external Event key from result.operationId and can update an existing globally identified Event while holding the local Order. The real supplier transport and worker check result.operationId == job.operationId (`supplier.ts:137`, `runner.ts:322`), but this does not establish that the persisted operation belongs to the locked Order.

This is not a claim that customer HTTP currently lets a user write arbitrary outbox JSON. It is a counterexample to the universal persisted-writer contract needed before replacing locks with Order-stabilized witnesses. No optimistic witness amendment or lock removal is GO until this class is rejected and independently tested. Direct misuse of exported repository methods likewise cannot be treated as persisted provenance.

## Required predecessor A: ordinary exact-job tuple discipline

Potential minimal source package, **not granted**:

1. `apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts` — only ordinary claimNext tuple discovery/locked validation, lockJob tuple validation and the necessary recordSupplierOutcome ownership checks.
2. NEW `apps/web/src/modules/provisioning/infrastructure/ordinary-job-tuple.postgres.integration.test.ts`.

Root must independently ratify an exact implementation plan before source work. Require matching actual Order/workspace/original initiator, operation/workspace/order/kind/namespace, exact outbox/order/workspace/event/topic/payload operation identity and existing lease/fence ownership. Do not accept caller fields or a topic alone as provenance. Existing Event selected by global external identity must match the actual locked supplier operation and owning Order before any Event UPDATE; mismatch holds/rejects without mutating the foreign tuple. No new financial or scheduler-repair authority follows.

Any necessary structural exclusion belongs before the bounded ordinary candidate LIMIT, with the same locked revalidation: an invalid prefix must not permanently hide legitimate work or cause a malformed UUID cast to abort selection. Rows excluded for malformed/mismatched tuple remain unchanged, not dead-lettered/repaired by this package. Preserve current owner/member filters and exact topic routing, including capture_lookup exclusion. Existing time/status policies remain unchanged unless a separately reviewed lease amendment is necessary. This is not a general rewrite of ordinary lease logic.

Native controls need actual claim/result methods, genuine current-owner Identity fences and canonical rows: local outbox pointing at a foreign operation (same and different workspace), stale/foreign result scope, mismatched existing Event identity, >10 invalid tuple prefix followed by valid work, restart/progress and unchanged foreign operation/Event/order snapshots. Preserve canonical constraints; distinguish a valid malformed JSON reference from schema-impossible rows. No supplier/provider HTTP or financial mutation is permitted by these negative controls.

## Complete witness WRITE inventory at the inspected source

Repository-wide source search, excluding tests/schema declarations, found the following application mutations. The inventory must be repeated at the exact implementation pin; absence of another writer is a scoped source observation, not permission for future writers.

### Supplier Events

- `recordSupplierOutcome`: existing-event digest conflict updates processingStatus/processingReason at1536; stale/nonmonotonic source version inserts quarantined evidence at1614; normal insertion at1661 stores provider/event identity, payload digest/sanitized payload, evidenceRef, authentication metadata, operationId/sourceVersion and processing state, with receivedAt supplied by canonical default.
- Existing exact repeated events confirm the operation/finish its outbox but do not rewrite Event payload/identity. Current source has no application Event deletion or other immutable-field update.
- All these sites run after lockJob's selected Order. They become **owning-Order** stabilized only after predecessor A closes the exact operation/Event linkage gap. New inserts for the same supplier operation must also serialize there so the processed/superseding-version set cannot change during proof.

### Reservations

- `createOrder` inserts a local reservation at362 after the new owning Order exists and Unit has been reserved; no existing order's reservation is reconstructed.
- `requestCancellation` locks/updates its Order's reservation at529/533, setting releasedAt and releaseEvidenceRef, then releases only a reserved Unit.
- `recordSupplierOutcome` delivered path locks Reservation at1752, locks Unit at1759, changes Unit state and records reservation release linkage at1777.
- `releaseReservation` at2310 locks/updates the exact order/workspace unreleased reservation and reserved Unit; callers are supplier terminal outcome at1875 and markDefiniteFailure at1943, both after lockJob.
- `claimNext` reads/locks reservation eligibility at1134 but does not rewrite reservation fields. No other application reservation INSERT/UPDATE/DELETE was found. Canonical FK/cascade behavior remains unchanged and must be considered if any future parent-deletion path is added.

### Checkout/supplier operations and identity fields

- `createOrder` inserts checkout at371; `recordPaymentReservation` inserts supplier submit at1331 after lockJob; `requestCancellation` inserts cancel/refund at558/589; helper queuePaymentCancellation inserts refund at2260 and queuePaymentCapture inserts handoff at2290, invoked while the selected Order is held.
- `requestCancellation` can mark existing queued checkout/submit failed at510/516 while holding Order. Ordinary claimNext updates execution/lease/fence/attempt/status branches at1079,1158,1173,1209,1223,1251 under its Order/operation/outbox prefix.
- Result methods update execution/evidence/lease state: recordPaymentReservation at1286, recordPaymentCancellation at1360, recordPaymentCapture at1474, recordSupplierOutcome at1576/1714, markDefiniteFailure at1925, and markOperationUnknown helper at2183. Helper callers retain the existing Order prefix.
- Dedicated capture-projection store changes the handoff lease/status at268/363/450 only after its exact Order/operation/outbox verification. It does not modify checkout identity or supplier evidence identity.
- No inspected application writer changes an existing operation's operationId/workspaceId/orderId/kind/providerNamespace/generation. Current result/claim paths change mutable execution/evidence fields. Predecessor A is still mandatory because selecting the wrong operation defeats reliance on the selected Order.

If reinspection finds any Event/Reservation/operation mutation whose **true owning Order** is not locked, or another caller/trigger invalidates the above argument, STOP/HOLD and amend the central contract. Do not silently classify that field as immutable, add an ad hoc suffix lock or expand a writer's authority.

## Proposed verifier contract B, contingent on A and ratification

Potential minimal follow-on source package, **not granted**:

1. `apps/web/src/modules/provisioning/adapters/billing-purchase-payment.ts` — ONLY verifyProvisioningDelivery and necessary private local helpers; preserve its exported alias/signature and all port APIs/default behavior.
2. NEW `apps/web/src/modules/provisioning/infrastructure/delivery-verifier-lock-order.postgres.integration.test.ts`.

No new mock proof loader, success callback or financial factory is introduced. Existing C1a/C1b/projection tests remain unchanged regression targets. If a real necessary delta exceeds this allowlist, return for review rather than editing Billing/shared files implicitly.

### Safe mapping and deterministic locks

1. Validate UUID-typed locators before typed SQL parameters. Preliminary MVCC reads may discover targets, but never grant authority. Payment is identified by the actual input purchase operation, not a handoff hash or supplier external ID. Require exact authoritative payment/order/workspace/initiator mapping; missing, foreign or ambiguous persisted mappings fail closed.
2. Acquire that exact Payment FOR UPDATE as the verifier's first lock. The actual C1a caller's Payment lock is reentrant; direct verifier invocation must not acquire Order/Event/Unit first and later introduce Payment. A direct caller must enter with no Provisioning suffix held. Future current-authority capture callers must already retain genuine Workspace before this point; this verifier does not acquire Workspace after Payment or manufacture a context.
3. Lock the exact persisted Order by payment.order_id/workspace, then revalidate all discovered identities and original creator. Ambiguous/mismatched mapping fails before proof success. Do not substitute the deterministic order-authority API for current delivery proof.
4. Identify the exact supplier operation through the persisted supplier Event.operationId: kind submit, namespace supplier, same Order/workspace. Identify the exact purchase checkout operation: kind checkout, namespace purchase-payment, operationId equal actual Payment.operation_id and requested purchase operation, same Order/workspace. Require unambiguous checkout mapping and exact supplier-event linkage. Current routes generate purchase IDs deterministically, but do not invent a hash-derived mapping for legacy rows; any additional deterministic-ID acceptance restriction requires explicit ratification.
5. Lock these two actual `provisioning_operations` rows in one documented stable same-table order: canonical UUID `operation_id` ascending. Use targeted single-table locks with explicit ordering or individual exact-row queries in that order, never a joined Event/Order lock. Reload and validate their full identities/status after acquisition. No additional operation lock follows Unit.
6. With owning Order held and A established, reread actual Event, current processing/authentication/payload/source-version proof and all applied supplier versions without Event row locks. Read exact reservation linkage under Order without a Reservation row lock. These remain mutable witnesses stabilized by their proved writer prefix, not intrinsically immutable fields or caller proofs. All reads precede Unit lock.
7. Find the exact origin Unit with Order/workspace identity; missing or ambiguous delivery Unit rejects fresh capture proof. Lock it last, then revalidate actual supplier/external-unit/platform/origin/source-evidence linkage and current delivered state. A cross-order collision may change its state while this invocation waits; the locked current state must win. Within verifier B, no Reservation/Event/checkout/other lock class follows Unit. The existing C1a caller's subsequent effect/outbox writes are separately acknowledged below; this verifier-only rule does not falsely declare Unit last across that whole transaction.

The final proof returns only after all original proof checks, including current full unexpired authorization, still pass. A proof object is not a send permit or durable admission. Preserve the existing original proof revision/time/hash algorithm, exact amount/currency/provider authorization binding, supplier authentication/status/source-version/supersession checks, quote consistency, current fulfillment/recovery/payment requirements and reservation alternative-evidence condition. Never replace them with caller-supplied facts, skipped validation or a current-state boolean. New ambiguity/identity denials must be independently reviewed as fail-closed tightening, not described as a broad data repair.

This amendment does not alter current authorization-clock policy, supplier finality or minimum authorization margin; those are separately unresolved send-design facts. It must not weaken one-capture uniqueness, original request identity or cumulative paid/refunded evidence.

## Preservation of accepted composition

The accepted projection remains Workspace KEY SHARE -> Payment -> CaptureEffect -> BillingOutbox -> Order -> HandoffOperation -> ProvisioningOutbox -> Unit, with its actual proof/lease/CAS/audit behavior. Do not splice a nonexistent Admission lock into that path. C1b remains Payment -> CaptureEffect -> BillingOutbox, lookup-only, with provider retrieval outside transactions.

Verifier B's financial effect/outbox writes remain the C1a caller's existing behavior under its Payment parent. Different suffix order alone does not imply a cycle when the exact same Payment serializes both paths; native tests must confirm this mapping argument. No new capture invocation/HTTP route, provider POST retry, eligibility, refund or account authority is granted.

Existing Provisioning claim/result locked prefixes cannot enter Billing. Future same-AppTx send preparation requires a new root-approved transaction composition beginning with actual Identity provenance BEFORE Payment, not reusing lockJob as its preamble. Existing separate-transaction context issuance remains insufficient for send admission, even if verifier B's internal locks become disciplined.

## Native acceptance for B — root-only later grant

Use a fresh exact guarded local database/schema with hash-pinned canonical prerequisites, real postgres-js Drizzle AppTx, actual default C1a factories/verifier, and genuine Identity capabilities. External Stripe/Supplier transport alone may be simulated and must be counted; no live credentials or provider calls. Preserve existing tests/fixtures and all earlier accepted source pins.

- Show actual C1a waiting first at Payment before any supplier/Order/Unit authority. Direct verifier control must also lock Payment first; then prove targeted Order and deterministic two-operation ordering, with no broad joined Event locks.
- Run actual supplier digest-quarantine and stale/higher-source-version insert writers. A writer winning owning Order must make the proof observe current rejection/supersession; a verifier winning Order must delay the writer. Use actual PID/blocker observations and zero unauthorized capture POSTs. No synthetic success verifier replaces this path.
- Run actual cancellation/reservation release against verifier B. Prove Order serialization stabilizes the reservation evidence and cancellation/recovery fields; current proof rejection survives blocking/restart. Independently held unchanged Reservation/Event rows may demonstrate absence of new verifier row-lock requests, but are not substitutes for real mutation writers.
- Run actual cross-workspace collision quarantine against the origin Unit. Observe the verifier specifically waiting on Unit while all required prefix locks remain held, with no shared-workspace lock masking the Unit wait. On release it must reject the now-quarantined fresh-delivery proof, with no capture POST.
- Exercise C1b and accepted terminal projection concurrently with actual C1a, preserving their exact Payment/effect/outbox ordering, historical capture truth, creator-removal projection and refund/hold semantics. Include actual refund reservation/state update under the Payment parent.
- Preserve positive genuine capture proof and actual factory controls. All wrong workspace/order/creator/operation/event, kind/namespace, ambiguous checkout/Unit, supplier status/authentication/source-version, quote/payment/authorization and reservation-linkage negatives remain rejected. Distinguish the three Event identities and original proof revision/time from mutable Order version.
- Force caller rollback after valid proof/effect work and verify no partial financial/provisioning writes. Provider I/O must remain outside held DB transactions; accepted lookup-only recovery never performs a capture POST.

Every barrier/query/observer/control/cleanup has finite budgets. Release blockers in finally, await/drain owned work, restore synthetic configuration exactly and reject non-target network access. No new target/grant or execution is authorized here. Unproven writer ownership, unexpected lock classes/cycles, ambiguous mappings or missing receipts yield HOLD, not an assumed graph.

## Decisions remaining with root

This document is a concrete amendment **proposal**, not ratification of A or B. Root must independently review the discovered tuple gap, choose predecessor ordering/ownership, ratify exact witness stabilization and operation-lock rules, then commission separate bounded source plans/reviews. Existing public APIs and default unavailable customer purchase admission stay unchanged.

Supplier revision/finality, verified protocol facts, authorization margin, exact provider observation/PaymentIntent binding, complete admission uniqueness/retention/expiry, send_started semantics and new transaction composition remain separate external/central gates. Schema0014 is NOT reserved; Publishing0013 remains reserved. No financial activation, fake capability, metadata acceptance or all-domain completion follows.

This action writes only this proposal document and makes no commit. No implementation, tests, database/provider/network calls, target creation or schema reservation occurred.
