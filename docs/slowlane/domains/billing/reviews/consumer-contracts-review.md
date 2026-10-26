# Consumer contracts narrow review

GPT-6.1 Sol medium. Read-only stable consumer-contracts.ts and6PGlite tests reviewed while main tests active; no additional engine run to avoid contention. No full billing acceptance.

Concrete positives: registered server-owned action keys; current paid/approved/effective catalog/account/financial-hold gate; exact integer bounded prices from persisted approved catalog; canonical sorted JSON/SHA256 and size/depth bounds; scoped quote persistence; no invented cost fallback; Research identity/context comparison and current authorization before existing-key replay; immutable provider/purpose/job/workspace/actor hash; rate/catalog revalidation occurs only for new Research reservation; same supplied tx passed through writer/settlement; analytics unknown=false distinction and immutable catalog+paid-interval version; scoped Creative operation lookup.

Findings / required integration:

1. **P2 immutable quote funding scope:** quote persists only workspace/actor/action/hash/catalog/units, not originating account/link. After funding rebind same workspace/actor can reserve old quote against a different account (same approved catalog version), contrary quote account binding. Persist account/link or incorporate/verify immutable funding scope at reservation. Research quote+reserve same transaction avoids this particular window but reusable Creative quote contract does not.

2. **P2 pricing input authority:** issuer accepts arbitrary plain JSON inputs and applies flat units; no action-specific allowed-field/cost-relevant normalization/output-count schema. Define explicitly that a mapped action is one immutable fixed-price/output request and validate its allowed inputs/units, or inject approved consumer normalizer/rate calculator. A variants/duration/provider input that changes real promised work must not silently retain same flat amount. Optional feature mapping is safe only if root explicitly treats registered approved price entry itself as complete enablement policy; otherwise require feature mapping unavailable when absent.

3. **P2 lookup continuity after unlink:** lookupGenerationReservationInTransaction first resolves active current funding scope and filters account_id=current account. A still-member workspace cannot read original reservation after unlink/relink to another account, contrary reviewed member-safe original-operation replay/read continuity. Discover immutable original account by workspace/op and perform membership-only read fence; never allow new spend from closed funding link. Preserve cross-workspace denial.

4. **Production binding remains absent in narrow files:** reserveCredits is injected and tests only insert billing_operations, not actual credit holds; capture/release/reconcile simply forward reservationId/reference/outcome to injected settlement (test mocks return verified:true). These tests demonstrate port shape/routing, not reserve/capture/release financial correctness or genuine service evidence. Main must bind actual same-AppTx ledger+trusted persisted evidence. Existing createCreditLedger public reserve opens its own transaction; ensure a real transaction-aware writer exists rather than nested transaction.

5. **Verification missing:** test rate/catalog change exact replay, unauthorized replay, mismatched purpose/provider under same job, actual lot reservation/conservation, transaction rollback with owning Research job, concurrent same-key behavior, and original quote funding rebind. Canonical/hash plumbing tests alone do not establish cost-sensitive consumer contract.

Narrow status: pending funding-scope/input-policy/lookup decision and production bindings; do not claim completed Research financial integration from6port tests. No live effects required or performed.

## Revised narrow verdict

**PASS for consumer issuer/lookup/analytics and Research port enforcement**, subject to actual same-AppTx credit/evidence production bindings and final combined schema review. Root reports8PGlite pass; independent engine rerun deferred per memory-contention instruction.

Verified concrete fixes: mandatory approved named feature, bounded safe input schema/additionalProperties:false and fixed single-output policy; quote stores account/link and current credit reserve selects/compares both against current scope; original workspace member-only lookup no longer needs active funding; Research uses typed trusted usage/non-dispatch resolver before capture/release and routes ambiguous proof to reconciliation, rate-change exact replay remains before fresh policy; actual Research purpose/result shape alignment corrected. Follow-up prototype validator defect is fixed with null-prototype map, Object.hasOwn allowed/required checks and reserved-name rejection; toString/constructor/__proto__ regressions added.

Conditions: main must bind reserveCredits to actual lot hold in same supplied transaction, settlement to genuine persisted Research provider/operation evidence and correct zero/stale/cancel outcomes; fixtures only prove routing. New quote account/link columns/composite constraints must be integrated migration/schema consistently. No pricing/cost approval invented by these helpers; absent complete approved mapping remains unavailable. Full billing acceptance pending provider fixes and stable combined snapshot.
