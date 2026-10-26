# Technical specification independent review — round 1

Reviewer: `/root/spec_reviewer`, independent of document author `/root`; inherited routing, no independently verified model label. Date: 26 October 2026 Australia/Sydney. Reviewed complete actual specification SHA-256 `5f3440b0d710838cd896626be56abb23d4aa99e68fb4d24c60b8928036f7733c`, PRD, coverage and PRD round2 closure. Inspected shared-contract and Billing runtime-composition copied evidence and actual recovery Billing schema/consumer registry, shared API contracts and Brand context interface. No implementation or tests executed.

Result: **NEEDS CHANGES — 3 actionable findings**.

## S1 — Billing operation tenant binding is not concretely compatible with current schema

The model promises a composite workspace FK to every parent and specifies `billingOperationId unique(workspace,id)`, but current Billing `infrastructure/schema.ts` defines billing_operations.workspace_id as TEXT, id as UUID and a unique target on `(account_id, workspace_id, id)`. Outbound proposes UUID workspace_id, omits billing account ID, and `unique(workspace,id)` merely repeats each run's own uniqueness rather than preventing two runs from binding the same Billing operation. Define the precise outbound-to-Billing tuple and compatible canonical workspace representation, actual unique constraint on operation binding, and required Billing-owned additive dependency if the producer target/export must change. Add native foreign-workspace/duplicate-operation constraint tests. Do not modify canonical migration0010 or assume reserved0012 fixes operations (it fixes resource allocations).

## S2 — Release proof and interactive cancel/worker split are incomplete

The completion verifier currently requires external provider ID and schema-valid output, then says the Billing verifier reads those rows for capture/release. This cannot prove pre-dispatch cancellation or definitive provider failure, which deliberately have no valid result and may have no external ID. Interactive cancel/delete also says queued work releases while the actual producer facade requires a genuine Creative service capability/live lease verifier. Define a discriminated persisted proof for verified delivery, never-dispatched cancellation/revocation and definitive nonbillable provider failure; state which fields are mandatory per proof. Keep cookie-member cancellation as an authorized cancellation-intent/dispatch-fence mutation and let an authenticated leased worker perform ledger release through the genuine service path (or specify a separately ratified owner/member producer contract without fabricating capabilities). Add tests for queued cancel with no provider ID/output, release after deletion/revocation, forged proof and cancel-vs-dispatch.

## S3 — Manual language entry is accidentally coupled to AI configuration

Inputs says “initial manual UI supports en/es/fr/de only if matching configured AI capabilities exist.” With an unconfigured provider no language can be chosen for a new manual draft, contrary to A10's independent persisted draft CRUD and the architecture's DB/auth-only rule. Define a manual supported-language catalog independent of AI configuration; paid capability may reject unsupported model/language combinations without blocking create/edit/save/validate. Test a brand-new draft while provider, pricing and worker configuration are absent, not only retention of an existing draft's language.

## Scope disposition

Unselected vendor/protocol, commercial units and owner adoption are honestly declared paid-slice blockers and are not implementation failures. The review does not require outreach, historical GO, current provider execution or production migration. All other reviewed PRD areas have identifiable design/test coverage; re-review the complete revised artifact, not only these edits, before closure.
