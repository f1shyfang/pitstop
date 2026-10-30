# Provisioning evidence and coverage

Planning-only assignment, 26 October 2026. New branch MichaelF/provisioning-planning-20261026; no implementation authorization.

## Source pins and inspection
- Published product baseline: main `61486fb99e470f2a72a39458cdc6be040989d7d4` (branch parent). This is the Slowlane UI source, not the repository default.
- Default MichaelF/copy-webapp-template: `eaae7b4b8094db91cfeb40950d5f0081ae82d206`, starter only.
- Recovery integration evidence: `a5c241ceba6356bc995dfdf9f15e3477ca0f8390` (R below).
- Provisioning lane recovery head: `7c6a424373318162f60be3fa30676ef501e99b85`; runtime handoff pin `88d69c72397bb16b3489787bfaa89b42f48cc795`.
Read main apps/web/AGENTS.md and PRODUCT.md. No root AGENTS.md exists at baseline. Read R docs/slowlane/{domain-brief,shared-contracts,program,ui-ownership,handoff}.md, recovery/{2026-10-26-verified,received/provisioning}.md, historical provisioning PRD/spec and actual module model, ports, runtime, supplier, runner, schema, handlers and client. Use git show <pin>:<path> to reproduce. Historical GO statements do not apply here. R is evidence, not approved production code. Historical test reports are not new executed verification.

Actual UI source inspected: main apps/web/src/components/fastlane/settings.tsx Warmed lines 1039 onward; Integrations warmed links and data.ts settings navigation. TikTok/Instagram pills, empty state, live-plan toast, Billing link; claims ready-to-post reach from day one lack evidence. Recovery WarmedPanel contains persistent offers/orders/assignments, cancellation/assignment/release controls and Integrations link. No interactive authenticated browser journey has been verified in this planning task; source behavior is distinguished from runtime proof.

## Exhaustive scope inventory
Every row is required coverage; PRD AC IDs are the acceptance checklist. Existing means code candidate, not accepted complete.

| Feature/subfeature | Main / recovery behavior and evidence (R paths relative apps/web/src unless docs) | Remaining work / dependency | PRD |
|---|---|---|---|
| Navigation and TikTok/Instagram selection | main settings.tsx Warmed and Integrations links; R client/warmed-panel.tsx under modules/provisioning | Preserve visual shell, remove unsupported reach promises | A1 |
| Catalogue, attributes, source freshness, local/indicative stock, sold-out | Main empty; R adapters/supplier.ts, schema.ts, handlers offers | Supplier identity/protocol unratified; no invented /v1 protocol accepted | A2 |
| Immutable quote, quantity one, currency, changed-price errors | R application/validation.ts, repository createOrder | Billing producer exists; provisioning binding unavailable | A3 |
| Inventory ingest, reservation, origin, quarantine/retirement | R infrastructure/schema.ts and drizzle-provisioning-repository.ts | Verify contention, freshness, no resale after handoff | A4 |
| Order detail/history, pagination, reload/workspace switch | R customer routes, WarmedPanel loads only first pages | Reach all pages and isolate late responses | A1,A5 |
| Checkout, authorization/expiry, delivery proof, capture, failed/late money, refunds | R ports.ts, adapters/billing-purchase-payment.ts, runtime.ts | Customer runtime binds unavailablePurchasePayment; supportsAtomicAuthorization false; Billing owns money | A3,A6 |
| Supplier dispatch/accept/deliver/reject, event verification | R runner.ts, supplier.ts, repository evidence | Existing generic HTTP adapter is not evidence of real supplier contract | A7 |
| Cancellation before/after dispatch, expiry, conflicting delivery | R transitions.ts, runner/store cancellation | Preserve uncertain holds; explicit recovery | A8 |
| Idempotency, durable jobs, leases, crash replay, reconciliation | R requests/events/operations/outbox schema and runner | No retry purchase based solely on timeout; no data-loss exhaustion | A9 |
| Assignment, same-workspace release/reassignment | R assignments schema, handlers, client | Require captured payment + clear evidence, never automatic resale | A10 |
| Publishing eligibility/revocation and secure handoff | R repository outbox topics; received/provisioning handoff | Runner omits eligibility topics; consumer/ack missing; canonical IDs mismatch | A11 |
| Permissions, tenant isolation, trusted service, revocation | R shared-contracts and runtime Identity imports | Current owner for commands; narrow terminal reconciliation after revocation | A12 |
| Dependency/error states, accessible truthful UI | Main local toast; R partial load states/client buttons | Role/eligibility gating, separate persistent status, safe retry, currency exponent | A13 |
| Audit, metrics, test evidence, safe rollout | R audit.ts, historical tests and recovery handoff | Re-run exact integrated checks later; no live effects in this task | A14 |

## Boundaries and dependencies
Identity owns Clerk, actors, workspace locks/context, roles, service capability, shared errors/CSRF. Billing owns entitlement, purchase checkout/authorization/capture/cancellation/refund; generation credits are unrelated. Publishing owns OAuth, vault, consent/disclosure and actual publish readiness, plus eligibility consumer. Provisioning owns catalogue/order/unit/assignment/producer evidence only. Brand Kit and LinkedIn Outbound Generator remain separate planning chats; no changes to their scope. Other ten-workstream domains (Brand, Intelligence, Planning, Creative, Advertising, Performance) are consumers or unaffected; no duplicated features. UI ownership is only Warmed region; shared schema/journal owned by integration coordinator. 0011 existing SQL must remain immutable if integrated; 0012 Billing/0013 Publishing reservations in R program must not be reused. Future migration number requires fresh coordinator allocation.

## Access and uncertainty
Git clone and source inspection succeeded. No production DB/secrets/provider calls made. No claim that this session created a separate durable cloud task: this is the requested cloud planning conversation with independent child reviewers. Supplier protocol, lawful transfer/credential handoff details, freshness policy, supported currency set and operational service objectives need ratification before live enablement. Plans must fail closed while unresolved.

## Fresh contract correction (supersedes older handoff gap)
R actually contains Billing `reservePurchaseIntentOnAppTx` in modules/billing/application/purchase-payments.ts:183 and the consumer-runtime.ts facade:431. Also verified on Billing composition `ef5ab1aec07666e25d1eba94a701e31521093eed`; Publishing composition pinned `7837a3fa6564d974944233aa1825c928ca7b609a` remains draft. The producer API takes supplied AppTx, current owner actor/workspace, immutable PurchaseBinding and a Provisioning-owned persisted-order verifier. It creates/replays a pending intent and outbox without provider I/O; it does NOT authorize a purchase. The older handoff's assertion that the export is missing is stale. Remaining gap is actual Provisioning customer/runtime binding and verifier + integrated rollback/checkout tests. R runtime still explicitly uses unavailablePurchasePayment, and existing adapter still reports supportsAtomicAuthorization=false. R latest handoff reports 518 passing/69 skipped tests, typecheck pass, live browser blocked; these are historical scoped reports, not this task's verification or domain completion.
