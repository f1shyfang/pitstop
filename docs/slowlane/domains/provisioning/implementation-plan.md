# Provisioning implementation plan
ROOT CONDITIONAL GO RECEIVED; implementation proceeds under the frozen root contracts.
Final planning author: GPT-6.1 Sol, medium reasoning. Independent PRD and specification reviewer: separate GPT-6.1 Sol, medium. Prior GPT-6 Luna draft is input history only. Implementation worker after GO must be GPT-6 Luna high; independent code reviewer GPT-6.1 Sol medium. GPT-6 Luna high implementation is now authorized/running; this file records planning decisions, not implementation completion.

## Gate evidence
PRD authored at 7f6bfbaf81219b406c5285f91214c6de0e8265f6, independent PASS. Specification authored at c75b9a94cd66e55d1c9cae71de29b2aa69725f99, independent PASS; two low findings accepted at 32a838e56f6123f30bccc59b6af69fb9395288c8. Findings and dispositions live in prd-review.md and technical-spec-review.md.

## Sequence after GO
1. Re-read updated program, installed Next.js docs, applicable AGENTS and shared Identity/Billing/Publishing contracts. Reconcile against this spec; align actual shared TypeScript exports before integration. Warmed-only settings.tsx ownership and reserved migration/journal 0011 are granted; preserve other regions and entries. Verify development database is isolated; never use existing production connection. Rebase/integrate only through root coordinated process, preserving unrelated work.
2. Luna high implements module schema/repositories, strict validation, shared membership/owner checks and migration 0011. Add constraints and isolated PostgreSQL tests first for same-workspace references, unique reservation/assignment, request insert conflict, rollback and concurrency.
3. Implement guarded services, orthogonal state model, durable request/event deduplication, operation identity and transactional outbox. Implement explicit configurable supplier protocol, validation/recovery boundaries and deterministic contract/transport tests; unconfigured runtime is unavailable and unspecified supplier behavior must not be invented. Integrate Billing’s separate purchase-payment service with stable operation UUID and workspace/order/amount/currency binding, checkout/lookup/cancel/refund and normalized versioned authenticated evidence; never debit generation credits. Reserve before dispatch, capture verified delivery, release definite failures and reconcile unknown outcomes. Test key replay/mismatch, invalid transitions, stale quote, membership bypass and secret redaction.
4. Implement dispatcher/reconciliation using PostgreSQL durable outbox/jobs, atomic claim/lease/fencing and bounded batches. Provide an Identity-authenticated internal runner route and server-only bounded runner/CLI callable by external scheduling; no unauthenticated endpoint or in-process-only guarantee. Prove dispatch/cancellation race, crash after external success, lease expiry with unknown outcome, early event replay, late payment/refund and contradictory fulfillment through deterministic tests. Unknown operation never gets a fresh purchase key. Implement authenticated internal evidence handlers only with finalized service capability and provider verification mechanism; otherwise disabled.
5. Implement thin customer API routes with shared envelopes, bounded bodies, private no-store reads and owner command checks. Wire module Warmed UI into root-allocated settings.tsx region; preserve design and tabs, replace unsupported reach claims with source-backed factual copy. Persist orders/accounts and distinguish unavailable from zero stock. Workspace switch clears old cache and ignores obsolete responses.
6. Integrate versioned assignment eligibility/revocation with Publishing only after ratified consumer contract; show connection pending until acknowledgment and capability checks. No OAuth/credential return or implicit publish readiness.
7. Independent Sol medium code review; Luna high fixes confirmed findings. Run module and isolated database tests, web typecheck/lint/build, and browser scenarios. Record commands, exact outcomes, screenshots where useful and unresolved provider criteria. Root integrates branch and runs whole-program checks.

## Acceptance verification matrix
| Risk | Evidence required |
|---|---|
| Tenant escape | Nonmember/member/owner/operator route tests, forged workspace IDs, cross-workspace DB reference rejection and delayed workspace-switch response UI test |
| Duplicate purchase/money effects | Concurrent key claim test; equal replay and changed hash conflict; stable operation key across crash/timeout and duplicate Billing events |
| Oversold or incorrectly released stock | Real PostgreSQL concurrent reservations/assignments; expiry/cancel/dispatch races; refunded delivered unit stays unavailable |
| Event uncertainty | Permutations of payment/acceptance/delivery/cancel/refund; prerequisite retry and authoritative lookup; contradictions quarantined |
| Publishing eligibility | Event dedup/version tests and authoritative recheck before publishing; revocation blocks stale activation |
| Honest UI | Refresh persistence plus source unavailable, sold out, stale quote, missing checkout, pending, reconciliation, fulfilled and released scenarios |
| Secrets/effects | Redacted DTO/log tests; fixture success test-only; no live supplier, payment, publication or production migration |

## Frozen contracts to align before integration
- Identity server actor/workspace/role/error/CSRF helpers, trusted operator capability, database identities, frontend workspace context, secret storage and migration integration.
- Billing distinct purchase-payment service as above; align its exported TypeScript contract and settlement semantics before integration. Provisioning alone owns supplier dispatch.
- Publishing versioned assignment eligibility and revocation acknowledgment, workspace ownership, credential boundary and connection/disclosure readiness.
- Root grants Warmed settings region only, never Integrations; migration/journal reservation 0011 allowed. Use frozen PostgreSQL worker/runner pattern, preserve other metadata and coordinate schema aggregation.

## External blockers and completion reporting
Actual supplier, credentials, authoritative stock/reservation and lookup semantics, signature/evidence format, freshness TTL and secure delivery are not supplied. Missing configuration must remain unavailable; test adapter success does not satisfy live integration acceptance. No isolated cloud development database is verified yet; integration DB tests are blocked until configured safely.
Deliver implementation completion separately from external integration completion. Report blocked live purchase/fulfillment and publishing handoff criteria explicitly. Planning readiness authorizes no production effects, deployment, migration or purchases. Conditional GO is active; no new approval is needed for authorized private implementation. Missing concrete shared exports block integration of those calls, not independent module implementation.

## Freeze update provenance
GPT-6.1 Sol medium final planning author reconciled this plan against latest root program.md (de9a62c0801f9ed747a9b54c168ff790de28c823) and ui-ownership.md (06304896c0ab348ed4f305471357227f8c13b6cb). No speculative supplier scope is added. Root can run integrated PostgreSQL tests on isolated slowlane_backend_20261025; cloud-local tooling/setup is authorized, and any unrun DB checks must be reported honestly. Earlier independent planning PASS remains recorded; independent Sol medium code review verifies implemented frozen behavior.
