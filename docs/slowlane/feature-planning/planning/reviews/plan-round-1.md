# Independent implementation-plan review — round 1

Reviewer: `/root/plan_reviewer`, independent subagent, not document author. Date: 26 October 2026.

Verdict: **CHANGES REQUIRED — one unresolved actionable finding.** This is document/source review only; no implementation, test, browser, provider, migration or deployment execution occurred.

## Reviewed versions and evidence

SHA-256 of actual input files:

- implementation-plan.md: `fcb172c67de85460d0488dab9632a532192d230b8558cb64a2861a5adea6f7ce` (matches preserved reviews/plan-round-1-input.md).
- technical-spec.md: `49bf90785ea240ffb00b191f50936ea661df00ae6037820e04a3dd06f2e2a6a7`.
- PRD.md: `fe5c9131c5f304aaf7b7ffc0e7e3fa11d537a5ea43a7a3a5a33463c38bdb2414`.
- coverage.md: `9a076c1f4cad412daef4a8804547f8ff51de256c49aefa450581aec8b5e32f21`.
- SOURCE.md: `ca96fa2af0fc78134887d12878947e99f6a3121b56ae7bafdf65778e93a257a8`.

Read all three final planning documents, coverage/source ledger, PRD round3 and spec round2 reports, apps/web/AGENTS.md, shared-contracts and relevant current source contracts. Confirmed repository objects main `61486fb99e470f2a72a39458cdc6be040989d7d4` and recovery baseline `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`; source/UI and recovery distinctions are independently recorded in prior review reports and preserved by this plan. Inspected actual Planning file inventory, Publishing PlanningPort/PublishingOwnerContext and current migration/table and script context. Historical GO is not authority for this task.

## Finding

**PLAN-01 / P2 — operational/retention slice is not actionable at the same module/interface granularity as the rest of the plan.** Slice7 says “implement Identity-coordinated erasure and safe retention cleanup; add operational metrics/audit/alerts from spec” and names general feature flags, but provides no owned module/export, cleanup selection or runner entry integration, Identity/Billing erasure boundary, instrumentation destination or flag-read/disable interface. The specification has concrete obligations: terminal prompt/context cleanup at30days; evidence374days or unresolved obligation; response replay minimum24hours; lifetime uniqueness and unknown dedupe retention; rate buckets older than2hours in bounded batches1000; reconciliation must continue on rollback. Those cannot be closed merely by a final integration run or generic redaction test. Add an ordered operational subpackage with proposed exact Planning modules/interfaces, producer-owned handshake/dependency and cutoff/state/unknown safeguards, runner invocation, flag defaults and admission/rollback behavior. List meaningful checks for unknown/settlement retention, rate cleanup bounds, eventual erasure and flag-off reconciliation. It is acceptable for producer approval/configuration to remain an explicit implementation dependency; do not invent existing exports or silently replace Identity/Billing authority.

## Full cross-document consistency review

C01–C12 are traced to slices and acceptance checks. Preserved member versus owner permissions, viewer Identity timezone, immutable brief transitions, partial drafts, provider provenance and honest unavailable/denied/unknown states match PRD/spec. Existing Performance supplied-AppTx acknowledgment shape is retained. Publishing owns calendar and approved-campaign consumer contract; future Planning resolver must support genuine user/service context, not a boolean assertion. Brand Kit/LinkedIn outbound and execution-domain ownership remain excluded.

The source reconciliation/admission slice is appropriately bounded and does not treat4bee source review,3989895 recovery object or historic native results as current runtime passes. Native driver/schema/locks and bound default-route/browser checks remain separate from deterministic fakes. Canonical0005 is immutable and additive migration number remains root allocation rather than guessed ownership. The retry/cancel/unknown and narrow revoked-terminal design is reflected in ordered future tasks. No additional actionable contradiction was found in these areas.

Gate stays open pending PLAN-01 disposition and full independent rereview of the revised complete plan and all-three consistency. No author self-review can close it.
