# Meta activation amendment

Status: revised focused Sol-authored proposal after independent GPT-6.1 Sol medium changes-required review; awaiting rereview. Worker must not implement activation until this amendment is approved.
Author: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning.
Basis: PRD `12bbf4c7`, approved technical-spec `74151b16`, approved plan `19d488da`; paused/OAuth amendment clarified at `f01339d3daf71d2a38218bb38896b5aee2445f6f` and review record `ffc2c84469d240f01bb1e290e749c0435da57ef5`.
Scope: add separately confirmed activation of an already provider-accepted, fully reconciled paused hierarchy. Keep “Create paused campaign” and its confirmation distinct. Until this proposal is implemented/reviewed/tested, original activation remains UNIMPLEMENTED/BLOCKED.

## Verified protocol and evidence limits

Author inspected Meta's official facebook-python-business-sdk source:
- campaign.py: api_update accepts status via Campaign.Status and sends POST to node '/', Status includes ACTIVE/PAUSED; fields include configured_status/effective_status.
- adset.py: api_update accepts status via AdSet.Status and sends POST to node '/'; effective statuses include CAMPAIGN_PAUSED.
- ad.py: api_update accepts status via Ad.Status and sends POST to node '/'; effective statuses include CAMPAIGN_PAUSED and ADSET_PAUSED, plus review/billing/error states.

This supports configurable requests POST /{configured_api_version}/{object_id} with status=ACTIVE, with verified account-scoped credentials. It does not prove exactly-once behavior, conditional writes, provider-enforced fencing, atomic hierarchy activation, immediate delivery or zero spend. Version compatibility/app permission/account eligibility remain runtime preflight and adapter-contract obligations. No live request was made. Developer reference retrieval remains throttled; do not invent undocumented idempotency/conditional headers.

Official sources inspected:
- https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/campaign.py (api_update, Status, ConfiguredStatus, EffectiveStatus)
- https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/adset.py (same plus CAMPAIGN_PAUSED)
- https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/ad.py (same plus CAMPAIGN_PAUSED/ADSET_PAUSED)

## Product action and eligibility

Add “Review activation” → “Activate campaign” as a separate paid-spend authorization. Review warns that activation can enable paid delivery/spending within displayed provider budget/schedule and that provider budgets/daily pacing are not a guarantee of exact charges. Neither paused creation nor loading the page triggers activation.

Only a complete, provider-accepted paused hierarchy created by this local paid campaign is eligible. Require all expected remote IDs, unambiguous mapping to the same authorized workspace/provider account and exact parent chain, no pending/unknown/partial operation, campaign configured PAUSED and supported child configured PAUSED, and a freshly verified remote/local execution fingerprint. Reject arbitrary imported remote IDs, externally edited/active/deleted/reparented objects, unsupported status or unknown fields. Do not automatically overwrite remote budget/content or treat external edits as approved.

At activation review AND immediately before reserving/dispatching the final campaign ACTIVE step, enumerate the complete remote campaign hierarchy through supported provider paginated listing: all ad sets attached to the campaign, then every ad attached to every enumerated ad set. Do not restrict discovery to locally known child IDs or assume a successful GET of expected objects proves complete membership. Verify each object's provider account and campaign/ad-set parent chain, then compare exact remote ID membership to the immutable expected snapshot. An unexpected active ad set, an extra paused ad set, an extra ad within a known set, missing child, inaccessible object/page, inconsistent parent, pagination loop, duplicate/inconsistent object, unknown page semantics or incomplete/truncated result blocks activation; record hierarchy_drift or verification_incomplete with safe details.

Enumeration must consume every page until an authoritative end condition; never treat a page-size limit or truncated response as empty/complete. Bound execution to 100 ad sets, 100 ads per set and 500 ads total (the existing product limits), and at most 100 pages per campaign traversal; reaching a bound with any evidence of additional results, continuation, or inability to establish completion is a fail-closed unsupported/incomplete result, not permission to activate the subset. HTTP/runner time budgets may pause or reject preflight but cannot authorize activation from partial enumeration. If complete traversal cannot finish within the bounded pre-dispatch verification window, leave campaign paused and require retry of read-only verification; never continue from a stale partial inventory.

Persist the complete sorted membership inventory/fingerprint and observation time in review evidence. Final dispatch verification must independently enumerate fresh complete membership and match that snapshot exactly before reserving campaign activation. SDK update support alone does not prove list permissions, pagination or completeness; the adapter must implement and contract-test supported campaign/ad-set listing endpoints or block activation for that account/API version.

Check fresh actor launch authority, connected account/credentials, provider configuration/capabilities, Planning/Creative readiness and versions, Billing policy/reservation, objective/audience/destination, campaign-only daily OR lifetime amount/currency/precision/provider limits and full schedule. Activation requires start still future and end later; an elapsed paused draft requires a separately reviewed remote-edit capability (not included), not silently shifted dates. Unknown required prerequisites block activation.

## Snapshot, persistence and APIs

Extend reviews and operations with mandatory kind=create_paused|activate and a schema version; reject cross-kind consumption/replay. Activation review uses independent ID/hash, actor/workspace, <=10-minute expiry, local revision, creation operation ID, exact remote IDs/account/parentage, remote observed fingerprint/statuses/time, target ACTIVE states, budget/schedule/currency and dependency/connection evidence. Paused-creation review/key cannot authorize activation.

Proposed endpoints: POST /campaigns/:id/activation-reviews (launch capability + If-Match); POST /campaigns/:id/activate (activation review ID/hash + request key); existing safe operation GET/reconcile handles kind-specific evidence. Domain-owned UI consumes them; shared file ownership remains unchanged.

Add campaign activation_state=not_requested|submitting|reconciliation_required|accepted|failed_no_effect and accepted_activation_operation_id nullable. Keep creation lifecycle=accepted immutable; do not reopen creation as draft or allow creating a second hierarchy. Composite workspace/campaign/operation FKs apply to activation references. Serialize all creation/activation commands under existing campaign/global lock order. At most one unresolved activation operation and at most one accepted activation operation per campaign, enforced by campaign lock plus partial unique operation index. Existing unique workspace/actor/request-key binding includes operation kind in request hash (not uniqueness), so reusing a creation key for activation conflicts rather than creating a second interpretation.

Confirmation consumes only a valid activation review and durably records a distinct immutable operation/steps. Original activation key replay returns the same operation after authorization. Concurrent/new-key attempts while activation is pending/accepted/uncertain conflict. No resume/reactivate-after-stop feature. No automatic retry/reset endpoint for partial activation.

## Dispatch order and guardrails

Prepare immutable status-only steps, with remote ID/account/parent binding and request hash: every included ad ACTIVE in sorted ID order → every included ad set ACTIVE in sorted ID order → campaign ACTIVE last. No mutation to objective, budget, schedule, creative or targeting is bundled into activation. Campaign-last is a risk-reduction sequence based on hierarchy status, not atomic activation.

Before each step recheck initiating actor authority, account/connection health, lease/fence, dependency/entitlement and fresh provider identity/parent/status/fingerprint. Confirm campaign is still configured PAUSED before any child step and again immediately before the final campaign step; confirm all previously completed intended children remain configured ACTIVE and all required child steps authoritatively succeeded. Any discrepancy stops remaining writes and records reconciliation-required. Recheck exact budget/schedule and future start immediately before final campaign dispatch, together with the fresh complete paginated hierarchy enumeration and exact snapshot-membership comparison specified above. No final campaign request is reserved from a partially enumerated or locally filtered child list. Provider reads/I/O remain outside DB transactions, with locally versioned evidence checked under ordered locks before reserving the next step.

Use the approved PG job/step reservation, global lock ordering, fenced leases, bounded auth runner/CLI, HTTP timeouts, no open DB transaction during I/O and no repeated external writes on DB retry. Persist each step reservation before HTTP. No provider effect is inferred from queue 202 or an HTTP success boolean alone; read back supported configured/effective fields and parentage.

Out-of-band provider changes can race these reads and writes, including an extra provider child added after the final complete hierarchy read and before/after the campaign ACTIVE request. The SDK evidence supplies no compare-and-set or exclusive control. Do not claim campaign-last guarantees no child delivery or no spend if another operator activates the campaign concurrently. Display the need to coordinate provider-side edits; detect observed drift and stop. A post-write read seeing unexpected ACTIVE/drift must report possible delivery/spend, not automatic rollback. If a product requirement demands atomic no-spend-until-final behavior despite other provider actors, that requirement is blocked pending a verified provider enforcement primitive; do not invent one.

## Partial, uncertain and accepted outcomes

A definitive rejection before any possibly sent activation step may yield failed_no_effect. After any child may have changed, preserve submitting/reconciliation_required with exact confirmed/unknown IDs and statuses. Do not automatically pause previously activated children, complete remaining activation, retry the campaign update, or relabel the operation as safely failed.

For timeout/crash/lost response/expired lease, reconcile read-only by exact remote IDs and intended statuses/fingerprint. Absence/PAUSED today does not prove no delayed ACTIVE write can arrive. Retain the existing requirement: retryable no-effect only after effective provider fencing/expiry OR proven all-original-dispatcher quiescence followed by authoritative no-effects. Local fences/lease expiry cannot stop a paused original dispatcher. Without that proof retain indefinite manual-resolution block and no new activation operation.

If the entire intended hierarchy is authoritatively observed configured ACTIVE with matching IDs/parents/fingerprint, record activation accepted and prohibit further activation attempts. Effective delivery can independently be ACTIVE, PENDING_REVIEW, IN_PROCESS, DISAPPROVED, account/billing blocked or unknown. UI says “Activation accepted” plus actual observed delivery status; it does not assert impressions/spend or billing capture. If attribution to this operation is uncertain due to external actor edits, retain that provenance uncertainty even when current configured statuses are known; never claim exactly-once operation execution.

Disconnect/revocation stops future dispatch boundaries and remaining steps; it cannot undo an already reserved request. Warn partial active settings may remain and provider-console review may be needed. No remote stop/pause/cleanup controls are added by this amendment. All provider IDs and history survive disconnect.

## Implementation and verification delta

After independent amendment approval, Luna high extends real Meta adapter with the verified status-only mapping and readback; adds kind-specific schema/repositories/API/UI/runner handling and tests. Fresh Sol medium reviews exact code commits. Migration remains 0008 under root integration, no extra prefix/shared UI expansion. Use official source/version evidence and deterministic injected HTTP transport; no live OAuth, paused creation or activation/spend in verification.

Required tests:
1. Paused create snapshot/key cannot activate; separate exact activation confirmation, expiry/version/dependency invalidation, correct actor/workspace/account/parent and revoked actor.
2. Fresh budget/currency/schedule/provider status/asset/entitlement checks; elapsed start, remote budget/content drift, externally active/deleted/reparented hierarchy and unsupported status reject.
3. Exact deterministic request sequence all ads → all ad sets → campaign last, status-only ACTIVE payload; no campaign request until all prior steps confirmed/read back; no silent extra entity activation.
4. Concurrent activation confirms, request-key kind conflict/replay, accepted activation rejection on new keys, accepted creation still cannot recreate.
5. Crashes before/after each reservation/HTTP/persistence point; partial child activation; final campaign timeout; readback unavailable; stale-worker late responses. No blind retry, automatic rollback or implicit completion.
6. Pause original dispatcher after reservation → recover lease/read PAUSED/absent → resume original ACTIVE HTTP. No reopening or second dispatch; indefinite block until required no-effect/quiescence proof.
7. Complete paginated hierarchy discovery at review and final activation: unexpected active ad set; unexpected paused set; extra ad in a known set; extra child only on a later page; missing/inaccessible child/page; continuation beyond bound; truncated/incomplete page; pagination cycle/duplicate; wrong parent/account. Each blocks final campaign dispatch, including when all expected local objects individually validate. Verify no subset activation after a timeout/runner budget boundary. Provider drift between reads/steps/final dispatch, disconnect and revocation races; true warnings/partial states, no invented cross-provider atomicity.
8. PG multi-connection lock/unique/lease tests on root native PostgreSQL; PGlite only labeled supported constraints. UI separate Create paused campaign vs Activate campaign/review/results; truthful accepted/delivery-unknown states.
9. No capture on mere activation acceptance unless Billing's explicit verified-billable-delivery policy says so; stable reservation/unknown reconciliation integration.
10. No live calls: transport harness fails any real network activation attempt; missing credentials remain configuration-unavailable while adapter contract tests run.

Completion evidence must separate implemented configurable activation + deterministic tests, native DB/UI integration results, live provider verification blocked by credentials, and any unimplemented protocol requirement. Activation is not complete merely because the paused workflow exists.
