# Independent Planning schema integration review — 2026-12-11

Reviewer scope: read-only schema/migration/source inspection. This agent resolved runtime integration previously but did not author the reviewed schemas, migration or snapshot. No source edits, database/native commands, provider requests or browser actions were performed for this review. No independent native execution result is claimed.

## Finding disposition

No concrete blocking defect found in the reviewed canonical30→31 integration. Native populated-upgrade, constraint/concurrency and parity results remain root-owned evidence; source inspection is not a substitute for those results.

## Reviewed artifacts

- `apps/web/drizzle/0044_research_planning_use.sql`
- `apps/web/drizzle/meta/0030_snapshot.json` compared structurally with main's `0029_snapshot.json`
- `apps/web/drizzle/meta/_journal.json`
- `apps/web/src/modules/intelligence/infrastructure/{schema,audience-opportunity-schema}.ts`
- `apps/web/src/modules/planning/infrastructure/{schema,research-use-schema,intelligence-invalidation,campaign-research}.ts`
- Current-main Planning capacity migrations `0036_pilot_planning_campaign_capacity.sql` and `0037_pilot_planning_campaign_recovery.sql`
- Canonical upgrade/fresh-proof tests and current workflow/coordinator receipt logic, read only

## Snapshot and typed-schema comparison

The journal appends `0044_research_planning_use` at index30 (31 total), leaving prior entries intact. Snapshot0030 `prevId` equals snapshot0029 `id`.

A structural comparison found exactly five added tables and no removed tables. Existing-table differences are confined to:

- `intelligence_invalidation_outbox`: three added columns (`event_protocol`, `audience_id`, `opportunity_id`), tenant-event unique index, two composite tenant FKs and protocol/locator/event checks. The old two-value event-type check is replaced by the three-value check, preserving corrected/redacted and adding invalidated. No existing columns/indexes/FKs otherwise change.
- `planning_campaigns`: research epoch and server transaction marker columns plus the nonnegative-epoch check. No other columns/constraints change.

Typed declarations match those additions, including bigint transaction markers, default new-event protocol, tenant-composite source/use/brief/opportunity FKs and partial active-pair/current-selection unique indexes. Current main Pilot capacity/research schema exports remain present.

## Populated upgrade and legacy pending outbox

0044 first adds `event_protocol` with default `legacy` (line84), then changes the default for future rows to `research_use_v1` (line116). It does not rewrite historical event locators, generation, acknowledgment time or original non-UUID receipt ID. Existing ambiguous evidence+insight/no-locator legacy rows remain representable because strict single-locator validation applies only to v1.

The migration backfills every existing brief with an explicit NULL selected-use, epoch0 marker (lines118–120), matching existing campaign epoch0 defaults. Backfill runs before birth/immutability/recheck trigger installation, so it does not falsely assert historical source readiness. New tables are empty before this backfill. There is no manufactured historical research use or receipt.

The read-only canonical upgrade test explicitly seeds evidence-only, insight-only, both, none and acknowledged legacy events; compares pre/post historical rows after removing the three newly added fields; and checks no-link brief markers. This is an appropriate populated-upgrade assertion, but this review does not claim it has run successfully.

## SQL tenant, replay and receipt↔ACK protections

- Use/source/review/event relations carry workspace-composite FKs. The review-to-brief FK also binds campaign; use-source binds exact use version and exact evidence revision. Unique indexes prevent multiple current uses per campaign, duplicate active audience/insight opportunities, and multiple receipts for the same tenant/event/destination.
- Research history cannot be deleted/rebound, source lineage can append only in the use birth transaction, and a retired use cannot become current again. Stale/revoked states and invalidated-generation watermarks are monotonic (0044 lines182–222).
- The server-owned campaign epoch transaction marker requires version+epoch advance and authorizes use birth/retirement in that same transaction. Caller-provided transaction marker changes are rejected.
- Receipt birth reloads the persisted tenant/event, verifies all immutable event binding fields and generation against workspace state, and proves exact retained-use inventory counts and applied stale/revoked state (lines279–327). Redaction requires all matching historical/current uses revoked. Ambiguous legacy events require checked-zero against all retained uses, not just current ones.
- Receipt rows are immutable. ACK updates require the exact receipt ID, tenant/event/destination and applied generation; event/ACK identity then becomes immutable (lines329–367). The deferred receipt trigger requires matching ACK at commit (lines450–459), preventing receipt-only commits. The coordinator separately rechecks purpose capability and reloads/verifies receipt before ACK within the caller transaction. Historical receipt replay does not revalidate against later legitimate use births, which would otherwise rewrite history.

## Early-flush and currentness

Birth transaction IDs are used as persistent membership in the current transaction's freshness set, rather than assuming an initially deferred trigger runs only once. All relevant producer/use/source/review/brief/workspace/outbox writes enqueue the transaction recheck; after `SET CONSTRAINTS ALL IMMEDIATE`, later writes invoke it immediately. Fresh uses are checked for exact audience/insight/opportunity versions, exact citation set, readable latest source revision/provenance and no pending Planning outbox; new reviews must match the campaign's current epoch/selection. Immutable-lineage and no-TRUNCATE triggers cover common ways to avoid a row recheck. Workspace relocation is rejected.

Old committed uses/bindings are deliberately excluded from producer freshness validation, so later legitimate erasure/correction can proceed while invalidation marks retained use history stale/revoked. The reviewed native test cases cover early-flush content erasure, provenance mismatch, TRUNCATE and cross-workspace citation relocation; execution proof remains root-owned.

## Current-main Planning capacity interaction

0044 adds no replacement of the capacity ledger, effect validators, request bindings, recovery functions or original capacity triggers. Ordinary research epoch changes leave archive state/time unchanged. The existing `planning_pilot_require_campaign_effect` short-circuits such non-create/non-archive campaign updates, so linking/detaching research does not demand or fabricate a capacity effect. New campaign insert/archive still reaches the original deferred capacity validation and must retain genuine reservation/allocation/audit/request proof. The existing capacity opening fingerprint includes campaign version, so an updated research campaign naturally appears as a changed current inventory version during recovery rather than masquerading as its original birth state.

Lock acquisition is compatible with the existing shared Identity workspace fence: research helpers/triggers acquire Identity then Intelligence before checking campaign/source facts. Current runtime integration preserves that prefix before Planning receipt mutation. This review found no source-level trigger replacement or new bypass of create/archive capacity requirements.

## Practical limits

The default runtime still leaves genuine retention/readiness unbound. Passing schema checks or synthetic/private adapter workflows must not activate customer sharing. Root must attach actual native migration/populated upgrade/concurrency, typed parity and broader test results before acceptance. This independent review intentionally makes no claim about provider readiness, live browser behavior or native test completion.
