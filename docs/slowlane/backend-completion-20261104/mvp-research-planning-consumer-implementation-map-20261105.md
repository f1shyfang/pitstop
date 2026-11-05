# Planning research-use and invalidation implementation map

Read-only against `/Users/mf/dev/fastlane-backend-next-20261104` HEAD `7205a7272c2d9ae177cd0808baa2f896dd2ed1c4`. Grounded in the selected research judgment, `/tmp/mvp-research-tavily-vertical-implementation-map-20261105.md`, and `/tmp/mvp-research-planning-consumers-20261105.md`; current source was checked rather than treating old proposals as implemented features. No edits, keys, DB, browser, provider or other effects. Only this report was written. W01 review interrupted this map as requested and was completed separately.

**Smallest coherent implementation:** explicit link-only reference from an existing campaign/current audience to one current accepted audience opportunity, plus durable citation lineage, real Planning stale/revoke application and exact event receipt/Intelligence acknowledgment in the same AppTx. This requires missing producer opportunity/resolver work and additive SQL. A receipt-only no-op cannot prove the retained dependent-use journey. This map does not introduce a dashboard, synthesis or research→Relay pipeline.

## Actual seams

Paths below are relative to the pinned checkout.

| Existing seam | Current behavior and implication |
|---|---|
| `intelligence/infrastructure/schema.ts:77,200,236` | Real audiences; insights with manual/provider derivation and draft/accepted/stale/archived/redacted state; exact citation graph `(workspace,insight,evidence,revision)`. No audience-opportunity table or current accepted-insight/opportunity resolver exists. |
| `intelligence/presentation/handlers.ts:1263–1399` and repository `:586–780` | Member reads; owner manual create/edit/accept/archive. Accept requires expected version, draft/stale state and at least one exact current nonredacted citation. Edit rewrites citations and returns draft; archive increments version. Neither currently emits downstream insight invalidation. Manual review remains explicit, never inferred from provider prose or source labels; synthesis remains unavailable. |
| `intelligence/infrastructure/drizzle-repository.ts:558–571,1434–1441,1663–1682` | Source correction stales accepted citing insights, bumps generation and emits Planning corrected events. Redaction clears revision content/dependent insight text, scrubs receipt content, bumps generation, emits redacted event and cancels matching jobs. This is real local behavior, not complete downstream erasure proof. |
| `planning/infrastructure/schema.ts:95,131,247` | Angles, campaigns with audience identity/snapshot, immutable-by-contract brief snapshots. None stores insight/opportunity/exact source lineage. Audience labels/ordinary owner text are not automatically research claims. Do not infer dependencies by string matching. |
| `planning/infrastructure/identity-runtime.ts:111–126,750–824` | Actual Intelligence audience resolution in Planning; campaign creation resolves active audience and stores its name/version. This is a concrete audience/campaign handoff, not a current insight consumer. |
| `planning/application/campaign-review.ts:86–167` + `infrastructure/campaign-review-references.ts:37–193` | Review and approval resolve current audience, angle/account references and compare an immutable brief snapshot. Research checks can extend this existing boundary. Review/approval currently replay cached results before invoking current reference checks: new research guards must also cover those returns. |
| `publishing/scheduling-composition.ts:65–105` | Real existing downstream caller uses `createPlanningReviewReferences(actor,"approved").verifyApproval` before accepting an approved campaign. Extending the shared current-reference check reaches this actual caller; do not claim queued jobs revalidate unless their actual dispatch path is separately traced. |
| `planning/schema.ts:834,860` | General Planning idempotency expires; Performance recommendation receipts belong to a different producer. Neither is an Intelligence event receipt/dependency registry. Do not repurpose them as privacy acknowledgment authority. |
| `intelligence/application/research-worker.ts:5–21,110–126` | Existing consumer contract accepts same AppTx/event and returns receiptId/appliedGeneration. Receipt validation is currently only shape/generation; no persisted Planning receipt is verified. |
| `intelligence/infrastructure/schema.ts:542` and repository `:973–1007` | Outbox stores generation, corrected/redacted, optional evidence/insight IDs, destination, ack receipt/generation, attempts/error. Current ack does not establish that the receipt exists or matches tenant/event/destination. |
| `intelligence/infrastructure/worker-runtime.ts:47,264–290` and runtime `:204` | Consumer null/privacyReady false. Delivery uses a current-owner service wrapper, which cannot establish owner-independent erasure after membership/ownership loss. No concrete persistent Planning Intelligence consumer was found. |

## Concrete caller-first path

Proposed private APIs, not existing exports:

- Intelligence `resolveAcceptedInsight(tx,current,{id,version,destination:"planning"})` and `resolveAudienceOpportunity(tx,current,id,version,"planning")`: genuine Identity context, shared Intelligence fence, exact accepted insight/current citations, live source revisions and current audience/version, nonarchived opportunity and destination readiness/pending checks. Return validated identity/lineage; current display content may be separately resolved, but never trust client text or usable=true.
- Planning `linkCampaignResearchInTransaction(tx,current,{campaignId,expectedCampaignVersion,opportunityId,expectedOpportunityVersion,idempotencyKey})`: owner-explicit opportunity selection under the existing authenticated mutation transaction. Resolve the real existing campaign and audience; require campaign audience identity/version to match the opportunity's current audience. No automatic audience/campaign/angle creation or Brand write. Retain ordinary existing member permissions on unrelated campaign edits.
- Planning `deliverIntelligenceInvalidationInTransaction(tx,capability,{workspaceId,eventId})`: locator only. Reload authoritative event/destination/current source state under locks, mutate only explicitly recorded uses, persist exact receipt and return its identity. Intelligence checks that actual persisted receipt before ack/audit in the identical outer transaction.

Attach one explicit campaign opportunity reference as the first bounded use; do not make every angle/brief/Relay table a consumer. If direct accepted-insight use is later actually needed, share this identity/lineage contract rather than create an unrelated copy/import mechanism. The opportunity-to-audience relationship is link-only and owner-reviewed, with exact insight/audience versions. Current source does not implement it; producer foundation must precede activating this route.

## Needed persistence and SQL

Existing tables are insufficient. Root must allocate an additive migration; this report reserves no ordinal. Suggested smallest logical records (names are implementation proposals except the already reviewed opportunity concept):

1. Intelligence audience opportunities: workspace-scoped ID/version/status, accepted insight ID/version, current audience ID/version and explicit review identity. No copied claim/excerpt/URL. Add explicit link/revalidate/archive behavior and current resolver.
2. Planning campaign research-use sidecar: workspace/campaign identity and link version; exact opportunity, insight and audience identities/versions; source generation; current/stale/revoked state. Keep a content-free review binding to the exact current brief/campaign/link version so a brief reviewed without the current link cannot approve it later. Revalidation is explicit, not automatic replacement with the corrected claim.
3. Immutable use-source lineage rows keyed to that use version and exact `(workspace,evidence,revision)`. This must survive producer insight citation edits: current `updateManualInsight` deletes/replaces its citation graph, so querying only today's graph at invalidation time could lose the historical use edge.
4. Planning invalidation receipts uniquely keyed by `(workspace,eventId,destination)` with stable receipt ID, exact event binding/type/source IDs/generation, appliedGeneration and content-free affected/current-stale/revoked/checked-no-use outcome counts. No claim text, URL, raw query or copied brief payload. Receipt and use transitions need SQL immutability/monotonicity and tenant-composite FKs/uniqueness, not a caller Boolean.

Existing outbox evidence/insight identifiers suffice for initial evidence/insight invalidation. Opportunity/audience updates also need explicit targeted invalidation; freeze the smallest closed opportunity/audience locator amendment if current columns cannot name the affected link. Do not overload arbitrary JSON or silently broaden event semantics. Insight edit/archive and audience/opportunity changes currently lack the required downstream event/generation production. Add it under the shared fence, with source state determining stale versus revoked; reordered corrections must never restore a redacted/revoked use.

Brief text remains unchanged. Prefer the content-free sidecar review binding to introducing research prose into schemaVersion1 immutable snapshots. If brief snapshots ever include research references, use only versioned IDs and evolve their contract explicitly. Copying claim text would require a separate erasure-compatible design first; do not retain erased text under a display overlay. Preserve legitimate historical audience interpretation and unrelated owner-authored campaign fields.

## Current reads, review and replay

Campaign/link DTOs and opportunity/insight resolvers must check exact current insight, citation revisions, source redaction and audience/opportunity versions in the same supplied transaction. Source erasure becomes unreadable immediately even before consumer success. Pending invalidation blocks new sharing/use; local editing/erasure does not wait for a consumer.

Add the check to createVerifiedSnapshot and verifyApproval and to research-linked review/approval replay returns. Existing `replayCampaignReview`/`replayCampaignApproval` simply return retained result JSON; they must not expose the old link as currently valid or resurrect erased content. Replays can retain safe original IDs/history while deriving truthful current stale/revoked availability. Re-review must bind the exact use/link/brief version. Existing campaigns without a research reference retain their established semantics.

The shared Publishing verifier is an actual current-use boundary and must deny newly scheduling with stale research references. Do not promise cancellation/erasure of arbitrary already queued Publishing or Relay data without tracing an explicit persisted research edge. Link-only references introduce no copied claim text into these stores; prove that fact instead of scrubbing unrelated text.

## Apply, generation, duplicate and lock semantics

Use genuine purpose capability and real AppTx; reload event from storage. System stale/revoke cleanup does not require continued owner membership and grants no new share/read/send authority. Lock `Identity workspace → Intelligence workspace/source/insight/opportunity/event → Planning campaign/use/source rows (stable order) → receipt → ack/audit`. If Billing is needed elsewhere, take its prescribed grant/usage prefix before producer rows; this consumer must not acquire it later or alter quota.

Inspect both forward and invalidation paths. Publishing's existing approved-campaign lookup takes campaign/brief FOR SHARE before invoking Intelligence-backed reference checks; align its prefix before adding locks. Planning mutation claims/replay and subsequent campaign/angle operations must also be checked for reverse acquisition. Do not rely only on workspace serialization to ignore the documented later-row order.

A duplicate exact event returns the same persisted receipt and no repeated mutation/audit. Different binding at the same receipt key conflicts. appliedGeneration is monotonic evidence of what was applied, not permission to skip an older event for another source; process/reload every unacked event or prove its exact superseding application. Redaction dominates correction. A checked zero-use result is legitimate only after querying real lineage under the fence; it is not the entire retained downstream journey.

Apply, receipt insertion, Intelligence receipt validation, ack and audit commit atomically. Any failure leaves event pending and all consumer state rolled back. Local erasure remains committed independently. Bound event batches/retry and expose pending status honestly; no broad scan/drop-old-event shortcut. Historical immutable research delivery/accounting proof survives erasure and is not released/retried by a privacy receipt.

## Finite acceptance for this unit

- Manual evidence → exact-revision cited manual insight → explicit owner accept → current audience opportunity → explicit campaign link, reload/read and current review/approval; no copied text in Planning briefs/receipts.
- Stale/foreign/archived/unknown-provenance/current-version mismatch and missing destination readiness refuse new use with zero new link. Exact duplicate request replays one use; changed body conflicts.
- Correction stales the actual link; insight edit/archive and audience/opportunity change invalidate use; redaction revokes and prevents reads/replays before downstream ack. Explicit valid re-review is required; duplicate/reordered events cannot revive it.
- Real same-AppTx apply/receipt/ack under native PostgreSQL; injected mutation/receipt/ack/audit/COMMIT failures roll back together; duplicate delivery is stable and concurrent sharing vs invalidation serializes correctly. Cleanup still applies after owner/member loss.
- No-use events receive a real checked receipt, but acceptance also includes the dependent-use journey. Default consumer binding and privacy readiness require that coherent implementation, not a non-null fake adapter. Sensitive-input backup/restore suppression remains a separate activation dependency from the selected design.

No synthesis, Meta expansion, Performance receipt reuse, new dashboard, automatic research→Relay input or blanket rewrite of approved briefs is required by this map.
