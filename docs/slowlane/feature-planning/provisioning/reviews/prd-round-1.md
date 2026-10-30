# Independent PRD review — round 1

Reviewer: `/root/prd_reviewer`, independent child agent, separate from document author. Reviewed 26 October 2026. Review scope is planning, not implementation approval.

Reviewed PRD SHA-256: `71284fa1b8e1c7be2492c1db66b24d2ba37d74fbe9259ff78eb5b5ecd9eaca64`.
Coverage SHA-256: `f8abce60b24e1772a6175ef2e4be6369e4572bddb784a1eb4ea39a97ff3555da`.

Read the actual current PRD and coverage, main `61486fb99e470f2a72a39458cdc6be040989d7d4` PRODUCT.md/AGENTS.md, and recovery `a5c241ceba6356bc995dfdf9f15e3477ca0f8390` shared-contracts.md, received/provisioning.md, provisioning domain/transitions.ts and presentation/runtime.ts. Parent-provided inherited source excerpts include current supplier/model/schema/ports/client, main Warmed UI, historical specification and program decisions; those support but do not substitute for the direct source reads above.

## Findings

1. **P2 — Make refund-pending eligibility explicit (A6/A10/A11).** A6 says refund or reversed evidence blocks/revokes eligibility, but the declared money states distinguish refund pending from refunded and A10 checks captured payment. A captured assignment could remain eligible during a requested refund if a consumer interprets “refund” as only the final evidence. Specify that accepting/recording a Billing refund/cancellation-of-paid-order intent blocks new assignment and revokes existing publishing eligibility immediately; failed/unknown refund cannot silently restore eligibility. Add a testable captured → refund_pending → unknown/failed/refunded sequence. This is a clarification of existing safe-money intent, not a request for a payment engine. Evidence: recovery transitions.ts sets refund_pending independently of fulfillment; A6 and A11 need an unambiguous boundary.

2. **P2 — Define authorization expiry after possible supplier commitment (A6/A8).** A6 blocks dispatch on expired authorization, while A8 preserves stock after possible dispatch, but the PRD does not explicitly define the customer outcome when supplier delivery arrives after authorization expires or capture definitively fails. State that delivery is preserved/quarantined or held unassigned with reconciliation; no automatic replacement authorization/new charge, resale, or successful assignment is allowed. Any future new payment requires an explicit owner-authorized Billing journey and is outside automatic settlement. Add a delivery-after-expiry/failed-capture acceptance scenario. Evidence: recovery handoff requires full unexpired authorization before dispatch and verified capture; domain transitions distinguishes fulfillment/payment/recovery and blocks assignment unless paid/clear.

## Result

CHANGES REQUESTED: 2 findings. No claim of a clean gate. The remaining scope, dependency boundaries, non-greenfield accounting, tenant/role rules, explicit supplier limitations, durable uncertainty and no-live-effects constraints are coherent. Missing live supplier credentials do not block planning review; explicit launch dependencies appropriately gate live enablement. Re-review the full revised PRD after disposition of these findings.

Fresh evidence correction verified: read updated coverage and actual Billing application/purchase-payments.ts reservePurchaseIntentOnAppTx at R. Its supplied-transaction producer exists and verifies a persisted Provisioning order; the missing runtime consumer binding remains the gap. No missing-export finding is asserted. An attempted server/consumer-runtime.ts path was absent; this does not negate the directly read application export. Reviewer model/effort is inherited session metadata, not independently verified or relabelled from historical records.
