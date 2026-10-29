# Capacity opening/effect schema and type field contract

29 October 2026. **DOC ONLY: proposed finite amendment, not source GO or DDL/native authority.** Complements PLAN PASS `9f942c230364fe818afc62c53d0a3601114487d2` (document SHA256 `b434c1ca4f3d17302a040d8835bd0368f098e42092b6a3debc1e420d0697a8cd`). Inspected actual B1 candidate `297738bfff45197c6104cf1d87ec02d2f964d08f`: existing policies/grants/actor_slots/usage/reservations/reservation_lines/settlement_evidence and opaque enrollment lock remain the base. This document freezes the **new authorable fields/types/constraints**, subject to independent field review and Root allocation. It does not accept B1 or alter fixed A policy/hash/arithmetic, canonical0000–0012, Publishing0013 or any0014 reservation. Supplier purchasing remains deferred.

## Shared finite definitions

All new UUIDs are actual persisted local row IDs, never provider receipts. All timestamps are `timestamptz`; all quantity columns are `bigint` with `0<=q<=9000000000000000`, and checked sums must stay in that same bound. SHA256 fields are `varchar(64)` lowercase hex CHECK; version/generation/sequence counters are positive bigint bounded to9000000000000000. JSON provenance is strict server-schema validated and at most32768 UTF-8 bytes; no token, ciphertext, provider response body, private competitor text or URL credentials. Types/SQL use existing workspace/user UUIDs. All new FK deletes are RESTRICT; no cleanup cascade removes provenance.

Closed capacity tuple registry (SQL CHECK and TypeScript union agree):

| meter | producer | resource_kind |
| --- | --- | --- |
| `intelligence.competitors` | `intelligence` | `competitor` |
| `planning.campaigns` | `planning` | `planning_campaign` |
| `advertising.campaigns` | `advertising` | `advertising_campaign` |
| `publishing.connections` | `publishing` | `publishing_connection` |
| `storage.bytes` | `creative` | `creative_media` |

`resource_id` is UUID. Publishing's canonical logical connection UUID is OAuth `reservation_key`/eventual account ID. Known Creative allocations require actual media/output UUID and immutable object binding; a job/effect with no proven logical media UUID remains an unresolved inventory entry, not a fabricated allocation. Only Intelligence's owner verifier is initially registered. A table row or verified inventory does not enable another mutation registry. Existing lifetime meters stay in fixed A; no new lifetime or Provisioning meter is added.

## Existing B1 row changes (only the private pilot schema/model)

1. `billing_pilot_policies`: add UNIQUE `(policy_version,policy_hash)`. `billing_pilot_grants` adds matching composite FK `(policy_version,policy_hash)` and UNIQUE `(id,workspace_id,policy_version,policy_hash)`; original grant/issuer/slot immutable semantics stay. No financial row changes.
2. `billing_pilot_usage`: add UNIQUE `(grant_id,workspace_id,meter)`; retain PK `(grant_id,meter)` and grant tenant FK. `used`/`held` become nullable **only for unavailable capacity totals**; add `totals_state varchar(16)` (`verified|unavailable`), `known_used_lower_bound bigint NOT NULL`, `known_held_lower_bound bigint NOT NULL`, `unavailable_reason varchar(64) NULL`, `opening_header_id uuid NULL`, `opening_meter_sequence bigint NULL`. Lifetime rows require `verified`, nonnull quantities, null opening pointer and current fixed-A `used+held<=limit`. Capacity rows require nonnull opening pointer/sequence, matching current opening meter tuple and the closed capacity registry. Verified totals require used/held nonnull, lowerbounds equal them, null reason and bounded total; **no capacity total<=limit CHECK**. Unavailable requires used/held NULL, nonempty closed reason and finite confirmed lower bounds; never persist guessed complete zeros. `meter_kind`/`meter_limit` remain exact fixed-policy values validated in repository and a closed SQL meter/kind/limit CHECK. Versioned projections may change only under the guarded producer protocol below.
3. `billing_pilot_reservations` adds UNIQUE `(id,workspace_id,grant_id)`; `reservation_lines` adds UNIQUE `(reservation_id,workspace_id,meter)`. These provide real existing targets for tenant/backing FKs. Preserve actual297 approved_growth/conservation/producer-version fields and existing settlement semantics. No opening baseline is inserted as a fake reservation. The new capacity generations reference real reservation lines or real opening entries exclusively.

## Seven exact new table definitions

The following are table/field specifications, **not executable SQL**. Constraint/trigger names use their table prefix plus the described `_pk`, `_tenant_fk`, `_unique`, `_check` suffix. Primary/unique/FK column tuples below are exact; no ORM-only inferred reference.

### 1. `billing_pilot_opening_headers` / `billingPilotOpeningHeaders`

Fields: `id uuid PK`, `grant_id uuid NOT NULL`, `workspace_id uuid NOT NULL`, `policy_version varchar(80) NOT NULL`, `policy_hash sha256 NOT NULL`, `sequence bigint NOT NULL`, `predecessor_id uuid NULL`, `cutover_at timestamptz NOT NULL`, `captured_at timestamptz NOT NULL`, `issuer_actor_id uuid NOT NULL REFERENCES users(id)`, `source_kind varchar(24) NOT NULL` (`initial_enrollment|reconciliation`), `collector_version varchar(80) NOT NULL`, `collector_source_hash sha256 NOT NULL`, `inventory_hash sha256 NOT NULL`, `provenance jsonb NOT NULL`, `audit_id uuid NOT NULL REFERENCES identity_audit_events(id)`.

UNIQUE `(grant_id,sequence)`, `(id,workspace_id,grant_id)`, `(id,workspace_id,grant_id,sequence)`, `(audit_id)`. Composite FK `(grant_id,workspace_id,policy_version,policy_hash)`→grants tuple above. Self-FK `(predecessor_id,workspace_id,grant_id)`→`(id,workspace_id,grant_id)`. Initial requires sequence1, predecessorNULL, source_kind initial_enrollment; successor requires sequence>1, predecessorNOTNULL, source_kind reconciliation. `captured_at>=cutover_at`. Guarded INSERT locks the already-owned grant, verifies predecessor sequence=sequence−1 and actual latest header, same original cutover/policy, actual issuer/current owner and exact header audit scope/action/target. No two successors can fork; unique grant/sequence plus this predecessor check rejects conflicting chains. Immutable after insert; no UPDATE/DELETE/TRUNCATE.

Header cutover is the original grant's effective boundary and stays unchanged in every successor. Later reconciliation appends a new header and complete five-meter snapshots; it does not regrant, reset lifetime usage or erase an unavailable predecessor. Header audit uses registered `billing.pilot.opening_recorded`, target `pilot_grant`, targetId grant UUID, safe metadata `{sequence,opening_id}` using the existing integer and UUID audit rules; opening_id is this actual header UUID. Inventory hash stays in the header, not an unsupported arbitrary-string audit field. Audit ID is an actual returned insert UUID on the same transaction.

### 2. `billing_pilot_opening_meter_snapshots` / `billingPilotOpeningMeterSnapshots`

Fields: `header_id uuid NOT NULL`, `workspace_id uuid NOT NULL`, `grant_id uuid NOT NULL`, `header_sequence bigint NOT NULL`, `meter varchar(80) NOT NULL`, `totals_state varchar(16) NOT NULL`, `used bigint NULL`, `held bigint NULL`, `known_used_lower_bound bigint NOT NULL`, `known_held_lower_bound bigint NOT NULL`, `reason varchar(64) NULL`, `entry_count integer NOT NULL` (0…10000), `entry_hash sha256 NOT NULL`, `collector_version varchar(80) NOT NULL`, `source_summary_hash sha256 NOT NULL`.

PK `(header_id,meter)`; UNIQUE `(header_id,workspace_id,grant_id,meter,header_sequence)`. Composite header FK `(header_id,workspace_id,grant_id,header_sequence)`→headers exact tuple. Capacity meter CHECK only; quantity/null/reason rules match usage above. Closed reasons: `missing_source_binding|ambiguous_backing|missing_measurement|unconfirmed_deletion|legacy_quota_mismatch|inventory_limit_exceeded|reconciliation_required|missing_baseline`. At transaction end a DEFERRABLE constraint trigger requires exactly the five closed capacity meters per header, actual entry counts/hashes and verified sum equality; unavailable lowerbounds may include only confirmed entries. Snapshot completeness never sets runtime mutationBindingReady. Immutable UPDATE/DELETE/TRUNCATE guards.

`usage(opening_header_id,workspace_id,grant_id,meter,opening_meter_sequence)` has a DEFERRABLE composite FK to the snapshot tuple. Updating a usage current-header pointer requires grant lock, immediate latest accepted successor sequence, same meter/policy/cutover and no concurrent lost projection update. Source review must pin exact row version/CAS and current all-allocation totals, not copy an old immutable opening total over subsequent operations.

### 3. `billing_pilot_opening_entries` / `billingPilotOpeningEntries`

Fields: `header_id uuid`, `workspace_id uuid`, `grant_id uuid`, `meter varchar(80)`, `entry_ordinal integer` (0…9999), `source_kind varchar(32)`, `source_id uuid`, `source_fingerprint sha256`, `resource_kind varchar(32) NULL`, `resource_id uuid NULL`, `classification varchar(16)` (`used|held|released|unresolved`), `quantity bigint NULL`, `known_lower_bound bigint NOT NULL`, `source_version varchar(128) NOT NULL`, `backing_hash sha256 NOT NULL`; all except explicitly nullable fields NOTNULL. `source_kind` closed to `intelligence_competitor|planning_campaign|advertising_campaign|publishing_account|publishing_oauth_flow|creative_media|creative_media_effect|creative_job`.

PK `(header_id,meter,entry_ordinal)`; UNIQUE `(header_id,meter,source_kind,source_id)`; UNIQUE `(header_id,workspace_id,grant_id,meter,entry_ordinal)`. FK `(header_id,workspace_id,grant_id,meter)`→a corresponding UNIQUE `(header_id,workspace_id,grant_id,meter)` added on snapshots. Used/held/released classifications require actual resource tuple, nonnull bounded quantity and matching lowerbound; unresolved has quantityNULL, bounded confirmed lowerbound, and resource tuple bothNULL or both nonnull. Source-kind→meter and resource tuple CHECKs match the closed registry; no source masquerades as another meter.

Provider object IDs/tokens do not enter source_id: it is the actual local source row UUID. `source_version` is a source-declared stable actual version/fingerprint, **not** a guessed numeric Publishing revision. Proof hash includes exact canonicalized source row state/version/backing. Snapshot finalization deduplicates actual source rows into canonical resource allocation identities: completed flow+account or job+media are not both charged. Its transaction-end validator rejects overlapping counted logical identities unless one is explicitly a released/noncounted observation; no two independently counted used/held entries for the same logical generation. Entries remain immutable; guard UPDATE/DELETE/TRUNCATE.

### 4. `billing_pilot_resource_allocations` / `billingPilotResourceAllocations`

Fields: `id uuid PK`, `workspace_id uuid NOTNULL`, `grant_id uuid NOTNULL`, `meter varchar(80) NOTNULL`, `producer varchar(24) NOTNULL`, `resource_kind varchar(32) NOTNULL`, `resource_id uuid NOTNULL`, `current_generation bigint NOTNULL`, `row_version bigint NOTNULL`, `created_at timestamptz NOTNULL`. UNIQUE `(workspace_id,grant_id,meter,producer,resource_kind,resource_id)`, `(id,workspace_id,grant_id,meter)`. Composite grant FK; closed resource tuple CHECK. `row_version>=1`.

Stable identity never changes or deletes. Only current_generation/row_version may advance under the guarded CAS. A DEFERRABLE FK `(id,current_generation,workspace_id,grant_id,meter)` references generation tuple below; the initial resource and generation insert commit together. Generation advance requires exactly old+1, old generation released, actual new reservation/backing, current authority and capacity admission; no slot refill from a different request key. Resource UUID alone or unrelated resource version cannot change generation. TRUNCATE/DELETE forbidden; immutable columns guarded against UPDATE.

### 5. `billing_pilot_allocation_generations` / `billingPilotAllocationGenerations`

Fields: `allocation_id uuid`, `generation bigint`, `workspace_id uuid`, `grant_id uuid`, `meter varchar(80)`, `backing varchar(24)` (`opening_capacity|pilot_reservation`), `opening_header_id uuid NULL`, `opening_entry_ordinal integer NULL`, `reservation_id uuid NULL`, `birth_operation_id uuid NOTNULL`, `state varchar(16)` (`held|used|released`), `quantity bigint NOTNULL`, `current_effect_id uuid NULL`, `row_version bigint NOTNULL`, `created_at timestamptz NOTNULL`. All other fields NOTNULL; quantity>0. PK `(allocation_id,generation)`; UNIQUE `(allocation_id,generation,workspace_id,grant_id,meter)`; FK allocation tuple→resource allocations. Opening FK `(opening_header_id,workspace_id,grant_id,meter,opening_entry_ordinal)`→entries exact tuple. Reservation FK `(reservation_id,workspace_id,grant_id)`→reservations and `(reservation_id,workspace_id,meter)`→reservation_lines.

Backing XOR CHECK: opening_capacity requires header/ordinal nonnull and reservationNULL; pilot_reservation requires reservationNOTNULL and both opening fieldsNULL. Unique `(opening_header_id,meter,opening_entry_ordinal)` for nonnull opening backings and unique `(reservation_id,meter)` for nonnull new backings prevent source reuse. Insertion guard verifies opening entry actual logical resource/state/quantity and header policy/cutover or actual reservation line's producer/resource/meter/quantity; no fabricated legacy reservation. Opening used/held generation may initialize from actual baseline, opening released/noncounted entries do not create fresh usable capacity. Normal new generation initializes held and matches real reservation.

`birth_operation_id` has an exact backing-derived equality rule, not another generated UUID: pilot_reservation backing requires equality to that actual reservation row's `operation_id`; opening_capacity requires equality to that actual `opening_headers.id`. The latter identifies a **local opening-capture operation**, whose existing actual header audit ID and metadata.opening_id prove the same header identity; it is never a historical resource-create/provider operation. Insertion trigger reloads and enforces this equality plus tenant/grant/resource/quantity bindings. First opening generation initializes `state` to the exact opening entry's used/held classification, `current_effect_id=NULL`, `row_version=1`; that immutable opening entry/header/audit is its initial proof. Later state transition requires a new actual matching capacity effect. First new reservation generation initializes held/current_effectNULL/row_version1 and binds the actual reservation operation. No source may invent a historical effect or reservation to fill these fields.

Origin/backing/quantity identity is immutable. A verified measured byte growth, if later bound, must use a separately reviewed allocation-growth effect that accounts actual approved growth; **first count-capacity binding fixes quantity1 and forbids growth**. Current state/effect/row_version is a guarded projection of immutable effects. Permit held→used/released, used→released, or exact replay only; released never reopens. Current effect FK `(current_effect_id,allocation_id,generation,workspace_id,grant_id,meter)`→effect tuple below is DEFERRABLE. A state change requires an already inserted exact matching effect and row_version+1; no UPDATE/DELETE/TRUNCATE erases provenance. A restore creates generation+1, never rewrites an old generation.

### 6. `billing_pilot_capacity_effects` / `billingPilotCapacityEffects`

Fields: `id uuid PK`, `workspace_id uuid`, `grant_id uuid`, `allocation_id uuid`, `generation bigint`, `meter varchar(80)`, `producer varchar(24)`, `operation_id uuid`, `actor_id uuid REFERENCES users(id)`, `domain_operation varchar(64)`, `request_key varchar(128)`, `request_digest varchar(128)`, `intent_hash sha256`, `effect varchar(16)` (`create|archive|restore`), `previous_resource_version bigint NULL`, `current_resource_version bigint`, `before_state varchar(16)`, `after_state varchar(16)`, `units bigint` (first owner count binding=1), `audit_id uuid REFERENCES identity_audit_events(id)`, `evidence_revision varchar(128)`, `result_hash sha256`, `created_at timestamptz`; all except previous_version NOTNULL. Closed initial owner tuples only: competitor/Intelligence, Planning campaign, Advertising campaign; no storage/social owner success proof is enabled by this table.

UNIQUE `(id,allocation_id,generation,workspace_id,grant_id,meter)`, `(id,allocation_id,generation,workspace_id,grant_id)`, `(audit_id)`; UNIQUE `(workspace_id,producer,operation_id)`; UNIQUE `(allocation_id,generation,effect)`; composite generation FK. Versions positive, previous NULL only for actual create; archive/restore current>previous. State/effect checks: create/restore held→used; archive used→released. Audit/proof validation trigger reloads exact actor/workspace/action/target and actual resource/version/current allocation/backing, then checks canonical result hash includes the complete proof (grant/allocation/generation/reservation or opening entry/operation/request/audit/state/version). Domain operation is closed to the registered create/archive/restore names; no arbitrary action can spend/free capacity. No newest-audit lookup. Immutable UPDATE/DELETE/TRUNCATE guards. No provider-success or worker-cleanup effect type is added here; those remain separate reviewed binding work.

### 7. `billing_pilot_capacity_request_bindings` / `billingPilotCapacityRequestBindings`

Fields: `id uuid NOTNULL UNIQUE`, `workspace_id uuid`, `actor_id uuid REFERENCES users(id)`, `domain_operation varchar(64)`, `request_key varchar(128)`, `request_digest varchar(128) NULL`, `state varchar(16)` (`committed|scrubbed`), `grant_id uuid`, `allocation_id uuid NULL`, `generation bigint NULL`, `resource_id uuid NULL`, `operation_id uuid NULL`, `effect_id uuid NULL`, `audit_id uuid NOTNULL REFERENCES identity_audit_events(id)`, `scrub_audit_id uuid NULL REFERENCES identity_audit_events(id)`, `created_at timestamptz NOTNULL`, `scrubbed_at timestamptz NULL`; all otherwise NOTNULL. PK `(workspace_id,actor_id,domain_operation,request_key)`; UNIQUE `(audit_id)`, `(scrub_audit_id)`; grant tenant FK. Committed requires digest/allocation/generation/resource/operation/effect nonnull, scrub fieldsNULL. Scrubbed row requires scrubbed_at; a newly blocked already-scrubbed legacy request may have result fieldsNULL, never invented resource IDs. Bounded request key16…128 printable ASCII, digest actual registered domain HMAC representation, closed domain-operation CHECK.

For committed proof, composite FK `(effect_id,allocation_id,generation,workspace_id,grant_id)` references matching UNIQUE on effects, and INSERT trigger checks actual effect's actor/domain operation/key/digest/resource/operation/audit equality. Effect inserted first, mapping second in same transaction; DEFERRABLE end-of-transaction constraint trigger requires every new owner effect have its exact committed mapping (no orphan effect). This avoids circular immediate FKs. A new scrubbed legacy-key tombstone requires actual owner-authorized `billing.pilot.request_blocked` audit (target `pilot_request`, targetId this binding UUID) and matching actual scrubbed domain receipt; it enables no resource/meter mutation.

After insertion, immutable identity/result/digest fields cannot change; the only mutation permitted is committed→scrubbed with a new actual authorized `billing.pilot.request_scrubbed` audit/time (target `pilot_request`, targetId binding UUID), preserving original immutable mapping. No delete/expiry/key recycling or TRUNCATE. A prior scrubbed row always fails closed before any UUID/hold/domain create; matching committed mapping replays actual retained state, changed digest conflicts. Marking scrubbed cannot create a grant or clear its allocation. This is minimal hashed/nonprivate provenance, not retention of private request text.

## Audit tenant linkage, immutable chain and SQL behavior enforcement

Actual `identity_audit_events` has PK(id), not UNIQUE(workspace_id,id). **Do not invent a tenant FK target or alter Identity schema.** Every new audit reference uses real FK(id) RESTRICT plus a trigger validating exact workspace/actor/action/target from that row. Domain audit IDs must come from actual `appendAuditReturningId`; it is not a client-supplied authorized receipt. Header/effect/request-block/scrub validation checks closed action/target/metadata schemas registered inside the existing pilot module; no shared audit registry rewrite.

All seven tables have BEFORE TRUNCATE FOR EACH STATEMENT rejection. Immutable tables headers/snapshots/entries/effects reject every UPDATE/DELETE. Resource identity/generation/request-binding projections use explicit allowlisted transition triggers described above and reject DELETE; defaults do not make updates authorized. Extend the existing pilot policy/actor-slot/settlement-evidence immutable guards to reject TRUNCATE, and grants to reject TRUNCATE as well; no broad auth/security claim about superusers/trigger disabling is made. The application never disables constraints/triggers or uses TRUNCATE for fixtures. Exact trigger definitions, enabled state, functions, constraint validation/deferrability and negative behavior must be independently inspected on the fresh TEST fixture.

Successors append new opening snapshots/entries after exact inventory under grant→all affected meter locks; old unavailable headers remain immutable. A successor may make unknown totals complete only with actual reconciled entries and allocation/effect history, not new zero counters. Advance usage header/version CAS atomically with reconciliation. Later capacity releases while aggregate unavailable append real exact allocation effects but keep unknown totals NULL; only confirmed lowerbound components are adjusted where proof supports them. Existing grant without immutable baseline is unavailable; it does not get a reconstructed fake sequence1 or second grant.

## Exact type/port changes and two helper paths

`PilotCapacityMeter` and `PilotCapacityResourceKind` match the registry above. Replace `PilotMeterSnapshot` in the existing `pilot-ports.ts` with a discriminated read model:

```ts
type PilotTotals =
  | { state:"verified"; used:string; held:string;
      knownUsedLowerBound:string; knownHeldLowerBound:string }
  | { state:"unavailable"; used:null; held:null;
      knownUsedLowerBound:string; knownHeldLowerBound:string; reason:PilotOpeningReason };
type PilotMeterSnapshot = {
  limit:string; kind:"lifetime"|"capacity"; totals:PilotTotals;
  openingHeaderId:string|null; openingSequence:string|null;
  mutationBindingReady:boolean; overLimit:boolean|null; remaining:string|null;
};
type PilotOwnerCapacityCommand = {
  allocationId:string; lifecycleGeneration:string; resourceId:string;
  expectedResourceVersion:number; domainOperation:PilotOwnerDomainOperation;
  requestKey:string;
};
```

Lifetime totals are always verified and opening pointersNULL; capacity follows complete/unavailable semantics above. Source runtime computes mutationBindingReady from the **actually registered complete path binding**, not persisted user data, active grant alone or snapshot presence. Only Intelligence first; `remaining=max(0,limit-used-held)` and overLimit apply only verified totals. No removed top-level used/held convenience property may turn unavailable into0; all actual summary callers/tests must adapt in their allocated source regions. `PilotDecision`/`PilotReadSummary` keep existing policy/provisioning discriminants. Generation values serialize as validated decimal strings; resource versions use the actual positive bounded domain number.

`PilotOwnerCapacityProof` freezes the previous9f OwnerCapacityProof fields plus actual `allocationId,lifecycleGeneration,grantId,reservationId|null,openingManifestId|null,openingEntryOrdinal|null,backing`. It includes actual audit ID, domain request digest/key/operation, current+previous resource versions, fixed units"1", lifecycle effect and canonical result hash. Opening backing requires manifest+entry and no reservation; new backing requires actual reservation and no opening entry. `PilotOwnerCapacityVerifier.verifyCurrentResourceInTransaction(tx,currentContext,command)` returns this proof after actual locked row queries. `PilotOwnerCapacityRegistry` is a partial closed map keyed by existing `PilotOwnerCapacityMeter`; missing means unavailable, never fallback. This owner registry is separate from unchanged worker `PilotProducerEvidenceRegistry`.

**Numeric type precedence:** `PilotOwnerCapacityProof.lifecycleGeneration` is a validated positive canonical decimal **string**, overriding9f's earlier `number` prototype. The same string representation applies to generation/sequence fields in allocation/read/collector contracts and commands. Actual domain resource versions remain bounded positive numbers as specified above; no lossy Number conversion of database bigint generations is allowed.

### Exact read-only opening collector exports

The following types live in the already allocated `modules/billing/application/pilot-ports.ts`; no additional schema/source/helper path is introduced by this clarification. They are the frozen export contract for the five new read-only adapter files in9f. All quantities/sequence fields are canonical decimal strings bounded as above; SHA256/UUID/time encodings are strictly validated. Every collector result is inventory-only. Registry composition separately computes mutationBindingReady from actual full mutation bindings; collectors cannot supply or elevate it.

```ts
type PilotOpeningCollectorId = "intelligence.competitors.v1" | "planning.campaigns.v1"
  | "advertising.campaigns.v1" | "publishing.connections.v1" | "creative.storage.v1";
type PilotOpeningSourceKind = "intelligence_competitor" | "planning_campaign"
  | "advertising_campaign" | "publishing_account" | "publishing_oauth_flow"
  | "creative_media" | "creative_media_effect" | "creative_job";
type PilotOpeningResource = { kind:PilotCapacityResourceKind; id:string };
type PilotOpeningEntryBase = {
  ordinal:number; sourceKind:PilotOpeningSourceKind; sourceId:string;
  sourceFingerprint:string; sourceVersion:string; backingHash:string;
};
type PilotOpeningEntry = PilotOpeningEntryBase & (
  | { classification:"used"|"held"|"released"; resource:PilotOpeningResource;
      quantity:string; knownLowerBound:string }
  | { classification:"unresolved"; resource:PilotOpeningResource|null;
      quantity:null; knownLowerBound:string }
);
// Symbol brand is module-private, issued only after actual workspace/grant/meter locks.
type PilotOpeningScanPermit = Readonly<{
  /* private opaque brand, bound to this exact AppTx object and scanRunId */
  protocol:"mvp-opening-v1"; scanRunId:string; workspaceId:string; grantId:string;
  headerId:string; headerSequence:string; cutoverAt:string; policyHash:string;
  collectorId:PilotOpeningCollectorId; collectorSourceHash:string;
  meter:PilotCapacityMeter; pageSize:200; maximumEntries:10000;
}>;
type PilotOpeningCursor = string & { readonly __openingCursor:unique symbol };
type PilotOpeningCursorState = Readonly<{
  protocol:"mvp-opening-cursor-v1"; scanRunId:string; workspaceId:string;
  grantId:string; headerId:string; meter:PilotCapacityMeter;
  collectorId:PilotOpeningCollectorId; collectorSourceHash:string;
  sourceStage:PilotOpeningSourceKind; lastSourceId:string; emitted:number;
}>;
type PilotOpeningPage = Readonly<{
  entries:readonly PilotOpeningEntry[]; nextCursor:PilotOpeningCursor|null;
}>;
type PilotOpeningMeterResult = Readonly<{
  protocol:"mvp-opening-v1"; inventoryOnly:true;
  scanRunId:string; headerId:string; workspaceId:string; grantId:string;
  meter:PilotCapacityMeter; collectorId:PilotOpeningCollectorId;
  collectorSourceHash:string; cutoverAt:string;
  totals:PilotTotals; entries:readonly PilotOpeningEntry[];
  entryCount:number; entryHash:string; sourceSummaryHash:string;
}>;
interface PilotOpeningCollector {
  readonly id:PilotOpeningCollectorId; readonly meter:PilotCapacityMeter;
  readPageInTransaction(tx:AppTx, permit:PilotOpeningScanPermit,
    cursor:PilotOpeningCursor|null):Promise<PilotOpeningPage>;
  collectInTransaction(tx:AppTx, permit:PilotOpeningScanPermit)
    :Promise<PilotOpeningMeterResult>;
}
type PilotOpeningCollectorRegistry = Readonly<Record<PilotCapacityMeter,PilotOpeningCollector>>;
```

Each collector's ID/meter/source-stage tuple is closed by the registry: competitor→Intelligence source; Planning/Advertising→respective campaign source; Publishing→account then OAuth-flow sources; Creative→media then media-effect then job sources. Page order is source-stage ordinal then **actual UUID source_id**, so no timestamp precision is discarded. A source with multiple relevant facts emits one source entry binding its complete reviewed state; collector deduplicates logical allocation quantities across sources before the final sums. `ordinal` is the continuous0-based position in that full stage/UUID stream and may not restart per page. Full `entries` are the concatenation of returned pages, with exact count/hash and strict source/resource tuple validation; return at most10,000 entries and200 per page, never a silent partial verified total. Discovering the10,001st entry returns unavailable/inventory_limit_exceeded with actual confirmed lowerbounds and a truthful finite entry prefix, not complete totals.

Cursor is an internal opaque scope-bound encoding of the exact cursor state, never a browser API cursor or authority token. The existing B1 runtime/repository owns a module-private per-scan seal/registry bound to the exact AppTx/permit; adapters use its validated cursor helper within their own file or existing producer-owned file, no new general framework path. Reject changed scan/tenant/grant/header/meter/collector hash/stage, unknown fields, invalid UUID/offset and a cursor outside the same live permit/transaction. A cursor does not survive transaction closure or permit reuse. No external secret/configuration, unsigned caller-supplied resume token or cross-transaction scanner resume is added. Source author must prove the seal/permit implementation under the existing allowlist; if an extra file is necessary, return a narrow amendment before editing it.

`collectInTransaction` starts at null, reads its own pages sequentially within the common remaining deadline, validates every returned page/source fingerprint/quantity and assembles/hashes the exact bounded result. It performs actual read-only SQL and no network, resource/quota/audit write, provider credential load or readiness mutation. All actual source facts come from those scoped locked-epoch reads; neither method accepts an input count/quantity/result hash to bless. The central opening writer independently revalidates result scope/policy/collector hash, canonical entryHash/sourceSummaryHash and source-stage coverage before persisting immutable header/snapshot/entries and updating usage. A changed source epoch, missing stage, timeout, partial scan or unknown backing yields unavailable, with used/heldNULL and only confirmed lowerbounds. Passing snapshots cannot make a mutation registry ready or authorize external dispatch.

For create, an internal server-only `prepareOwnerCapacityInTransaction(tx,current,{domainOperation,requestKey,canonicalIntent})` performs permanent request lookup before UUID generation/reserve and returns a replay/conflict or module-issued same-AppTx prepared handle. The handle binds generated resource/allocation/generation/operation/reservation IDs; it is not an HTTP request DTO or user-selected units. `commitPilotOwnerCapacityInTransaction` / `releasePilotOwnerCapacityInTransaction` take the new command and resolve actual backing; they can release opening allocations without a fake reservationId. The actual domain owner writes resource/audit/receipt first, then invokes the registered read-only proof verifier before quota/effect commit in the same AppTx. Typed registry returns no success until that actual binding exists. No worker service token is invented for synchronous owner commands.

Add exactly NEW `modules/billing/application/pilot-baseline-accounting.ts` and `pilot-baseline-accounting.test.ts` for capacity-only verified nonincreasing-overcap transition rules accepted in9f:12→11 release, original held→used at total12, exact replay; reject12→13 and all over-cap restore/growth/zero-net new-resource swaps. Fixed A files/policy/hash stay unchanged. These are the only two new B1 application helper paths; schema/model/repository/runtime/service/ports and their existing tests remain inside the current writer's explicitly reviewed eleven-path ownership. Root must accept the precise existing regions and any required caller/test signature adjustments before source GO, serialize current writer changes and freeze the new source hashes after independent SOURCE PASS. Read-only adapter allocation is separate and can use this pinned export contract without editing producer-owned paths.

## Field-level review acceptance

Require model/SQL exact tuple parity, no missing unique FK targets, backing XOR and source dedupe, real same-tenant audit validation, closed kinds/operations, request-before-UUID proof, immutable predecessor chain, totals-nullability distinction, resource version versus lifecycle generation tests, guarded projections and forbidden TRUNCATE/DELETE behavior. Deferred validation must be exercised at COMMIT in a bounded negative transaction; unsupported ORM deferrability is recorded and SQL remains authoritative. Existing grant replay never fills missing evidence withzero. Scope remains first owner competitor capacity plus informational scans; no social/storage/provider/campaign mutation success is inferred.

Independent field PLAN PASS and Root source allocation precede source edits; actual DDL/model hashes and the separately reviewed fresh TEST-fixture authority precede execution. No production install, historical metadata adoption or canonical migration ordinal is authorized by this document.
