# Intelligence opportunity producer implementation plan

Checkout /Users/mf/dev/fastlane-research-opportunities-20261105, branch MichaelF/backend-research-opportunities-20261105, base672944. Root freeze and revised proposal govern. Producer-only source/test work; no effects, schema, shared DB exports, Planning implementation, worker consumer binding or execution changes.

## Typed private interface

New application/audience-opportunities.ts exports:

```ts
type OpportunityInput = { audienceId:string; expectedAudienceVersion:number; insightId:string; expectedInsightVersion:number };
type OpportunityReference = Readonly<{ id:string; version:number; status:'active'|'stale'|'archived'; audienceId:string; audienceVersion:number; insightId:string; insightVersion:number }>;
type ResolvedAudienceOpportunity = Readonly<{
 opportunityId:string; opportunityVersion:number; audienceId:string; audienceVersion:number;
 insightId:string; insightVersion:number; generation:number;
 sources:ReadonlyArray<Readonly<{evidenceId:string; revision:number}>>;
}>;
interface PlanningOpportunityReadiness {
 // Same caller-owned transaction, under the Intelligence fence; concrete
 // injected destination binding, not body/config ready=true.
 requireReady(tx:AppTxExecutor,workspaceId:string,destination:'planning'):Promise<void>;
}
linkAudienceOpportunity(tx,current:WorkspaceContext,input:OpportunityInput):Promise<OpportunityReference>;
revalidateAudienceOpportunity(tx,current,input:OpportunityInput & {opportunityId:string;expectedVersion:number}):Promise<OpportunityReference>;
archiveAudienceOpportunity(tx,current,input:{opportunityId:string;expectedVersion:number}):Promise<OpportunityReference>;
resolveAudienceOpportunity(tx,current,input:{id:string;version:number;destination:'planning'}):Promise<ResolvedAudienceOpportunity>;
```

A factory binds repository+readiness once; default missing readiness throws unavailable for link/revalidation/resolution, never promotes production privacy/readiness. Archive and local source correction/redaction remain available without the downstream consumer. DTOs contain identities/versions/status only; no copied claim, URL, provider key, source text or content digest. Read/list availability is computed against current producer facts; stored active alone is not asserted current. Resolution accepts Identity-issued context and caller-owned AppTx, never opens nested transactions. Owner-required mutations, member-scoped reads; final current authority comes from existing Identity runtime, not request-supplied role.

## HTTP inventory

New routes under /api/intelligence/workspaces/[workspaceId]/audience-opportunities:
- GET collection: content-free bounded list;
- POST collection: strict OpportunityInput + existing Idempotency-Key, owner only;
- GET /[opportunityId]: content-free current availability;
- PATCH /[opportunityId]: strict discriminated action revalidate (expected opportunity/audience/insight versions) or archive (expectedVersion), owner only.

Use existing authenticated/guardMutation/error/no-store conventions and current receipt transaction store. Retain only id/version/outcome metadata plus exact evidence receipt-source associations for redaction tombstoning. Replays resolve current availability instead of blindly returning historical active. Register finite opportunity created/updated/archived audit actions in existing runtime; no UI or new dashboard. Read Next route documentation before adding handlers.

## SQL/repository and lock order

Own existing IntelligenceRepository producer changes plus dedicated opportunity repository/helper as needed, using existing SQL executor (no schema exports). New table name intelligence_audience_opportunities and frozen fields match schema owner's intelligenceAudienceOpportunities export.

Identity workspace lock is already held by existing withWorkspaceMutation. Acquire Intelligence workspace-state fence first. Under that fence discover source IDs without locks; lock sorted unique evidence heads/revisions, then insight, audience and opportunity. Recheck exact same-workspace accepted current customer insight, active exact-version audience, each nonempty exact current source revision, unerased readable content and closed known source class; provider provenance must match actual head/revision shape. No inference of trusted provenance for old NULL classes. Lock old+new citations before insight edit; source correction/redaction lock affected insights deterministically after sources and before opportunities. Preserve old insight/evidence reads and existing manual create/accept behavior except ordering/targeted producer invalidation. All same-AppTx SQL.

Create new active identity or explicit revalidate stale existing identity with CAS; archived identities are not silently resurrected. Opportunity changes version, updated_by and timestamps. Any revalidation/archive emits strict v1 opportunity invalidation; creation emits no invalidation of an existing use. Insight edit/archive emit insight invalidation and stale linked active opportunities. Audience replacement/version/archive changes emit exact audience invalidation and stale relevant opportunities. Evidence correction/provider correction stales linked opportunities; evidence redaction archives them. Keep exact existing evidence events, now explicit v1, and increment generation once per actual producer mutation while emitting multiple targets at that generation if needed. Never delete/rebind consumer historical use lineage.

Schema/ack guards belong to schema owner. Do not widen existing worker delivery types or bind new events to the legacy consumer: new downstream delivery remains separately unbound pending consumer implementation.

## Tests and delivery gates

Controlled pure tests prove owner/tenant/CAS/current accepted customer/current audience, stale citations/unknown provenance/redaction, no source text DTO, default-unbound readiness, pending destination refusal, lifecycle/replay and lock sequence. Embedded SQL tests for producer mutations require actual0024 schema integration, not hand-invented proof. Existing Intelligence regressions/typecheck/format run without provider/browser/native effects. Source review before any native lease. Report exact files/hashes and explicit unbound readiness/native limits; no whole vertical PASS.
