# PRD Independent Review — Findings and Dispositions

Reviewer: GPT-6.1 Sol, medium reasoning  
Decision: Changes requested; all findings dispositioned in the revised PRD  
Reviewed artifact: `prd.md`

| Priority | Finding | Disposition |
|---|---|---|
| P1 | Assignment scope conflicted: destination workspace selection/reassignment coexisted with cross-workspace exclusion. | Accepted. Orders bind to one verified workspace; assignment must target that order workspace. Release/reassignment remains within the same workspace. Cross-workspace transfer is explicitly deferred. |
| P1 | Cancellation, expiry, refund, and stock release were not tied to order progress. | Accepted. Local stock is released automatically only before external commitment. After submission/acceptance, it remains held until supplier cancellation or reconciliation confirms release. Refund alone does not make delivered stock reusable. |
| P1 | Timeouts and ambiguous supplier outcomes lacked a recovery state and could lead to duplicate external operations. | Accepted. Add `confirmation_pending`/`reconciliation_required`, retain operation references, block repeat attempts, and permit retries only after authoritative lookup/event resolves the prior operation. |
| P1 | Owner, member, and operator powers were underspecified. | Accepted. Added an actor/action matrix. Members read their workspace; owners order/cancel eligible requests and assign within their workspace; trusted operator/integration actors add evidenced stock and reconcile provider state. Identity must define operator authorization. |
| P2 | Catalog freshness was undefined. | Accepted. Offers track source verification time; a configurable freshness limit marks stale offers unavailable and price/stock are revalidated before commitment. |
| P2 | Idempotency did not cover changed input for a reused key, repeated assignment, or duplicate/out-of-order events. | Accepted. Mismatched key reuse is rejected; repeated assignments/releases and duplicate events are no-ops; stale events cannot regress confirmed state. |
| P2 | Quantity and supplier reservation authority were ambiguous. | Accepted. MVP quantity is exactly one. If atomic supplier reservation cannot be guaranteed, availability is explicitly indicative and no particular unit is promised before supplier confirmation. |

The revised PRD retains blockers for supplier, billing, identity, publishing, and policy contracts. Adapter presence or test fixtures do not satisfy live provider acceptance.
