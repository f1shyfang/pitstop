# Capacity occupancy, canonical backing and opaque boundary amendment

29 October 2026. **SOURCE PLAN ONLY — awaiting independent review and Root ratification.** This is a finite amendment to `mvp-capacity-schema-field-contract-20261029.md` at `d21c52eac423909920600027f7ce5f8b496ab69a`; that commit and its documents remain unchanged. Root has accepted the occupancy semantics and opaque boundary direction for planning only. This document freezes the proposed exact shared fields, bytes and helper signatures; it grants no implementation, SQL, fixture, native, migration, production or dispatch authority. Prior SOURCE BLOCKED candidate `1dfb89af63c6ff678af4ad999666d8a9aee7471f` is not accepted by this amendment.

Scope remains the five read-only opening collectors and the first actual Intelligence competitor create/archive binding. Restore stays denied until separately bound and reviewed. Planning, Advertising, Publishing and Creative mutations remain unbound. Supplier purchasing and commercial Billing remain excluded. Fixed-A policy/hash/lifetime arithmetic, actor slots, canonical migration ordinals and the original grant cutover do not change.

## 1. Historical quantity and current occupancy are separate

For a `released` opening entry, `quantity` is the proven positive historical allocation quantity: `1` for a count resource, or the actual known historical bytes for storage. Its **current** used and held contributions are both zero. Preserve the archived/released source observation in the inventory. Do not omit it, set historical quantity to zero, or count it as current occupancy. If historical bytes are unknown, emit `unresolved`, `quantity=NULL`, truthful confirmed current components and an appropriate closed unavailable reason; never invent bytes to satisfy a released row.

Add exactly three fields to the existing opening entry SQL/model/export contract, using the already allocated schema/model/ports paths:

| SQL field | TypeScript field | Type |
| --- | --- | --- |
| `known_used_lower_bound` | `knownUsedLowerBound` | nonnull bigint / canonical decimal string |
| `known_held_lower_bound` | `knownHeldLowerBound` | nonnull bigint / canonical decimal string |
| `backing_provenance` | `backingProvenance` | nonnull jsonb / strict readonly object from section 2 |

Retain `known_lower_bound` / `knownLowerBound`; its meaning is the exact checked sum of the two current components. Each quantity and every sum is within `0..9000000000000000`. No process-local WeakMap, object identity or later source reread is needed to reconstruct a persisted entry's contribution.

| classification | quantity | known used | known held | known total |
| --- | --- | --- | --- | --- |
| `used` | positive actual quantity | quantity | 0 | quantity |
| `held` | positive actual quantity | 0 | quantity | quantity |
| `released` | positive historical quantity | 0 | 0 | 0 |
| `unresolved` | NULL | confirmed used component | confirmed held component | exact sum |

Unresolved components require independent evidence of their respective current state. An amount known only as ambiguous occupancy contributes zero to both; it cannot arbitrarily be assigned to used or held. Source/resource deduplication applies to these components too. Multiple unresolved observations of one logical allocation cannot each contribute its same confirmed occupancy. If the logical identity is not proven, retain the observation but do not give it a positive independently additive contribution.

Snapshot lower bounds equal the separate sums of the deduplicated persisted entry components, not merely a combined upper bound. Verified snapshots additionally have no unresolved entries and used/held equal the respective entry quantities and lower bounds. Unavailable snapshots keep used/held NULL. Usage starts from those exact components and advances only under proven allocation/effect transitions. Explicit SQL `IS NOT NULL` conditions enforce every required nullable-branch field; UNKNOWN is not an acceptable proof outcome.

A release subtracts only that allocation's proven remaining contribution to the corresponding current component. An actual released allocation that was not represented in the confirmed lower bound leaves that component unchanged. It does not underflow or manufacture a prior confirmed amount. A held-to-used transition moves only its proven represented contribution. B1 derives this contribution from the persisted opening entry plus subsequent immutable effects under locks; the caller supplies no contribution amount. Totals remain unavailable until actual reconciliation proves completeness. Verified arithmetic retains the accepted nonincreasing-overcap rules.

## 2. Exact reconstructible backing provenance

`backing_provenance` is a closed JSON object with **all** keys below present and no others. Key order in JSON is immaterial because section 3 encodes fields in an explicit order. All values are strings or JSON null; no JSON numbers, booleans, arrays or nested objects. Its serialized UTF-8 representation is at most 32768 bytes, with no credentials, provider payload, private request text or private competitor content. Object validation and field checks apply in the writer and SQL.

| key | allowed value |
| --- | --- |
| `protocol` | `mvp-opening-backing-v1` |
| `kind` | `precutover_inventory`, `opening_allocation`, `pilot_allocation`, or `unavailable` |
| `reason` | NULL, or an existing `PilotOpeningReason` |
| `allocation_id` | actual local UUID or NULL |
| `generation` | positive canonical bounded decimal string or NULL |
| `reservation_id` | actual local UUID or NULL |
| `reservation_operation_id` | actual local UUID or NULL |
| `reservation_line_version` | positive canonical bounded decimal string or NULL |
| `opening_header_id` | actual prior opening UUID or NULL |
| `opening_entry_ordinal` | canonical decimal string `0..9999` or NULL |
| `opening_audit_id` | actual referenced opening audit UUID or NULL |
| `current_effect_id` | actual existing capacity effect UUID or NULL |
| `effect_operation_id` | actual existing effect operation UUID or NULL |
| `effect_audit_id` | actual existing effect audit UUID or NULL |
| `request_binding_id` | actual permanent request-binding UUID or NULL |
| `domain_receipt_id` | canonical actual Intelligence composite receipt locator from section 2a, or NULL; **not a UUID** |
| `domain_operation_id` | actual local domain operation UUID or NULL |
| `domain_audit_id` | actual domain audit UUID or NULL |
| `resource_version` | actual domain version as a positive bounded canonical decimal string, or NULL if that source has no actual numeric version |
| `backing_state` | `held`, `used`, `released`, or NULL |
| `backing_quantity` | actual positive bounded canonical decimal string or NULL |

All UUID strings are lowercase standard hyphenated UUIDs. Counters use `0` or nonzero-leading ASCII decimals as appropriate; no signs, whitespace, exponent or leading zeros. The `resource_version` decimal encoding does not create a version for a source that lacks one: `source_version` remains that source's actual stable string/fingerprint. Intelligence's numeric domain resource version remains a bounded number in its domain evidence API and is converted exactly for this persisted encoding.

`precutover_inventory` means a proven actual local source/resource row at the locked original cutover, with no historical pilot allocation claimed. `reason` is NULL; all allocation/reservation/opening/effect/request fields are NULL. Actual domain receipt/operation/audit/version fields may be present only if an actual matching record exists. Missing historical receipts are not invented and do not turn a proven legacy domain row into a fake pilot reservation. State/quantity bind the classified source observation; unresolved state or quantity is NULL where unknown.

This discriminant does not attest legacy Billing resource allocations, media quota reservations, deletion records or terminal-audit backing that cannot be represented and independently verified by this finite schema. When an actual source depends on such unsupported legacy backing, retain its actual source/resource identity and emit `unresolved` with `unavailable` backing and the existing reason `reconciliation_required` (or a more specific existing reason supported by the facts). Do not relabel it `precutover_inventory` or `pilot_allocation`, invent pilot rows, omit the observation, or claim verified totals. Only separately proven current used/held components may be retained; otherwise both are zero. A genuinely independent pre-cutover domain inventory row may still use `precutover_inventory` without a financial-authority claim. Mapping the unsupported legacy records requires a separate reviewed amendment. This bounded source package leaves the whole-MVP legacy inventory/acceptance gate **OPEN**; it does not defer or satisfy that gate by declaring unavailable data complete.

`opening_allocation` requires actual allocation/generation and prior opening header/entry/audit, NULL reservation fields, and the actual generation state/quantity. `pilot_allocation` requires actual allocation/generation/reservation/operation/line-version, NULL opening fields, and the actual generation state/quantity. Existing current effect fields are all present together or all NULL; a present effect requires its actual matching request binding. Domain receipt, operation and audit fields are independently nullable according to the actual schema: an Intelligence receipt locator does not imply a receipt operation UUID or audit UUID, because its actual row has neither column. `domain_operation_id` stays NULL for this receipt; a separate actual domain audit may be included only with independently verified linkage, never by copying the receipt/resource ID or selecting the newest audit. These facts must refer to the same tenant, grant, resource, generation, backing and operation wherever present. A founding opening generation legitimately has no historical domain-create effect. Its actual opening audit proves an opening-capture operation only.

`unavailable` requires an existing closed reason. It may retain only independently confirmed facts; every unknown field is NULL. It never claims a verified backing merely because some IDs are present. The separately persisted entry components still require positive-state proof and deduplication. Null fields cannot be treated as wildcard matches during verification.

B1 independently reloads actual private Billing and Identity facts, and validates exact audit workspace, actor, action, target and required metadata with null-safe equality. Source-owned read adapters load their own actual row/receipt facts. Neither supplied provenance nor a matching digest authorizes itself. For persisted backing kinds, SQL independently reloads the existing referenced backing/audit rows and validates the field equality required above. The original current opening header/audit is **not** included as its own backing proof: including it would create a circular inventory/audit dependency. A prior opening audit or existing domain/effect audit is included only where it actually backs the observed allocation.

### 2a. Actual Intelligence composite receipt identity

Actual source inspection: `modules/intelligence/infrastructure/schema.ts` defines `intelligence_mutation_receipts` with primary key `(workspace_id,actor_id,operation,key)`, nullable `input_digest`, state, result, expires_at and created_at. It has **no id, operation UUID, audit ID or receipt-version column**. Existing `presentation/handlers.ts` writes receipt operations `competitor.create` and `competitor.archive`; these are distinct from Billing domain operations `intelligence.competitor.create` and `intelligence.competitor.archive`. Map those two pairs exactly and reject another operation on the first binding. Registered audit actions are respectively `intelligence.competitor.created` and `intelligence.competitor.archived` (domain calls use the registered unprefixed suffix). Do not add domain SQL/schema or synthesize a receipt UUID.

Freeze the descriptive reference type and canonical locator helpers in the existing allocated ports/helper regions:

```ts
type PilotIntelligenceReceiptReference = Readonly<{
  workspaceId:string; actorId:string;
  operation:"competitor.create"|"competitor.archive";
  key:string;
}>;
type PilotIntelligenceReceiptLocator = string & {
  readonly __pilotIntelligenceReceiptLocator:unique symbol;
};
encodePilotIntelligenceReceiptReference(
  reference:PilotIntelligenceReceiptReference):PilotIntelligenceReceiptLocator;
decodePilotIntelligenceReceiptReference(
  locator:string):PilotIntelligenceReceiptReference;
```

The helper's validated string brand is an encoding convenience, not authority or an issued accounting proof. The locator is exact ASCII bytes `imr1;` followed by `F(workspaceId)`, `F(actorId)`, `F(operation)`, `F(key)` in that order, using section 3's existing nonnull UTF-8 length framing with no newline or trailing bytes beyond the final `F` terminator. Both UUIDs are canonical lowercase36-byte strings. Operation is exactly one of the two literals. Key is the actual receipt key:16..128 printable ASCII bytes `21..7e`, unchanged, including any punctuation. Maximum locator length is244 bytes. Decode reads lengths in bytes, requires exactly four nonnull fields, validates every value, consumes the entire string and requires byte-identical re-encoding. SQL and TypeScript use this same parse/validation/re-encoding rule; neither casts this locator to UUID nor parses punctuation by splitting the key. `domain_receipt_id` is still one string field in section 3's backing hash sequence: encode its complete canonical locator string with the outer `F` exactly once, preserving the existing hash framing/column order. No additional receipt field or SQL column is added.

For this bounded amendment, non-NULL `domainReceiptId`/`domain_receipt_id` means only this Intelligence locator, and only for `intelligence_competitor`. The other seven source kinds use NULL until a separate reviewed actual receipt representation is registered; they may still provide proven own-source inventory without pretending to have a receipt. Source-owned receipt reload queries all four actual PK columns from the decoded tuple under the same AppTx/workspace fence, with workspace/actor/operation/key exactly equal to the prepared request/current context. It verifies committed state, actual nonnull registered input digest and actual result `{id,version,outcome}`: create has outcome `created`, target competitor ID and actual resulting version; archive has outcome `archived`, target competitor ID and actual expectedVersion+1. Result versions are actual positive bounded numbers, **not a receipt version**. Validate against the locked actual resource/version and preparation, not merely a result supplied by the caller. Scrubbed/expired/missing receipt handling remains fail-closed under the permanent request contract; the locator itself neither retains an expired receipt nor authorizes key recycling. Intelligence contributes only its actual own row/version/state and this actual receipt identity; B1 independently verifies the private request/backing/effect and exact actual audit through its existing sealed boundary.

## 3. Exact hash bytes shared by SQL and TypeScript

All hash outputs are lowercase hexadecimal SHA256. Hash input is bytes, without a BOM, terminator or implicit newline. UTF-8 strings are encoded exactly as validated, without Unicode normalization. Source IDs, resource IDs and scope UUIDs use the canonical lowercase UUID encoding above. Times do not appear in the entry hash; the header's separately validated original cutover governs scope.

Define `F(x)` for one nullable string field:

* NULL: ASCII bytes `N;`.
* Nonnull string: ASCII `S`, then the unsigned decimal **UTF-8 byte length** without leading zeros, then ASCII `:`, then exactly those UTF-8 bytes, then ASCII `;`.

Thus NULL, empty string and the literal `~` encode differently: `N;`, `S0:;`, `S1:~;`. SQL uses `convert_to(value,'UTF8')` and its byte length; TypeScript uses `Buffer.from(value,'utf8')` and its byte length. Do not use JavaScript character length or database collation-dependent formatting. Only finite validated strings are accepted.

`backing_hash` is SHA256 of `F` applied in order to the following **complete fixed sequence**, concatenated without separators beyond those in `F`:

1. literal `mvp-opening-entry-backing-v1`;
2. `header_id`, `workspace_id`, `grant_id`, `meter`, decimal `entry_ordinal`;
3. `source_kind`, `source_id`, `source_fingerprint`, `source_version`;
4. `resource_kind`, `resource_id`, `classification`, decimal `quantity` or NULL;
5. decimal `known_lower_bound`, decimal `known_used_lower_bound`, decimal `known_held_lower_bound`;
6. every `backing_provenance` value in the exact top-to-bottom key order in section 2, beginning with `protocol` and ending with `backing_quantity`.

No `backing_hash`, snapshot `entry_hash`, source-summary hash, inventory hash, current header audit ID or future effect is included in this sequence. There is no self-reference. SQL recomputes this hash from the actual complete persisted entry fields and independently validated backing provenance and rejects inequality. The writer performs the identical recomputation from a defensive immutable copy. A caller-supplied `backingHash` alone is never sufficient.

Preserve the previous common protocols exactly:

* `entry_hash`: SHA256 of ASCII rows `decimal_entry_ordinal:backing_hash`, ordered by entry ordinal, joined by one LF byte `0a`, no final LF. Empty entries hash zero bytes. Each backing hash must first pass the complete-field recomputation above.
* `source_summary_hash`: for each entry in ordinal order, concatenate `L(source_kind)`, `L(source_id)`, `L(source_fingerprint)`, `L(source_version)`, where `L(s)` is ASCII decimal UTF-8 byte length, ASCII `:`, then the exact UTF-8 bytes. Join entry rows by one LF and no final LF. These four fields are nonnull. Empty entries hash zero bytes.
* `inventory_hash`: meter rows sorted by ASCII meter bytes, joined by one LF and no final LF. Each row is the colon-joined sequence `meter,totals_state,used-or-~,held-or-~,known_used_lower_bound,known_held_lower_bound,reason-or-~,entry_count,entry_hash,source_summary_hash`, using actual snapshot values and canonical decimal encodings. The closed meter/state/reason/hash/decimal alphabets contain no colon, LF or `~`, so this retained encoding is unambiguous. Empty/placeholder counters cannot replace actual values.

Deferred SQL validation covers header, snapshot and entry insertion, requires the five closed meter snapshots, continuous ordinals, separate sums and deduplication, and prevents appending entries to a previously committed manifest. It validates all hash layers at transaction end. No source acceptance relies on a process-local cache surviving commit.

## 4. Finite opening backing reader

Exports live in the already allocated `application/pilot-ports.ts`; implementations/issuers live inside existing B1 repository/runtime regions. No new framework/helper path or public endpoint is added. Domain collectors may read their own domain tables, never private Billing or Identity tables. The read-only B1 helper alone reads private backing/audit facts.

```ts
type PilotOpeningBackingProbe = Readonly<{
  sourceKind: PilotOpeningSourceKind;
  sourceId: string;
  resource: PilotOpeningResource | null;
  domainReceiptId: PilotIntelligenceReceiptLocator | null;
}>;
// Brand is private to B1; fields are deeply immutable after independent validation.
type PilotOpeningBacking = Readonly<{
  /* private B1-issued brand; exact AppTx + permit + probe + epoch binding */
  disposition: "precutover_inventory" | "opening_allocation"
    | "pilot_allocation" | "unavailable";
  provenance: PilotOpeningBackingProvenance; // exact section-2 object
}>;
interface PilotOpeningBackingReader {
  readInTransaction(tx: AppTx, permit: PilotOpeningScanPermit,
    probe: PilotOpeningBackingProbe): Promise<PilotOpeningBacking>;
}
```

`PilotOpeningBackingProvenance` is the strict discriminated section-2 type, not `Record<string,unknown>`. Its disposition and provenance.kind agree. The probe supplies actual local identifiers only: no quantities, grant choice, generation, claimed effect/audit, totals, hash or success state. The permit supplies its immutable tenant/grant/header/meter/collector scope. The exact allowed matrix is:

| permit meter / collector | allowed sourceKind | resource kind if proven |
| --- | --- | --- |
| intelligence.competitors / intelligence.competitors.v1 | intelligence_competitor | competitor |
| planning.campaigns / planning.campaigns.v1 | planning_campaign | planning_campaign |
| advertising.campaigns / advertising.campaigns.v1 | advertising_campaign | advertising_campaign |
| publishing.connections / publishing.connections.v1 | publishing_account, publishing_oauth_flow | publishing_connection |
| storage.bytes / creative.storage.v1 | creative_media, creative_media_effect, creative_job | creative_media |

Unknown logical resource is NULL and cannot become an allocation by this lookup. Source IDs remain actual local source-owned row UUIDs; optional Intelligence receipt identity is the actual composite locator from section 2a and is not a source UUID. B1 calls only the corresponding statically registered read-only domain source reader, reloading that actual source/receipt identity in the same transaction, then independently resolves private backing. There is no caller-supplied SQL, table name, callback, arbitrary meter or mutable registry. A source reader's descriptive result is not an accounting proof. Missing or ambiguous binding returns `unavailable`; it never falls back to guessed quantity or readiness. Complete pre-cutover source inventory can be recognized without inventing pilot history.

The B1-issued result is sealed to the exact active permit, transaction object, probe and locked epoch; copying its structure does not reproduce the seal. Only the central opening writer consumes it as backing evidence. On issuance B1 records, in its private live-scan registry, the exact permit/scanRunId/transaction/epoch, source stage and source UUID, canonical resource/receipt probe, and complete independently validated provenance. A second lookup for the same source must match that exact probe and record or fail; it cannot overwrite prior evidence. Before accepting each emitted entry, the central runner/writer looks up this private record by the exact live permit, source stage and source UUID; compares the entry's source/resource identity and **every** provenance key/value with the issuance record; and checks its actual source classification/quantity/component evidence and deduplication independently. Missing issuance, changed resource/receipt, changed provenance, duplicate consumption or a record from another permit denies that entry/scan. Every emitted entry, including unresolved/unavailable observations, requires its corresponding issuance record. B1 consumes it at most once for the final immutable entry; normal writer retries may reread the same accepted internal copy without consuming it twice. No token is added to persisted entry fields, and copied provenance alone is not accepted as a seal. Invalidation on scan completion/failure removes the private records after final validation/persistence has finished.

Collectors still construct inventory from actual source facts and do not receive quota-mutation authority. The result does not expose user-selectable IDs/units for admission and cannot change mutationBindingReady. A collector result and all nested entries/provenance are defensively copied, strictly validated and deeply frozen before a later awaited scan can mutate a retained reference.

### Exact finite scan completion contract

Amend `PilotOpeningPage` to add `sourceStage:PilotOpeningSourceKind` and `sourceExhausted:boolean`. Each page covers exactly one stage, returns at most200 entries in actual UUID order, and obtains `sourceExhausted` from the actual registered source query's bounded lookahead, never an input count. An empty exhausted page is required for an empty stage. The fixed stages are Intelligence competitor; Planning campaign; Advertising campaign; Publishing account then OAuth flow; Creative media then media effect then job, using the exact source-kind strings in the matrix above. There is no caller-selected stage set.

Amend the cursor state's `lastSourceId` to `string|null`: NULL is allowed only for the first request of a new stage with no emitted row from that stage. `emitted` remains the cumulative count across the scan, now `0..10000`. The private state also records stage index and its actual last observed UUID; public cursor fields cannot override it. B1's cursor issuer checks equality against that private progression and seals only its computed next state. A collector cannot ask the cursor issuer to skip or mark an unvisited stage complete. Normal exhaustion moves to the next fixed stage; only exhaustion of the last stage returns terminal nextCursorNULL. A detected10001st row terminates with unavailable/inventory_limit_exceeded, a truthful finite prefix and incomplete stage status; it is not normal exhaustion.

Add these exact fields to `PilotOpeningMeterResult` and its strict key validator:

```ts
type PilotOpeningStageManifest = Readonly<{
  sourceKind:PilotOpeningSourceKind;
  entryCount:number;             // actual returned prefix rows in this stage
  firstSourceId:string|null;    // NULL iff entryCount=0
  lastSourceId:string|null;     // NULL iff entryCount=0
  exhausted:boolean;           // actual registered query exhaustion
}>;
type PilotOpeningScanCompletion = Readonly<{
  /* private B1 issuer brand; exact live AppTx/permit/scan-run/deadline binding */
}>;
// New result fields:
// stageManifest:readonly PilotOpeningStageManifest[];
// scanCompletion:PilotOpeningScanCompletion;
```

The manifest has exactly the fixed stage list in its fixed order, including empty stages. Each stage count/first/last equals the corresponding immutable concatenated entries. Stages not visited before a bounded abort have count0, NULL endpoints and exhausted=false. A visited partial stage reports its actual prefix and exhausted=false. All stages must be exhausted for verified totals. The manifest is strict, deeply copied and frozen; it never supplies authority to change entries or totals.

B1 controls one internal `runPilotOpeningScanInTransaction(tx,permit,collector):Promise<PilotOpeningMeterResult>` orchestration. The registered `readPageInTransaction` export is B1-wrapped: its fixed producer-owned source query returns actual stage entries/exhaustion, then B1 validates and records the observed page and computes its sealed next cursor. The producer query never issues a next cursor itself. The wrapper's output is the amended `PilotOpeningPage`; there is no obligation for an adapter to supply a token before B1 has observed its page. The wrapper selects only the exact reviewed source query in the fixed five-collector matrix, not a runtime caller-supplied callback.

The runner invokes those wrapped page reads sequentially, validates each returned page and scope, records stage progress privately and issues `scanCompletion` itself only for the observed terminal or bounded-unavailable outcome. The collector's `collectInTransaction` delegates to this orchestration; it does not mint completion seals or submit a supplied complete result for blessing. The writer consumes the result while the permit is live, checks the exact completion seal/private progress, validates actual manifest/entries/totals/hashes, then invalidates permit/cursors/seal in finally. A complete result from a different run or an invented structural completion object denies. Invalid source shape or corrupted cursor rejects the scan; it cannot be converted to verified empty inventory.

The original grant opening uses one module-created monotonic deadline **10000 milliseconds from the start of the first meter's scan**, shared by all five meters and all their page/backing/source reads; it is never supplied by the caller or reset per stage. The private permit registry stores the absolute monotonic deadline, not a client timestamp. Before and after each awaited read the runner checks remaining time; actual source queries use the existing transaction's bounded statement timeout no greater than that remaining budget. A source that cannot honor that timeout binding remains unavailable. This deadline does not expand any existing stricter transaction deadline.

An actual PostgreSQL statement timeout, query cancellation, connection loss or other SQL error that aborts the caller-owned transaction must propagate and roll back the **entire opening and grant transaction**, including actor-slot, usage and audit writes. Do not catch that error and attempt to persist an unavailable or partial manifest in an aborted transaction, switch to a new transaction to salvage this grant, or extend the deadline. This package adds no recovery/savepoint framework. All transient permits/backing records/completion seals are invalidated on failure. A retry is a new authorized attempt, not a committed partial opening.

A non-SQL stop discovered between completed reads—entry cap or expired monotonic budget—may produce unavailable inventory only while the same transaction is still healthy. It may retain only the actual previously returned and fully validated entries/components with their private issuance records; incomplete or unreturned reads contribute nothing. The existing closed reason `missing_measurement` represents a non-SQL deadline/partial-source stop; `inventory_limit_exceeded` represents the entry cap. Unstarted stages/meters remain explicitly unavailable. If the transaction cannot finish the remaining validation/persistence under its existing bounds, roll it back; no partial-persistence guarantee overrides a timeout or transaction abort.

The completion seal proves **only** that the module observed the registered page protocol under the same live permit, scope, fence and deadline. Neither a sourceExhausted boolean, a stage acknowledgment, a cursor seal nor a matching hash cryptographically proves that arbitrary source SQL returned all real rows. Completeness additionally depends on the exact independently reviewed/pinned registered source implementation: its actual scoped source query, stable stage/UUID keyset, lookahead, whole-state fingerprint, producer mutation participation in the same workspace fence and test coverage for empty/multi-page/duplicate/boundary sources. B1 cannot compensate for an unreviewed source by signing its assertions. A producer without the actual shared-fence binding stays unavailable; it cannot acquire verified completeness from acknowledgment alone. These are five finite source bindings, not a general scanning framework or public source registration API.

The manifest and transient seal add no persisted counters or tables: persisted complete entries, source hashes, immutable header provenance and exact sums remain the durable inventory proof. Include the stage manifest as a strict additional `stage_manifests` key in the existing header `provenance`, keyed by the five exact meter strings and containing their fixed ordered stage arrays; its validated serialized UTF-8 size remains within32768 bytes. The central writer derives this value from its observed manifests. It is historical protocol evidence, not a replacement for actual source correctness or an allocation authority. This amendment does not make cursor tokens durable or public.

## 5. Separate opaque preparation and Intelligence evidence

Only B1 issues preparation/backing/proof brands; each is distinct. These signatures extend existing ports/repository/runtime regions and remain internal server-only APIs. The current actor/workspace context is revalidated under the existing acquisition order. No HTTP shape accepts a handle or proof.

```ts
type PilotFirstOwnerOperation = "intelligence.competitor.create"
  | "intelligence.competitor.archive";
type PilotOwnerPreparationInput = Readonly<{
  domainOperation: PilotFirstOwnerOperation;
  requestKey: string;
  canonicalIntent: string;
}>;
type PilotPreparedOwnerCapacity = Readonly<{
  /* private B1 brand; exact live AppTx/current authority/intent binding */
}>;
type PilotPreparedOwnerCapacityView = Readonly<{
  domainOperation: PilotFirstOwnerOperation;
  requestKey: string;
  requestDigest: string;
  grantId: string;
  allocationId: string;
  lifecycleGeneration: string;
  resourceId: string;
  operationId: string;
  reservationId: string | null;
  openingManifestId: string | null;
  openingEntryOrdinal: number | null;
  backing: "opening_capacity" | "pilot_reservation";
}>;
type PilotOwnerPreparationResult =
  | Readonly<{ state:"prepared"; prepared:PilotPreparedOwnerCapacity }>
  | Readonly<{ state:"replay"; bindingId:string; resourceId:string;
      currentResourceVersion:number; active:boolean }>
  | Readonly<{ state:"conflict"; reason:"digest_mismatch"|"scrubbed" }>;
type PilotIntelligenceCapacityEvidence = Readonly<{
  resourceId:string;
  currentResourceVersion:number;
  active:boolean;
  domainReceiptId:PilotIntelligenceReceiptLocator;
}>;
type PilotSealedOwnerCapacityProof = Readonly<{
  /* distinct private B1 brand; validated complete proof kept in B1 */
}>;

prepareOwnerCapacityInTransaction(tx:AppTx, current:WorkspaceContext,
  input:PilotOwnerPreparationInput):Promise<PilotOwnerPreparationResult>;
inspectPreparedOwnerCapacityInTransaction(tx:AppTx, current:WorkspaceContext,
  prepared:PilotPreparedOwnerCapacity):PilotPreparedOwnerCapacityView;
verifyPreparedOwnerCapacityInTransaction(tx:AppTx, current:WorkspaceContext,
  prepared:PilotPreparedOwnerCapacity,
  evidence:PilotIntelligenceCapacityEvidence):Promise<PilotSealedOwnerCapacityProof>;
commitPilotOwnerCapacityInTransaction(tx:AppTx, current:WorkspaceContext,
  prepared:PilotPreparedOwnerCapacity,
  proof:PilotSealedOwnerCapacityProof):Promise<Readonly<{state:"captured"}>>;
releasePilotOwnerCapacityInTransaction(tx:AppTx, current:WorkspaceContext,
  prepared:PilotPreparedOwnerCapacity,
  proof:PilotSealedOwnerCapacityProof):Promise<Readonly<{state:"released"}>>;
```

These replace accepting a structurally supplied complete `PilotOwnerCapacityProof` on the first binding. The existing descriptive proof type may remain an internal validated record; its structure alone is not accepted authority. The inspector exposes only actual immutable fields the domain needs to bind its own row and receipt; the empty public handle cannot be manufactured through a structural object. B1 keeps exact bindings in its private live-transaction registry, invalidates them on completion/failure/closure, and prevents cross-transaction/authority/intent reuse. Such transient seals establish API authority only; they never replace persisted occupancy components or provenance.

Preparation looks up the permanent actual request binding and actual domain request state **before** UUID generation, reservation or domain create. Scrubbed keys deny; changed digest conflicts; committed mappings replay retained actual state under current authority. No replay creates a hold or lifecycle generation. A legacy scrubbed request without a mapping needs its actual authorized blocked audit/tombstone before any domain mutation. Admission on unavailable/unbound totals denies.

`canonicalIntent` is the exact output of the fixed registered Intelligence operation-specific request canonicalizer/validator, not free-form text interpreted by B1. The create form binds the actual validated create intent. The archive form binds the actual target resource UUID and expected positive bounded resource version as well as the registered operation. B1 revalidates this registered representation and request digest before preparation, resolves the target only from that validated form, and compares it with the actual domain receipt/resource during verification. It never infers a target/version from requestKey or invents a numeric resource count. Only the two fixed canonicalizers are registered; this is not an arbitrary parsing callback API.

Create preparation generates and binds actual IDs internally, holds fixed units1 against complete admitted totals, and binds the actual reservation operation. Archive preparation resolves the actual existing resource/allocation/generation and backing without generating a fake reservation. Its opening-backed view has actual opening manifest/entry and NULL reservation. Its pilot-backed view has actual reservation and NULL opening fields. No caller chooses backing, generation or quantity.

Intelligence writes its own actual resource/receipt/audit first in the same transaction. Its registered read-only verifier reloads only its own actual resource and receipt and contributes the four `PilotIntelligenceCapacityEvidence` fields above. It does not inspect private Billing/Identity or seal accounting proof. B1 independently reloads the identified actual domain receipt through the closed registered source-owned reader and the actual persisted request/allocation/reservation/effect/audit records; compares prepared operation/key/digest/intent/resource and actual previous/current version and audit identity; then seals the full proof. Evidence fields supplied by a caller without those actual matching persisted facts fail. The current source registry has only this exact Intelligence path; no generic proof-verifier callback is exposed.

For an initial create/archive there need not already be a committed request binding or a new capacity effect. Verification checks existing backing and current request/domain receipt, seals the transition, then commit/release atomically insert the **new** immutable effect and permanent mapping and update guarded projections. It does not invent an already-persisted new effect as a prerequisite. Prior effects/bindings, when present, are independently checked. Deferred SQL requires the newly inserted effect's exact mapping at commit. A create effect does not prevent the subsequent archive effect on the same generation; current prior effect/state must agree. Structural equality, a supplied hash, or an audit found by newest-row lookup is never sufficient.

Commit accepts only create prepared/proof pairs; release accepts only archive pairs. Exact replay returns retained actual state without reapplying arithmetic. A consumed or mismatched proof denies. Restore, growth, replacement, service cleanup, OAuth completion and other producer mutation paths retain unavailable/unbound behavior. Default runtime binds no new success path until the actual complete first Intelligence implementation independently passes review.

## 6. Review gates

Independent amendment review and Root ratification precede implementation of these contract changes. Source review must pin SQL/model/type/helper hashes and separately inspect issuer ownership, exact bytes, actual source reads, no private domain-side Billing/Identity reads, durable component reconstruction, released inventory, deduplication, null safety, request-before-UUID, guarded projections and effect/mapping lifecycle. Required negative cases include NULL CHECK bypasses, changed tenant/permit/source/receipt, structural forged handles, late entry insertion, duplicated unresolved contributions, archived unknown historical bytes, and release of an allocation absent from confirmed bounds.

This document runs no tests or SQL. Later authorized TEST-fixture evidence must exercise COMMIT-time constraints and exact hash agreement; a planning or source PASS cannot substitute for it. No branch inspection here grants a native fixture or production authority.
