# Market and audience intelligence — product requirements

Status: planner-authored PRD; fresh independent reviewer approved progression to specification with a P2 closure, addressed by INT-11 below (formal review in `reviews/prd-review.md`). The independently authored specification and implementation plan subsequently passed their independent closure reviews. All planning gates are approved; root conditional GO applies within assigned ownership. This is design approval, not implementation completion.

## Authorship and evidence

Author: `/root/sol_planner`, launched by the coordinator with requested model `gpt-6.1-sol` and reasoning effort `medium`; the launch was accepted. Actual backend model identity/settings cannot be independently introspected by this agent. This records requested/accepted routing only.

This document is my independently considered rewrite after reading the actual UI and existing backend. The pre-existing coordinator PRD and technical specification were draft inputs, not my authored outputs. Their old approval does not approve this rewrite. Historical review input informed the redaction and execution requirements below. It has been superseded by the fresh independent report now at `reviews/prd-review.md`; that new approval permits specification authorship, with INT-PRD-01 closed in INT-11 and `reviews/prd-dispositions.md`. The coordinator reports a binding user model correction added to remote `program.md` on 2026-10-25; the checked-out program file predates that correction. I follow the correction conveyed in this task and do not claim I independently fetched the remote revision.

Inspected checkout: `bc2f4426d7b55172766a30c00f1feadcfa938357`. Read `docs/slowlane/program.md`, `domain-brief.md`, `apps/web/AGENTS.md`; `components/fastlane/{brand,strategy,extras,ui,app}.tsx` and `data.ts`; the users API/module, composition root, proxy, Drizzle configuration, package manifest and environment schema. These are source observations; no running UI, database, research provider or credential was verified. Planning modifies only this domain's documentation and does not change branches.

## Product outcome and boundary

A workspace member can maintain the competitors and audience choices already shown in the product, return from another device and see the committed information, and understand whether Radar contains real researched observations. Evidence and insights must remain attributable and removable. A saved competitor website alone is never presented as completed research.

Intelligence owns competitors, audience segments, market/customer source evidence, derived research insights, trend observations, and the provenance and execution state of research. Strategy calls audience segments “avatars”; these are target audiences, distinct from Creative's influencer personas.

Brand owns product/brand facts, including the Brand profile's “Who buys” and “Proof” fields. Planning owns goals, marketing angles, campaign creation, campaign snapshots and Relay orchestration. Intelligence does not silently synchronize these fields or write another domain's records. Publishing, ad launch/spending, purchases and creative generation are outside this domain.

## Source journeys and required experience

| Existing surface | Observed behavior | Required experience |
|---|---|---|
| Brand → Competitors, `/brand/competitors` | Four fixture records; globally stored array; add, click to edit, remove, cancel. Name input required although help says “name or a site”; website optional; edit retains description. | Use persisted workspace records and server IDs. Keep name required and website optional; make help consistent. Add/save commits once; cancel/close does not write; remove archives. Preserve description on edits even though the current modal does not edit it. |
| Radar, `/radar` | “Your competitors 4” and “Add competitor” open a drawer reusing Competitors. Feed always says no Meta ads; no research trigger exists. | Both entrances use the same saved list as Brand; count reflects active records. Replace unconditional empty copy with accurate research/configuration state. Adding a competitor does not start research. Keep existing drawer interaction unless root assigns another UI change. |
| Strategy → avatar count → “Your avatars” | Fixture string array; typing/removing/add writes localStorage immediately; Done only closes/toasts. | Stage an ordered draft. Done saves the entire collection atomically; closing discards unsaved draft. Persisted server IDs survive rename/reorder. Errors retain the draft and offer retry; successful toast follows commit. Empty collection is supported. |
| Strategy → audience → `/strategy/:id/plan` | Four fixed IDs, then positional `avatar-N`; invalid selection falls back to first audience. | Link by stable persisted audience ID. Resolve in the authenticated workspace; unknown/archived IDs show unavailable rather than selecting another audience. Planning captures a versioned audience name snapshot for its historical campaign. |
| Customer evidence, insights, trends | No dedicated editor, importer or research screen found in inspected components. | Provide bounded authenticated persistence and consumer contracts, with manual/provider origin and citations. Do not claim these have an existing end-user UI. A new editor or research activation control requires explicit shared-UI ownership from root. |

The initial state of a new workspace is empty. Do not import fixture names/descriptions or global browser storage into authenticated records. Existing browser values have no trustworthy workspace attribution; any future import is a separate, explicitly confirmed product operation.

## Required behavior

### Access and durable state

**INT-01 — Workspace authority.** Authenticate with existing Clerk and resolve membership server-side for every list, lookup, mutation, status poll and consumer request. Members may read; editors/admins may mutate, subject to Identity's finalized permission mapping. A client workspace name/ID, record ID, pagination cursor or relationship ID never grants access. Foreign-workspace IDs reveal neither content nor existence. Services and background execution enforce the same boundary.

**INT-02 — Persistent shared records.** Committed changes survive reload, a server restart and an independent signed-in client. Brand and Radar reflect the same competitor set. Archived competitors/audiences are absent from active lists but historical references remain interpretable. Archive is distinct from deletion of customer content. Workspace deletion must follow Identity's coordinated purge contract.

**INT-03 — Safe mutation semantics.** Require nonempty trimmed bounded names, bounded optional descriptions/URLs, strict types and payload limits. Active audiences cannot have case-insensitive equivalent names. An active normalized competitor website cannot be duplicated within one workspace; a website is optional and competitor names need not be unique. Reject invalid URLs and unsafe rendered links. Website saving stores a reference and performs no fetch. Exact normalization and bounds belong in the reviewed specification.

Concurrent stale writes return a conflict instead of overwriting a newer edit. The audience drawer is one atomic ordered-set operation: invalid input or a stale version commits none of it. All mutations support an idempotency key bound to the actor, workspace, operation and request body; a retry cannot create a duplicate or repeat an archive/redaction. Reusing a key with different input conflicts. Replays remain redaction-aware and cannot return erased content. Receipts have a documented bounded retention period; optimistic version checks and uniqueness remain protective after expiry.

**INT-04 — Workspace-safe interaction.** Supported views show loading, empty, pending, error/retry and saved states. A failed save preserves edits. On workspace change, clear that workspace's drafts and visible records, cancel or ignore prior responses, and load the new authorized context. Cache keys and invalidation include the canonical workspace ID. Do not retain intelligence content in global localStorage or shared public caches. Preserve the current visual language and keyboard-accessible modal/drawer controls.

### Evidence and honesty

**INT-05 — Attributable claims.** Record source origin (manual/provider), capture time, observation time when known, source reference, provider/version and external ID when available. Unknown observation time stays unknown; capture time is not substituted. Manual content is explicitly user-supplied/unverified. A source URL alone is not verified research. Derived insights require same-workspace evidence citations and a distinguishable derivation origin. Prevent acceptance of malformed/unsupported provider output or claims with redacted sources.

Never manufacture competitor ads, metrics, reach/spend, confidence, customer reviews or trends. A provider-supplied metric/confidence must carry its meaning/provenance; absent values remain absent. No sample adapter, browser research tool or deterministic test fixture is a production research provider.

**INT-06 — Honest Radar states.** Distinguish no competitors, never researched, configuration unavailable, queued/running, failed/interrupted/cancelled, successful zero results, partial results and successful observations. Show source and capture/observation time for observations; distinguish last successful result age from the status of the newest refresh. Old results survive a failed refresh and are marked as previous/stale when applicable. A configuration error cannot appear as a successful empty feed. CRUD remains usable when providers are unavailable.

### Conditional research execution

**INT-07 — Explicit activation.** Page load, polling and competitor save never start a provider request. Activation requires an explicit authorized editor command and a configured real adapter, rights/access, credentials, durable execution runtime, budget/entitlement decision and privacy/redaction support. If any required dependency is absent, report unavailable with a safe reason and do not enqueue work. A Refresh control or Relay command must have assigned ownership before integration. Recurring research is outside this delivery.

**INT-08 — Persisted bounded lifecycle.** Accepted research has a durable job ID, authorized requester, input/evidence versions, scope, provider and state. Support queued → running → succeeded/partial/failed/cancelled with timestamps and safe reasons. Expose unavailable before acceptance, rather than pretending a queued job exists. Complete results and genuine zero-result outcomes commit atomically; partial requires an explicit incomplete outcome. Invalid output fails without replacing the last good batch.

Deduplicate concurrent equivalent active requests and keyed retries. Set finite execution time/response/observation limits and an interrupted-job recovery rule. Cancellation and permission revocation suppress later results; expired/lost execution cannot remain running indefinitely. Late or repeated completions cannot duplicate evidence or revive redacted content. Provider request identifiers, when available, support diagnosis without implying upstream success. No hidden retry may repeat a paid provider action; each job's retry policy must be explicit and bounded. Final limits/runtime mechanics belong in the specification.

### Privacy and redaction

**INT-09 — Minimal safe content.** Credentials remain server-side and absent from responses/logs. Bound evidence payloads and avoid storing customer identities unless required by an approved source contract. Treat provider output as untrusted data; escaped text and safe links only. Never crawl arbitrary user-supplied URLs or private/internal networks. Any future fetching requires a separate hardened policy, including redirects and DNS destinations. Logs contain safe identifiers/codes rather than raw evidence, request bodies or provider errors.

**INT-10 — Redaction is a lifecycle operation.** An authorized explicit redaction removes the evidence payload/text and identifying metadata, derived claim text, content-bearing receipts/job inputs and application caches; retain only minimal content-free audit/tombstone metadata. It also fences/cancels queued and running work that could reproduce the removed material. Archive alone does not promise this erasure. Source retention and backup limits must be documented before live customer evidence activation.

Intelligence owns local erasure and durable invalidation notices. Planning/Relay or another consumer owns removal of any copied claim text/artifacts/caches and must acknowledge it idempotently. Customer evidence sharing is blocked until those consumers accept the propagation contract and fail closed on redaction/invalidation. Expose pending acknowledgements accurately; do not claim universal erasure before confirmation. Non-sensitive audience snapshots may remain for historical campaign interpretation. Already viewed browser memory cannot be recalled; no offline persistence is introduced. Backups follow a separately disclosed root retention policy.

**INT-11 — Changed research inputs.** Capture the competitor/source IDs and versions used when a job is accepted. Before execution and result commit, reject changed, archived or redacted targets/sources with a terminal `inputs_changed` outcome; do not silently switch inputs. An archived competitor cannot receive new research. Previously committed observations remain historical evidence, labelled with their captured target version and stale/superseded status after changes; they are not represented as current-target research. Correcting manual evidence creates a new source revision and invalidates acceptance of claims citing an older revision until explicitly reviewed against current sources. Consumers receive the same invalidation and cannot continue using old accepted customer claims as current. Redaction still removes all revisions and derivative content rather than preserving historical text.

## Acceptance evidence

These are required implementation checks, not checks performed during planning.

| Gate | Evidence needed |
|---|---|
| Tenant and role safety | Workspace A/B read/write/lookup/cursor/source-link attacks; unauthenticated and read-only callers; membership revocation during job execution; no foreign existence disclosure. |
| Persistence and concurrency | Real isolated PostgreSQL: reload/restart and second-client consistency, stale updates, simultaneous writes, audience batch rollback, duplicate websites/names, archive history, repeated and conflicting idempotency keys. |
| Existing UI integration | Brand create/edit/cancel/remove, Radar count/shared drawer, audience draft discard/atomic Done/failed save, stable-ID rename/reorder/archive handoff, empty workspace, switch while requests are pending. |
| Research mechanics | Test-only adapters verify unavailable, real-shaped zero/partial/success/failure, invalid output, timeout/interruption, cancellation, active-request deduplication, permission revocation, target edit/archive and source correction before claim/commit, and late completion suppression. These tests do not certify a live integration. |
| Provenance and erasure | Same-workspace citations, unknown timestamps, manual labels, no invented values, source correction invalidating prior accepted claims and notifying consumers, historical observations labelled stale, source/derived/receipt/cache erasure, downstream pending/acknowledged states, no resurrection by late job or idempotency replay. |
| Live research | Separately verify the selected real adapter, authorized access, configuration, durable runner and a genuine sourced result/zero result. Remains blocked without those prerequisites. |

Baseline acceptance means persistent competitor/audience journeys, workspace safety, manual evidence/insight contracts, honest Radar unavailability and verified integration. It is not evidence that automated Meta research, review analysis or trend discovery works. Record each criterion as passed, failed or blocked with evidence; CRUD alone cannot satisfy this domain.

## Dependencies, blockers and release gates

| Owner | Required agreement / current limit |
|---|---|
| Identity/root | Authenticated actor/workspace/role contract, shared DB/transactions, consistent errors/validation, frontend workspace context and authenticated fetch/cache handling. Existing users module is not a workspace foundation; do not copy its module-local database/auth assumptions. |
| Root integration | Explicit assignment for shared `brand.tsx`, `strategy.tsx`, `extras.tsx` and any global client files; serialized Drizzle registration/journal integration using intelligence migration prefix **0004**. No such code assignment is implied by this PRD. |
| Planning | Stable audience ID resolution and version/name snapshots; archived IDs rejected for new plans. Durable redaction acknowledgement before customer claims can be copied into campaigns/Relay. |
| Brand | Read-only versioned brand context only if future research requires it; no cross-domain table writes or implicit Who buys/Proof synchronization. |
| Research/runtime/billing | Provider selection, credential names/configuration, legal access/rights, durable execution owner, finite runtime limits and any paid research budget/entitlement contract remain unspecified. Do not spend creative credits by assumption. |
| Verification | This cloud checkout has no verified isolated database; the coordinator's Mac PostgreSQL is inaccessible here. Verify a disposable authorized database before any migration; never use production. No provider/browser/database verification occurred in this planning task. |

Keep the modular monolith and existing Next.js App Router, Clerk, PostgreSQL/Neon and Drizzle stack. Implementation must re-read current integration contracts and the installed Next.js guide required by `apps/web/AGENTS.md` before coding. Domain code/API ownership is `apps/web/src/modules/intelligence/` and `apps/web/src/app/api/intelligence/`; shared-file changes require assignment.

Sequential gates: this authored PRD → new independent requested GPT-6.1 Sol medium PRD review/dispositions → planner-authored technical specification → independent requested Sol medium specification review/dispositions → planner-authored implementation plan → NEW independent plan review → root conditional GO already conveyed after all planning reviews pass. Only after GO may requested GPT-6 Luna high implement; independent requested Sol medium code review and meaningful DB/UI verification follow. Record requested/accepted model routing and any limitation honestly. No branch switching, production migration, deployment or external paid/public effects are authorized here.
