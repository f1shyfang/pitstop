# Provisioning capture-result projection — proposed C1b Amendment B

Date: 2026-10-26. Author: GPT-6.1 Sol / medium planning coordinator. **PROPOSED, NOT GO; central contract ratification and fresh independent Sol medium plan review required.** Implementation requires separately assigned Luna high ownership, followed by exact-source Sol medium review. New master alone integrates and accepts. No source edits, tests, installs, DB, environment/configuration-value reads, network, provider calls or chat creation occurred; only this document is written. Continue without Clerk network/live calls. Root's combined round2 is running; this plan grants no competing heavy work.

Independent plan review required historical-proof, distinct-event-identity and full-lock-graph amendments. This revision includes those requirements and remains **fresh independent review pending**; no earlier verdict is promoted to source GO.

## Exact base and current contract inspection

Inspected root `fc8313ffb45e4ded22b99fe153273d4a0275b59e` in `/workspace/slowlane-cloud-master`, including accepted Billing C1b69, Identity02 and PlanningR1. Recheck staleness before implementation. Inspected Provisioning runner/ports/adapter/repository/runtime/audit/model and actual Billing purchase actions/repository/consumer factories/private context brand.

The existing `lookupCaptureOperation` calls a current-owner `serviceContext` then `lookupPurchasePayment`, which can perform provider I/O and opens Billing repository transactions. It cannot serve removed-creator same-AppTx projection. Billing `reconcileAdmittedPurchaseCapture` requires genuine `billing.jobs.run` and a claimed Billing outbox lease; it opens selection/commit transactions around provider retrieval. Provisioning must not mint that purpose/context from its capability or call this action while holding owner locks.

Billing consumer-runtime generation/resource lookups address different ledger operations and current identity principals. Its `reservePurchaseIntentOnAppTx` is a current-owner new-intent producer, not a terminal-read producer. `issuePurchaseServiceContext` uses a private WeakSet and requires current owner plus an authentic service capability; an object cast cannot bypass it. There is **no suitable existing purchase-capture persisted-evidence export**. A centrally owned, narrow **read-only Billing producer amendment** is therefore required before production projection. No existing private brand or authorization helper is weakened.

Provisioning currently globally filters ordinary claims to creator=current owner/member, wraps claims/results in current-owner authorization, and uses `lockJob` that does not fully validate workspace/order/operation/outbox tuple or live lease expiry. `recordPaymentCapture` accepts a plain result and sets payment confirmed, clearing confirmation_pending except reconciliation_required. These general methods cannot simply be reused under purpose-only authority.

## Intended outcome and hard limits

Only persisted `provisioning.payment.capture_lookup` work gains a dedicated purpose-authorized discovery/claim/projection path after creator removal/owner transfer. It reads Billing's **already persisted terminal capture** and records its exact Provisioning projection on the **same genuine AppTx**. No external provider/Supplier/Clerk/Stripe request is made by that path.

It cannot initiate capture, reserve new money, retry a provider effect, refund/cancel, create an order/account/account link, discover another customer's finances, grant customer read access or expose supplied-account secrets. Customer commands and every other worker topic retain their current member/owner boundaries. New owner gains no Billing account link. Unknown supplier protocol/configuration is a later live-proof gap, not permission to simulate fulfillment.

## Concrete architecture for central ratification

Prefer a separate capture-projection store/batch over adding a generic terminal bypass to the existing store callback. Proposed names below are **new amendment APIs**, not claims of existing exports:

```ts
type CaptureProjectionClaim = {
  outboxId: string;
  operationId: string;
  workspaceId: string;
  orderId: string;
  originalInitiatorId: string;
  eventId: string;
  leaseOwner: string;
  fenceVersion: number;
};

type CaptureProjectionResult =
  | { disposition: "lease_lost" }
  | { disposition: "retry" }
  | { disposition: "completed"; outcome: "paid" | "capture_with_hold" };
```

Claims are locators, not bearer authority. Never put a caller's result/evidence object directly into `recordPaymentCapture`. A dedicated store has bounded `claimCaptureLookup` and `projectCaptureLookup` methods; `project` performs authoritative Billing read, proof/fence recheck, domain writes and audit atomically. No fake Actor or service context is constructed.

**Distinct event identities:** claim `eventId` is the random immutable `provisioning_outbox.event_id`, used only to identify this claimed outbox event. It is **not** `provisioning_events.id`, and neither is the supplier's external `provisioning_events.event_id` string. The supplier evidence UUID comes exclusively from persisted `provisioning_outbox.payload.supplierEvidenceId`; its supplier reference comes from `payload.supplierEvidenceRef`. Verify actual handoff `request_hash === 'capture:' + order.id + ':' + supplierEvidenceRef`, and match that UUID/reference to the supplier event and its supplier operation/order. Never compare claim eventId to supplier evidence UUID, infer one from the other, or substitute the external source event string.

The root composition authenticates existing `provisioning.jobs.run` before database work and passes the actual private-symbol capability to the dedicated store. Runtime invokes its bounded projection batch with a reserved portion of the existing total maxJobs/lease limits, then passes the remaining budget to ordinary jobs. Keep claimed/completed/unknown/failed accounting accurate; one loop cannot consume an unbounded second maxJobs budget or starve terminal work behind ordinary denied candidates. Missing producer binding leaves terminal work held; there is no ordinary payment-port/provider fallback.

### Dedicated claim: exact topic and current service authority

- Discover only due pending or expired-leased outbox rows with exact topic `provisioning.payment.capture_lookup`, independently of global membership-filtered discovery.
- In a genuine `db.transaction`, assert enabled genuine `provisioning.jobs.run`, then lock order→operation→outbox in the established deterministic order. This claim transaction does not read/lock Billing or call external services.
- Match outbox workspace/order/event identity, payload operation ID and supplier evidence, actual operation workspace/order/ID, namespace `purchase-payment`, kind `handoff`, and original order creator. Topic/payload alone is insufficient. Validate supplier event/order provenance; no new supplier truth is inferred.
- Reclaim only expired leases; a current other-owner lease blocks claim. Persist a fresh operation fence version and matching bounded owner/expiry on operation and outbox. State transitions must match the exact locked tuple. Malformed/inconsistent legacy work remains held with bounded diagnostics, never interpreted as a new capture request.
- Do not require current creator membership, current ownership, recovery clear or unexpired old authorization for this terminal-only claim. Those restrictions remain on new dispatch.
- Exclude **only this exact topic** from the old ordinary discovery topic set, so it cannot race into the old live lookup/payment-port path. All other global membership filtering remains intact. Do not alter the generic claim predicate to `OR service capability`.

### Read-only Billing producer amendment

Proposed server-only producer: `readProvisioningCaptureResultOnAppTx(tx, capability, claim)`. It accepts the actual AppTx and genuine `provisioning.jobs.run` capability, makes no transaction/provider call itself, and performs no financial writes. It is not a general operation/account lookup facade.

To prevent caller-invented scope without extending the existing private purchase brand, the actual production producer **unconditionally invokes a real Provisioning-owned verifier** on the same tx to reload/validate the persisted exact leased claim. This is a direct root-approved composition/import, not a caller-supplied boolean, fake proof port or optional permissive verifier. A new `capture-lookup-proof.ts` helper owns that verification and imports only Identity service assertion and Provisioning schema/validation; it must not import the Billing producer/runtime, avoiding a runtime cycle.

Use preliminary MVCC reads only to discover immutable IDs/lock targets; they grant no authority. Before financial locks, take the workspace parent's **FOR KEY SHARE** lock needed by the eventual system audit FK, without resolving membership or granting current-user access. The final producer then locks **Billing payment→capture effect→exact durable Billing capture outbox**, invokes the real verifier to lock **Provisioning order→handoff operation→claimed Provisioning outbox**, and locks the current origin unit last if present. Keep locks until projection commit. The complete graph and read witnesses below are mandatory before GO. Do not call the producer after first locking Provisioning rows in the final transaction, or acquire supplier-event/reservation/checkout/refund-effect locks later.

Reload actual Provisioning checkout operation (`purchase-payment` namespace, kind checkout) to identify the Billing payment operation. Do not reconstruct it from a hash of order ID or confuse it with the handoff/capture operation. Billing capture request ID must equal the actual persisted handoff operation ID used by existing capture admission. Require unambiguous matching operations; if legacy mapping cannot be proved, hold rather than infer a generation.

Validate payment workspace/order/original initiator, immutable amount/currency and provider authorization/session binding against the locked original order/quote and revalidated checkout-operation identity. Require the exact durable `billing_provider_outbox` row with kind `purchase_capture`, effect key `purchase:${payment.operation_id}:capture:${captureEffect.request_id}` and completed status. Its persisted payload must match operationId/requestId/amountMinor/expectedVersion/supplierEvidenceId/supplierEvidenceRevision/supplierEvidenceHash against the **confirmed** `billing_purchase_effects` capture row. Additional workspace/order/initiator/currency/provider/session payload fields, when present, must also agree with authoritative rows. A confirmed label or paid payment without this exact outbox/effect/proof chain is insufficient and stays held.

Effect request_id must equal the actual handoff operation ID. Effect initiator and amount match the original payment/order; expected_version and supplier proof revision are positive valid integers. Effect supplier evidence UUID equals the persisted Provisioning payload's supplierEvidenceId. Supplier event reference equals supplierEvidenceRef; supplier-operation binding and immutable event payload/authentication/source-version fields must prove the same original delivery. Validate the historical hash with the exact existing Billing algorithm: SHA256 of JSON.stringify([payment.operation_id, payment.workspace_id, payment.order_id, supplierEvidenceId, **captureEffect.supplier_evidence_revision**, originalSupplierEvent.received_at.toISOString()]). Both captured effect and Billing outbox must contain that hash/revision. **Never substitute current order.version**, recompute a new revision, or call current C1a verifier as historical authority. Missing original timestamp/immutable tuple or inconsistent hash remains held.

Require full cumulative paid amount equal to original immutable amount; payment state paid/partially_refunded/refunded must agree with bounded monotonic totals. Read current paid/refunded/pending_refund_minor under the financial payment lock; it serializes existing refund-state updates, so this read-only producer needs no refund-effect locks and starts no settlement. Missing/inconsistent refund state remains held. Current mutable supplier processing/quarantine flags are preservation inputs, not replacements for original proof; historical captured cash never authorizes clearing a newer hold.

The producer returns a minimal internal projection, not full account/session/provider secrets:

```ts
type PersistedCaptureProjection =
  | { state: "unresolved" }
  | {
      state: "captured";
      paymentEvidenceId: string;
      paymentVersion: number;
      operationId: string;
      captureRequestId: string;
      paidMinor: string;
      refundedMinor: string;
      refundPending: boolean;
    };
```

`unresolved` carries no fabricated financial evidence. Only return captured evidence after the same-AppTx proof/capability checks. It reports Billing-owned **persisted** financial truth; it does not retrieve/normalize new provider observations or retrofit stronger historical proof into legacy data. Existing C1b producer/worker remains responsible for authoritative provider reconciliation. Producer is not publicly routable and cannot create links or funding relationships.

### Mandatory lock graph and bounded read witnesses

The existing graph was inspected in actual source, not inferred from conceptual ownership:

| Path | Actual relevant acquisition/read behavior | Constraint on new projection |
| --- | --- | --- |
| Shared system audit and Identity current-owner fence | `appendAuditReturningId` inserts `identity_audit_events`; canonical0002 has a workspace FK (and null system actor takes no user FK). Existing current-owner paths lock workspace before domain/payment work. | Acquire exact workspace parent FOR KEY SHARE before financial locks in the final transaction, preventing a later implicit audit-FK parent lock from introducing Payment→Workspace inversion. This protects parent existence only, does not recheck membership/create a link, and repeats the discovered workspace binding under locked proof. Missing parent holds/fails safely. |
| Accepted C1b `postgres-purchase-repository.ts:reconcileAdmittedPurchaseCapture` | Preliminary Billing outbox read; locks payment, capture effect, then exact Billing outbox in both selection and final commit. Provider retrieval is outside those transactions. | Match payment→effect→Billing outbox. Never hold Provisioning rows before calling the producer. |
| Accepted C1a `purchase-payments.ts:captureVerifiedPurchase` / `billing-purchase-payment.ts:verifyProvisioningDelivery` | Payment is already locked. Verifier uses joined supplier event/supplier operation/order `.for('update')` with no table qualifier, then checkout operation, reentrant payment, unit, reservation and applied supplier events. Joined-table row lock ordering is executor-dependent; the code does **not** prove a global Event→Order or Order→Event order. | Do not rerun this verifier in projection, claim a planner-chosen join order or add an Order→supplier Event lock. Same order maps uniquely to its Billing payment, so projection and C1a serialize on that payment before the joined subtree. |
| Provisioning ordinary claim and `lockJob` result writers | Order→job operation→Provisioning outbox. `recordSupplierOutcome` holds that order before event insert/status quarantine updates; delivered handling locks reservation→unit or an existing conflicting unit, then mutates units/reservations/order. Refund-result handling holds the order before assignments/units; cancellation/reservation release holds the order before reservation/unit. | Dedicated claim locks only the same three owner rows and does not call Billing. Final projection may wait for order but must not then request supplier event/reservation/checkout locks. |
| Assignment/release | Assign holds order then unit before assignment and order version update; owner release locks assignment and changes it without a Billing call or unit state mutation. | Projection never acquires assignment locks, changes assignments or emits Publishing eligibility. It cannot take authority from an assignment read. |
| Unit collision quarantine | A supplier result for another order may lock/quarantine an existing unit, so locking only this order is **not** enough to stabilize the unit's current quarantine state. | After final owner tuple locks, lock the exact origin unit last (deterministic UUID order if more than one; ambiguity is held). Acquire no further row-lock class afterwards. Recheck unit state then; never clear quarantine. |
| Billing cancel/refund and capture observation | Current payment mutations serialize under the payment row; generic effect/refund receipt/outbox writes occur under that parent transaction. | Read cumulative refunded and pending_refund_minor under payment lock; do not acquire refund-effect/other financial-effect locks or initiate reconciliation. |

Final projection's lock edge chain is **WorkspaceParent KEY SHARE→Payment→CaptureEffect→BillingCaptureOutbox→Order→HandoffOperation→ProvisioningCaptureLookupOutbox→OriginUnit**, followed by domain UPDATE/CAS/audit and commit; the audit's parent FK is already covered. Use targeted individual lock queries (or explicit lock-table qualifiers), never a broad join `.for('update')` that also locks witness tables. Dedicated claims use only Order→HandoffOperation→ProvisioningOutbox and commit before projection starts; they insert no audit/new FK references under that suffix order. No provider I/O occurs anywhere in this chain.

Witness rules, with fail-closed revalidation after the final order lock:

- Checkout operation identity fields (operation UUID/workspace/order/kind/namespace/generation) are inserted by `createOrder` and subsequent inspected writers update mutable execution/evidence/lease fields, not those identities. Read identity as MVCC witness without locking checkout; repeat mapping after order lock and reject ambiguity/change. Initial discovery has no authority.
- Supplier event `id`, operation/source identity, payload digest/sanitized payload, evidenceRef, sourceVersion, authentication metadata and receivedAt are inserted by `recordSupplierOutcome`. Its later inspected event UPDATE changes only processingStatus/processingReason. Read original immutable timestamp/payload as historical witness without event locks; validate digest and original hash linkage. After order lock reread current mutable processing/quarantine flags for hold preservation. They cannot rewrite original revision or prove new delivery. Missing witness is held.
- Supplier operation identity is another immutable MVCC witness; current execution status is not retroactively substituted for admitted capture proof. Reads of other operations/outboxes for conflicting recovery/refund/cancel state occur after the order lock; the inspected writers insert/update those owner transitions while holding that order. Do not lock checkout, supplier or refund operations after the handoff lock.
- Reservation evidence is a witness only, never a new reservation or release authority. Reads occur after the order lock, with immutable order/unit linkage and any original release-evidence reference checked against historical supplier evidence. Its mutable timestamps/state are not used to manufacture original capture admission. Do not lock reservation after origin unit, avoiding C1a/ordinary reservation→unit inversion.
- Unit identity/origin/source evidence is revalidated against original immutable quote/delivery; current state is stabilized by the final unit lock because cross-order collision writers can quarantine it. Missing/ambiguous unit history leaves a hold; projection does not allocate or repair a unit.

All intended order mutation uses locked current `order.version` CAS and preserves current cancellation/payment/recovery flags. A zero-row CAS rolls back/retries owned work without completion. Reassert exact live operation/outbox leases after blocking waits using database clock time. No witness read grants assignment/publication eligibility, no extra financial mutation follows the unit lock, and no global lock-order repair to C1a/other writers is included. If a new writer/trigger or unproven mutable witness invalidates these guarantees, stop for root review instead of adding ad hoc row locks. Native barriers must verify this graph and absence of the new Order→Event cycle before source acceptance.

### Atomic projection, lease and preservation rules

- In one final genuine transaction, call the producer first in its lock order, then use the verifier's already locked exact rows and the unit-last preservation check above. Recheck enabled purpose, exact claim fields, operation fence, both lease owners/statuses and **both live expiry timestamps using database clock time** immediately before version-CAS writes. Generic `lockJob` is not sufficient for this purpose.
- A valid confirmed historical capture can complete the original handoff operation/outbox with its real paymentEvidenceId. No caller-returned success boolean is accepted. Audit uses current registered system events with null actor, same transaction, original initiator retained as persisted provenance.
- For ordinary fulfilled, uncanceled, nonquarantined delivery with no pending/completed refund and no other unresolved/cancel/refund operation, payment pending may become confirmed. Confirmation_pending may clear **only if it is attributable solely to this exact capture**; query other unresolved operations/outboxes rather than clearing it blindly. Already matching projection is an idempotent no-op/owned-outbox completion, without duplicate audit/version churn.
- Never rewrite fulfillment, cancelRequestedAt, creator, unit state, assignments, supplied secrets or eligibility. Never overwrite payment failed/refund_pending/refunded with confirmed. Preserve reconciliation_required and quarantine unconditionally.
- Partial/full persisted refund or pending refund does not become an ordinary paid projection. Record the historical capture operation evidence while keeping/refining the order into reconciliation_required and preserving current payment/cancellation/eligibility state; refund-specific projection is a separate authority/package. This path does not issue refunds or claim partial-refund UI completeness.
- Existing cancellation, supplier contradiction, quarantined unit, incompatible terminal fulfillment or other unresolved operation similarly retains the hold/history; completing the historical capture bookkeeping cannot clear those conditions or authorize assignment/publication.
- Unresolved/missing Billing evidence keeps the operation unknown and reschedules only this projection with bounded existing backoff/attempt policy; no capture/lookup port/provider fallback. Preserve existing stronger holds and current financial states. Do not blindly use generic `markOperationUnknown` if it would overwrite unrelated preservation state. Exhaustion retains existing reconciliation_required/dead-letter policy; do not resurrect unrelated dead letters or add an implicit manual replay.
- Lost/expired/reclaimed lease performs no projection/audit/completion or retry against another owner's row. A SQL/audit failure rolls back all writes. Capability disabled between claim/final commit denies mutation.

## Exact proposed file ownership allowlists

**Central Billing producer amendment, separately reviewed first:**

1. `apps/web/src/modules/billing/infrastructure/provisioning-capture-projection.ts` — new read-only supplied-AppTx producer, direct real scope verification, no provider/mutation factory.
2. `apps/web/src/modules/billing/infrastructure/provisioning-capture-projection.test.ts` — new focused producer proof/shape tests; not a substitute for native composition.

No existing Billing mutation/consumer-runtime/private-context/C1b files need alteration under this design. Root must ratify the cross-domain verifier dependency and producer shape before implementation; insufficient durable data stops the package rather than authorizing SQL/schema changes.

**Provisioning projection implementation, separate owner after producer contract ratification:**

1. `apps/web/src/modules/provisioning/infrastructure/capture-lookup-proof.ts` — new genuine-capability/persisted tuple/fence verifier shared with real producer; no Billing runtime imports.
2. `apps/web/src/modules/provisioning/infrastructure/capture-projection-store.ts` — new bounded claim and atomic same-AppTx project implementation.
3. `apps/web/src/modules/provisioning/application/capture-projection-runner.ts` — new bounded batch and explicit dispositions/counters.
4. `apps/web/src/modules/provisioning/presentation/runtime.ts` — narrow authenticated default composition and shared total budget.
5. `apps/web/src/modules/provisioning/infrastructure/drizzle-provisioning-repository.ts` — remove only capture_lookup from ordinary claim topic set, preserving all other member fences/logic.
6. `apps/web/src/modules/provisioning/application/capture-projection-runner.test.ts` — new.
7. `apps/web/src/modules/provisioning/infrastructure/capture-projection.postgres.integration.test.ts` — new real native/default composition/proof/rollback coverage.

Keep existing PurchasePaymentPort and its adapter/ordinary runner signatures unchanged; the production dedicated topic routing is verified instead of introducing a fake mutation-capable terminal port. The new runner uses actual dedicated store methods above. Existing generic capture_lookup branch is unreachable from actual ordinary discovery after the exact-topic exclusion; tests must enforce that no default path routes this topic through `lookupCaptureOperation`/current-owner context. No broad cleanup of that legacy interface is authorized here.

## Meaningful verification plan — not executed

- Mandatory native positive control uses actual factories, not a seeded confirmed payment/effect: create canonical order/checkout/supplier-event/handoff/outbox records, issue genuine current-owner context through real Identity fencing, admit capture using `createDefaultPurchasePaymentActions` and actual C1a supplied-AppTx verifier, then have actual `createDefaultBillingEffects`/C1b reconcile a simulated remote-paid/local-unknown result using only external Stripe transport simulation. Verify durable exact Billing outbox/effect supplier revision/hash and full confirmed payment before projection.
- Then remove creator membership/transfer ownership, disable **billing.jobs.run** while retaining genuine **provisioning.jobs.run**, and run actual default Provisioning projection. This phase must make **zero HTTP/Clerk/Stripe/Supplier calls**, consume persisted terminal evidence on the same genuine AppTx and preserve source/payment/proof identity. Do not fabricate brand/context objects, manually seed the positive confirmed state or let projection mint a Billing purpose. Data-mutated negative fixtures are separate from this required actual-factory positive.
- Remove original creator membership/transfer owner after admission and confirm only capture_lookup is claimable/projectable. No former-member read, new capture/supplier dispatch/refund/order/account/link access. Assert Billing account/link counts unchanged.
- Run actual authenticated runtime composition with provisioning purpose enabled and billing purpose disabled: projection still succeeds using persisted Billing evidence with **zero fetch/Supplier/Stripe/Clerk calls**. Wrong/forged/disabled capability rejects before finance access; disable purpose between claim/commit and prove no write.
- All tuple negatives: foreign outbox/workspace/order/initiator/event/operation, wrong kind/namespace/request, supplier proof mismatch, amount/currency/provider authorization mismatch, ambiguous checkout mapping and confirmed payment without confirmed matching capture effect remain held/no projection.
- Independently corrupt/remove Billing capture outbox, effect key, payload expectedVersion/amount/supplierID/revision/hash and confirmed-effect fingerprint; every case is held. Change current order.version after admission and prove original stored revision+event timestamp still matches historical proof; change original timestamp/linkage/digest and prove it fails. Explicitly use three different values for Provisioning outbox event_id, supplier event UUID and supplier external event_id; swapping them must fail.
- Real supplied AppTx: rollback after producer read/project/audit removes all projection effects; independent-session lock barriers prove payment→effect→Provisioning order/operation/outbox order and no nested DB transaction. Do not pass a SQL-only test facade as AppTx.
- Expand native barriers to the complete WorkspaceParent KEY SHARE→Payment→CaptureEffect→BillingCaptureOutbox→Order→Handoff→ProvisioningOutbox→Unit graph, including actual audit FK and current-owner workspace-fence contention. Exercise concurrent C1b financial commit, C1a verifier, supplier event quarantine, collision quarantine from another order and refund-state update; no event/reservation/checkout/refund-effect lock may be added after order/unit. Prove preexisting flag/refund changes win preservation and stale order CAS/lease causes rollback, not success. Keep tests bounded; unrelated existing cycle failures require root diagnosis, not planner-invented lock ordering.
- Competing workers and expired lease reclamation: stale owner/fence/operation or outbox expiry cannot update, retry, audit or complete. Revalidate database-time expiry after waits; exact same-owner token without current fence is insufficient. Duplicate already-recorded projection is monotonic and does not duplicate audits.
- Full capture paid case, partial/full refund, pending refund, cancellation, incompatible fulfillment, quarantined delivered unit, other unresolved operation and existing reconciliation_required prove preservation and no eligibility revival. An unrelated confirmation_pending cannot clear.
- Billing not yet terminal/unknown/missing/incomplete proof remains bounded retry, never completed or provider fallback. Existing generation credits/financial rows remain unchanged by all projection cases.
- Regression: all other ordinary topics retain current member filters; unsupported/new order admission still unavailable; maxJobs total and terminal progress/counters are bounded independently of denied ordinary candidates.

Root alone schedules PostgreSQL18/native/heavy/default-runtime tests on a fresh exact guarded local database/schema, after current combined work. Record exact integrated producer/source pins, commands, logs and executed/pass/fail/skip counts. Then source review, focused regressions/typecheck, central combined/build/UI acceptance as separately scheduled. No Clerk/network permission request or live provider action is needed for this package.

## Remaining gates

This amendment projects original financial truth only. Atomic **new** order admission via real reservePurchaseIntentOnAppTx/order authority, initial capture send-versus-revocation fence, supplier protocol/stock/secure delivery configuration, cancellation/refund workflow projection, Publishing eligibility acknowledgements and real customer/provider acceptance remain separate packages. Canonical migrations/shared contracts are centrally owned; no SQL/schema/new migration is proposed. If exact persisted mapping/proof cannot be established without durable additions, stop for a centrally reviewed amendment. No domain or all-program completion follows from this plan.


## Root ratification — bounded source GO

Fresh independent GPT-6.1 Sol medium plan review PASS against fc8313f. Root ratifies the exact read-only producer, direct real Provisioning verifier, minimal projection shape and mandatory lock graph above. Exclusive Luna high implementation assigned in a new isolated `MichaelF/slowlane-provisioning-capture-projection-cloud-20261026` branch from fc8313f, preserving the prior Billing worktree. This writer owns exactly the two Billing and seven Provisioning files above, sequentially: first producer/verifier/tests, freeze for source review; then remaining projection/runtime/tests. No second writer owns these paths. No schema or broader financial authority is admitted. Missing historical proof holds work. No native execution grant yet; root must supply a fresh guarded target and schedule all heavy work. Fresh exact-source review and real native controls remain mandatory before integration.


## Stage1 contract clarification and admission

Independent Sol medium staged SOURCE PASS at `e9af0ee5623eecfc5d63bccfd222ef8ffe8ae0b2` after quote/proof-path corrections. Root ratifies additive read-only current processing-status and preservation fields: `preserveHold` identifies hard preservation, while `confirmationPendingRequiresAttribution` identifies confirmation pending that may clear only after the dedicated store proves exact capture attribution and absence of other unresolved work. An aggregate false value never authorizes clearing unrelated recovery. No financial or dispatch authority is added. Author nine pure producer tests/proper typecheck/Biome PASS; full native proof remains outstanding. Root source GO extends to the remaining six exact files, still no native grant or integration acceptance.
