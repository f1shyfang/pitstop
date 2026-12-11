# W03 retention dependency and independently shippable existing-event delivery

11 December 2026. Read-only source/docs/decision reconciliation, applicable main195a850c source bytes; no implementation, tests, database/provider effects or external writes. This narrows the previous W03 audit and avoids treating an unimplemented readiness seam as a new policy-approval framework.

## Finding: the actual private-sharing owner contract is propagation, not a new policy token

The concrete retained contract is `docs/slowlane/domains/intelligence/contract-requests.md`, “Planning: correction and redaction invalidation consumer”:

- Intelligence owns local erasure and durable content-free notices.
- Planning implements its owning same-AppTx correction/redaction application and returns a stable event-bound receipt/applied generation.
- Intelligence verifies/records that receipt, ACK and safe audit atomically; rollback must leave it pending.
- New sharing requires current accepted/unredacted exact sources, current generation and no pending invalidations for that destination. Missing consumer fails closed.
- No Performance consent is required for public-source discovery or ordinary CRUD; private claim propagation is this separate boundary.

This is corroborated by domains/intelligence/prd.md INT-10 (:67–69), technical-spec.md “Redaction, source correction and consumers” (:124–129), and implementation-evidence.md:116–119. These documents do **not** publish an additional approved private-sharing policy hash/record/service or user approval screen. Do not invent one.

Main0044/PR123 now supplies the actual owning implementation: Planning uses/source/review bindings and invalidation receipts, Intelligence `deliverPlanningInvalidation`, exact currentness/epoch checks and same-AppTx receipt verification→ACK. The remaining production registration/readiness is still absent. `OpportunityReadiness.requireReady` is a real injectable safety seam, but its default `planning_consumer_unbound` is not evidence that some separately approved operational service exists off-tree. The native workflow's `async requireReady(){}` is explicitly controlled, not deployment approval.

## Existing root-owned retention prerequisite remains unproved

The **already documented** operational prerequisite is distinct:

- domains/intelligence/technical-spec.md:129: retention/backup policy is root-owned and must be disclosed before real customer ingestion; earlier provider TTL/licensing may require purge. The older domain spec otherwise retains source until explicit redaction/workspace purge.
- domains/intelligence/prd.md:67–69: document retention and backup limits before live customer evidence activation; backups follow separately disclosed root policy.
- feature-planning/intelligence/implementation-plan.md:82–86: implement the erasure graph/keyed tombstones,365-day maximum/earlier source TTL,24h query/receipt limits, and root-reviewed backup/restore suppression/key-retention design before real customer input; isolated restore must replay deletion evidence before reads/dispatch.
- feature-planning/intelligence/technical-spec.md:105 labels its detailed retention proposal and explicitly identifies actual backup TTL/restore suppression as a root-dependent activation blocker. The old “persist until explicit redaction” description and later365-day plan are not evidence of a selected, deployed backup setting.

**What exists in current production source:** actual all-revision manual correction/redaction and stale/archived opportunity projection; evidence excerpt/payload/reference/identity scrubbing; derived insight text scrubbing; associated receipt digest/result scrubbing; generation bump; persisted content-free Planning event; cancellation of matching queued/running jobs. This is real local functionality, not globally unavailable.

**What was not found in current scoped source, canonical migrations, ops/scripts or disclosed deployment docs:** an Intelligence retention sweeper/entry point enforcing the stated content/query TTLs; a concrete independent keyed erasure-ledger/tombstone implementation supporting restore replay; a restore-before-read/dispatch gate; a real deployed backup TTL and key-retention/restore policy record. Redacted head IDs and scrubbed receipts are not proof that restored backups cannot serve/reingest erased content. `github-backup-status.md` is source preservation, not customer database backup retention.

The repo cannot establish whether an external platform already has such configuration. The exact external evidence/dependency needed is the root/platform owner's actual backup retention/earlier licensing bounds, tombstone/key retention and restore deletion-replay procedure, together with its executable restore gate/proof. This is an existing release prerequisite; it is **not** a request for a newly invented policy framework, new accounting rule, consent system, or user approval flow. If that policy exists outside this repo, identify and bind the actual owner artifact rather than manufacture a digest or ask the user to approve a guessed substitute.

`public-source-configuration.ts:13–15` and `backend-completion-20261115/public-source-research-composition.md` are particularly explicit: `INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256` records the operator's reviewed **public-source** licensing/retention/backup policy; it neither supplies nor approves a policy, test hashes are not operational evidence, and private-claim sharing remains separate. Current config checks a64-hex digest shape only. Its presence cannot prove actual backup deletion/restore implementation or automatically satisfy private-sharing readiness.

## Ship now: default delivery of already persisted Planning invalidations

This work does not need new ingestion, source sharing, a provider call, operational policy fabrication or a completed global retention program. It narrows existing obligations and removes an implemented-but-unregistered recovery gap.

Current actual CLI (`intelligence/cli.ts`) and internal route (`app/api/intelligence/internal/worker/route.ts`) reach `worker-runtime.ts`. It runs the real default Pilot source batch, selects pending invalidations, then uses `overrides?.planningInvalidation` only. Default invocation therefore delivers zero Planning events. The existing composition test asserts that0 behavior. Main's real coordinator already requires genuine `intelligence.jobs.run`, locks the retained workspace/domain, invokes owning Planning apply/receipt verification, ACKs and audits in one transaction, and does not impersonate the current or removed owner.

**Finite increment:** wire that actual coordinator into the default worker for destination `planning`; preserve the test seam without making production depend on it. Select supported Planning eligibility before bounded LIMIT, retain unknown destination events unacknowledged, and keep batch/time limits, current Pilot counts/remaining legacy job budget and continuation honest. Existing `pendingInvalidations` selects all destinations before LIMIT; an old unsupported page can starve eligible Planning events if merely filtering in the loop.

Keep all new-sharing surfaces honest: leave default OpportunityReadiness unavailable, the actual Planning and Scheduling research resolver unbound, `privateClaimSharing:false`, and the separate legacy Billing/analysis/provider readiness unchanged. Do not set `privacyReady:true` globally just because one cleanup destination is wired. No new quote/reservation/research unit, campaign capacity or provider request is needed to acknowledge an existing original event.

Use the existing coordinator, not generic `acknowledgeInvalidation` on a guessed successful status, and do not add a second receipt/consumer schema. Other destinations, malformed events and legacy events without actual supported use/zero-use proof stay pending. A known unsupported/ambiguous event should not permanently consume the only eligible page or falsely certify later events delivered. Record safe failure/progress semantics using real existing fields; if completing separately approved persistent backoff needs schema, allocate that separately and do not claim it already exists (current outbox has attempts/safe_error but no nextAttemptAt). No recurring automation is part of this source increment.

## Finite acceptance for that shipping increment

1. **Actual default RED→GREEN:** create an event through a real source correction/redaction or retained supported producer; default internal worker and CLI initially report0 delivered, then call real coordinator without test-injected delivery. Mounted/default native proof must accompany a portable composition regression.
2. **Actual effect:** supported correction marks relevant current and historical research uses stale; redaction revokes them. The exact owning receipt, matching source event generation/locators, ACK and content-free system audit commit together. Existing immutable brief and unrelated tenant/use rows remain intact.
3. **Replay/restart/rollback:** duplicate delivery/reconstructed default worker makes no second transition/audit; injected failure after Planning receipt before ACK leaves both rolled back. A retry reaches the same genuine original result. Never ACK a swallowed error.
4. **Authority:** delivery succeeds after original owner removal using the existing purpose-scoped capability and retained persisted event; invalid capability, foreign workspace/event/receipt or forged locators fail. It cannot create a new opportunity, copy source text or dispatch provider research.
5. **Eligibility/budget:** older unsupported destination rows cannot starve later Planning work. Unsupported/ambiguous events remain durable pending and accurately counted. `maxOutbox:0`, exhausted deadline, batch cap and continuation behave honestly; no unbounded draining or fake zero pending count.
6. **Source-work compatibility:** default Pilot batch and its considered/claimed/finished/remaining legacy budget are unchanged. With no queued research/provider configuration, outbox recovery performs zero provider calls and zero new Billing/Pilot operations. Unknown existing research commitments are not refunded by invalidation.
7. **Readiness stays unavailable:** mounted opportunity create/resolution and new linked-source use continue to report the existing safe unavailable state while their concrete readiness/resolver is absent. This test prevents accidentally turning cleanup wiring into new private-sharing activation.

This can ship as partial Intelligence-I08 / Planning-P12 recovery progress after Creative PR merge. It does not claim the remaining public source/insight UI, full private-sharing activation, source TTL/restore acceptance, automated analysis, whole W03 or112 obligations. The follow-on decision is to bind the actual propagation-based sharing contract and resolve the separately documented root retention evidence, not add more unrelated Creative polish or invent policy approval artifacts.
