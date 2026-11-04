# Candidate 1: a current-observation successor in the existing evidence chain

Design only. Candidate ownership is this file. No source, migration, database, provider or account changes were performed. Source inspected at `be5c0c21c0c7d5797060c1ca78cf68c9ac3ec105` in `/Users/mf/dev/fastlane-cancel-native-20261104`; behavioral grounding uses product pin `3a4840f717eeed6110aa4d8f16aa8774cad4d645`. Inputs are the architecture, grant and SQL grounding reports dated 2026-11-05. Read repository/web instructions, pstack Codex adapter, architect/how/arena skills and architect runner/red-flags/rationale instructions. Grounding is supplied by the coordinator; this runner does not repeat the how delegation or run its own arena.

## Problem

An already-issued, storage-only pilot grant can retain an unavailable competitor baseline with reason `missing_source_binding`. Enrollment replay intentionally returns the existing grant; collector registration is already present. The owner needs an explicit, same-workspace operation accepting present competitor occupancy. The original grant, issuer, slot, cutover, policy, original unavailable evidence and every unrelated usage row must remain intact. Existing opening SQL only understands five-meter v1 headers and requires every capacity update to use the globally latest header. A competitor-only successor therefore needs both truthful evidence semantics and per-meter header applicability. Commercial payments, supplier accounting and advanced Identity remain deferred MVP scope.

## Usage (caller's view)

An owner sees “Competitor capacity unavailable” in the current pilot summary. When eligible, an action says **Recover competitor capacity** with explanatory copy: “Count the competitors in this workspace now. This sets current capacity; it does not record past usage.” It is a mutation button, never an enrollment button or automatic GET side effect. While pending, disable the button and retain the request key through network retries. On success show the observation time and accepted active count, then refresh the ordinary summary. Over-limit occupancy is displayed truthfully and ordinary admission blocks new creation until room is available. A retry of an earlier acceptance must not display its recorded count as a fresh live count.

```ts
// 1. Thin HTTP boundary, new POST .../pilot/competitor-recovery.
// guardMutation, UUID/body validation and requireActor follow existing route conventions.
import { recoverPilotCompetitorCapacity } from "@/modules/identity/infrastructure/pilot-recovery";
const command = parseRecoveryRequest(await request.json()); // strict {operationId}; no meter/mode/hash
const accepted = await recoverPilotCompetitorCapacity(actor, workspaceId, command.operationId);
return Response.json({ data: accepted }, { headers: { "cache-control": "private, no-store" } });

// 2. Owner UI: retry the same operation after an ambiguous response.
const operationId = pendingRecoveryKey ?? crypto.randomUUID();
const result = await postRecovery(workspaceId, { operationId });
showObservedAcceptance(result.receipt); // stable evidence, explicitly observedAt
await refreshPilotSummary(workspaceId); // current live projection; read-only

// 3. Server integration/native fixture uses the same operation, not an SQL bypass.
const first = await recoverPilotCompetitorCapacity(currentOwner, workspaceId, operationId);
await archiveCompetitorThroughNormalOwnerRoute(workspaceId, activeCompetitorId);
const retried = await recoverPilotCompetitorCapacity(currentOwner, workspaceId, operationId);
assert.deepEqual(retried.receipt, first.receipt); // accepted baseline unchanged after live archive
```

The response is a durable acceptance receipt plus `delivery: "accepted" | "replayed"`. Its count describes the original recovery observation. A different key after successful recovery returns conflict `already_recovered` and the client refreshes summary; it does not perform a second observation or add another header. A former owner cannot replay after ownership transfer. A new current owner can read the regular summary but cannot impersonate the accepting actor's operation key.

## Shape

### Chosen representation

Use a closed successor protocol, provisionally `mvp-current-competitor-v1`, in the existing immutable opening header/snapshot/entry tables. Its name describes current observation, although legacy table names still say “opening.” Keep original v1 validation and hashing meaning unchanged. It is a reconciliation header with exactly one competitor snapshot; do not add placeholder snapshots for other meters. Global chain sequence/predecessor and immutable original cutover remain unchanged. `captured_at` means this observation's time, never a revised cutover.

The effective accounting baseline is **the latest header that contains this meter's snapshot**. Snapshots are authoritative applicability, rather than a separately maintained meter allowlist. Closed protocol completeness constrains which snapshots each protocol may have. V1 has exactly its existing five; recovery has exactly `intelligence.competitors`. This changes capacity pointer validation for every capacity meter while leaving their rows untouched. It is the load-bearing rule that keeps later storage operations possible.

Keep one immutable global chain, one family of evidence rows, one capacity usage pointer shape and one allocation birth mechanism. Eagerly create generation-1 opening-backed used allocations for every active observed competitor, with exact entry FK and header birth operation. Archived rows are observed `released`/quantity one/current occupancy zero evidence and get no allocation. There is no reservation, historical create receipt/effect, lifetime charge, slot action or source mutation in recovery.

### Data structures and signatures

```ts
// Domain/public command surface: no SQL row, HTTP Request or collector protocol leaks.
type RecoveryOperationId = string & { readonly __recoveryOperation: unique symbol };
type PilotCompetitorRecoveryReceipt = Readonly<{
  evidenceId: string; // immutable successor header id
  workspaceId: string;
  grantId: string;
  observedAt: string;
  activeCompetitors: string; // exact decimal, not a floating point total
  archivedCompetitors: string;
}>;
type PilotCompetitorRecoveryResult = Readonly<{
  delivery: "accepted" | "replayed";
  receipt: PilotCompetitorRecoveryReceipt;
}>;
async function recoverPilotCompetitorCapacity(
  actor: Actor, workspaceId: string, operationId: RecoveryOperationId,
): Promise<PilotCompetitorRecoveryResult> { throw new Error("not implemented"); }

// Identity-owned durable purpose: 'pilot_competitor_recovery' fits existing varchar(32).
// Canonical hash includes purpose, workspace, EXISTING grant id, installed policy tuple,
// and disclosureVersion='current-competitor-capacity-v1'. Actor+operation key is existing unique key.
type PilotCompetitorRecoveryIdentity = Readonly<{
  actorUserId: string;
  operationId: RecoveryOperationId;
  workspaceId: string;
  grantId: string;
  policyVersion: string;
  policyHash: string;
  disclosureVersion: "current-competitor-capacity-v1";
}>;
async function recordRecoveryIntentInTransaction(
  tx: AppTx, owner: WorkspaceContext, identity: PilotCompetitorRecoveryIdentity,
): Promise<void> { throw new Error("not implemented"); }
async function verifyRecoveryIntentInTransaction(
  tx: AppTx, identity: PilotCompetitorRecoveryIdentity,
): Promise<boolean> { throw new Error("not implemented"); }

// Billing port; shell verifies current owner and loads EXISTING grant under locks.
interface PilotCompetitorRecoveryPort {
  recoverInTransaction(
    tx: AppTx, owner: WorkspaceContext, identity: PilotCompetitorRecoveryIdentity,
  ): Promise<PilotCompetitorRecoveryResult>;
}

// Internal scan contract; authority is private object identity, never the brand alone.
type CurrentCompetitorPermit = Readonly<{
  readonly __permit: unique symbol;
  protocol: "mvp-current-competitor-v1";
  scanRunId: string;
  workspaceId: string;
  grantId: string;
  headerId: string;
  headerSequence: string;
  observedAt: string;
  operationId: RecoveryOperationId;
  collectorId: "intelligence.competitors.current.v1";
  collectorSourceHash: string;
  meter: "intelligence.competitors";
  pageSize: 200;
  maximumEntries: 10000;
}>;
type CurrentCompetitorSource = Readonly<{
  id: "intelligence.competitors.current.v1";
  sourceHash: string;
  readPageInTransaction(
    tx: AppTx, permit: CurrentCompetitorPermit,
    afterSourceId: string | null, limit: 200,
  ): Promise<CurrentCompetitorPage>;
}>;
type CurrentCompetitorObservation = Readonly<{
  sourceId: string;
  sourceVersion: string;
  sourceFingerprint: string;
  classification: "used" | "released";
  quantity: "1";
}>;
type CurrentCompetitorPage = Readonly<{
  entries: readonly CurrentCompetitorObservation[];
  sourceExhausted: boolean;
}>;
// New issuer is private to Billing. Exported assertion only validates live authority.
function assertCurrentCompetitorPermit(tx: AppTx, permit: CurrentCompetitorPermit,
  binding: { collectorId: string; sourceHash: string }): void;
```

`EligibleRecovery` and sealed `AcceptedCurrentCompetitorScan` are private Billing types with module-private constructors and transaction-bound WeakMap identity. The first captures locked grant/usage versions and original baseline; the second captures permit, exhausted manifest, entries, totals, hashes and consumed backing proofs. Neither can be constructed by route or Intelligence. The accepted scan is not a public reusable result that can be saved in another transaction.

Keep the original opening collector API unchanged. Add this narrow current-source port to the Intelligence adapter and Billing composition. Extract the bounded scan machinery currently embedded in `pilot-repository.ts` into one Billing-internal kernel with exhaustive protocol adapters: existing opening wrapper and new current-observation wrapper. The kernel owns cursor progression/sealing, monotonic UUID checks, duplicate/resource checks, 200+1 paging semantics, 10,000-entry ceiling including archived rows, shared deadlines, bounded SQL statement timeouts, sums, manifests, proofs and completion sealing. Each protocol adapter constructs its own closed provenance and validates its own output type. There is no caller-supplied `kind`, generic `skipValidation`, or booleans that turn v1 into recovery. Existing v1 permits remain v1-only and retain their private authority checks. Recovery permits cannot be passed to storage or an opening wrapper.

Intelligence owns a recovery-specific SQL source function/read projection with workspace filtering and canonical v2 source fingerprinting. Both its bounded adapter and the recovery SQL validator use that one source definition. It includes resource ID, content fields, source version, archived time and created time. Preserve original v1 fingerprint bytes unchanged. This avoids hand-syncing the current row fingerprint in TypeScript and SQL. Billing never writes Intelligence source rows or infers historical domain receipts.

### Dominant access patterns

| Access | Representation / index |
| --- | --- |
| Same actor/key replay | Existing Identity actor+operation unique; immutable header unique `(issuer_actor_id,recovery_operation_id)` when non-null |
| Has this grant already recovered? | Partial unique index on `grant_id WHERE recovery_operation_id IS NOT NULL` |
| Current baseline for meter | Snapshot `(grant_id,meter,header_sequence DESC)` index, join scoped header; no separate mutable selector table |
| Next global header | Existing `(grant_id,sequence)` unique index under workspace/grant locks |
| Exact birth / later archive | Existing entry scope FK, allocation logical-resource unique, generation opening-entry unique |
| Current source paging | Workspace + UUID-keyset source access; add/verify matching source index before implementation |
| Commit source completeness | Bounded current source set versus immutable recovery entries; same source projection/fingerprint |

### Module map and ownership

All paths below are relative to `/Users/mf/dev/fastlane-cancel-native-20261104` and proposed unless named existing.

| File / boundary | Responsibility |
| --- | --- |
| `apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/competitor-recovery/route.ts` | Strict body/UUID, Origin/CSRF guard, verified actor, HTTP/error mapping; no accounting orchestration |
| `modules/identity/infrastructure/pilot-recovery.ts` under `apps/web/src` | Single public command; transaction and current-owner fence, existing grant context, genuine Identity intent, Billing call |
| `modules/identity/application/pilot-recovery.ts` | Canonical explicit-purpose operation hash and verifier, registered genuine request audit; extend existing Identity purpose schema/check |
| `modules/billing/application/pilot-ports.ts` and runtime | Narrow recovery port plus internal-facing source port; production binding is mandatory |
| `modules/billing/infrastructure/pilot-recovery-repository.ts` | Eligibility, durable replay, private recovery authority, SQL persistence, CAS and immutable receipt construction |
| `modules/billing/infrastructure/pilot-inventory-scan.ts` | Private shared scan machinery; existing opening runner delegates without changing v1 behavior |
| `modules/intelligence/infrastructure/pilot-capacity-evidence.ts` and recovery source SQL/pin manifest | Current source pages and source definition/hash; retain v1 adapter behavior |
| `modules/billing/infrastructure/pilot-schema.sql`, `pilot-schema.ts`, forward migration | Protocol-aware immutable evidence, applicability selector/guard, constraints, indexes; existing schema mirror parity |
| Existing pilot composition/summary and owner pilot UI | Bind source, read-only availability hint, explicit recover action and observed receipt rendering |

Identity owns authorization and intent. Billing owns recovery eligibility, acceptance, proof authority and projections. Intelligence owns current inventory. Public callers coordinate one command, not intent/scan/save stages. Internal dependencies on the shared scanner are not exported from a module barrel. A boundary import check should enforce this where the repository supports module boundaries.

## Eligibility and operation pseudocode

The deliberately narrow cohort is an existing fixed-policy pilot grant with an original competitor missing-source-binding baseline and **no prior competitor accounting lineage**. This recovers the requested storage-only cohort without becoming a general reconciliation engine.

Fail closed unless all are true, checked in application and enforced by SQL before acceptance:

1. Actor is current workspace owner and member under `identity_workspaces FOR UPDATE`. The grant exists for that exact workspace, installed policy version/hash matches, original enrollment/grant history exists and no commercial active-link conflict is present. Never allocate another grant or actor slot. An ownership transfer does not require actor equal to original `issued_by`.
2. Competitor usage and latest applicable baseline are still original unavailable `missing_source_binding`, used/held null, both lower bounds zero, with empty competitor entries and unbound descriptor in the immutable v1 header. Storage baseline is already verified; do not recollect it. Other unavailable meters stay unavailable.
3. No earlier recovery successor exists for this grant. No competitor allocation, generation, capacity effect, request binding or reservation line exists for this grant, including released/settled records. This is not a test only for currently held rows. Any nonempty cohort requires a separately designed future reconciliation; do not delete or reinterpret it.
4. The registered current-source adapter/source pin is available; every source row is classifiable with valid ID/version/fingerprint. Entire active+archived workspace inventory exhausts within scan bounds/deadline; no unresolved observations. Empty exhausted inventory is a valid count zero; absent binding/timeout/partial inventory is never zero.

```text
recover(actor, workspaceId, operationId):
  validate inputs at boundary
  BEGIN transaction
    lock workspace; require current owner + member
    lock existing grant; assert installed policy
    validate any pre-existing Identity actor+operation binding (purpose/workspace/grant/hash)
    if matching committed recovery header for this actor+operation:
      verify exact intent; return its immutable receipt as replayed WITHOUT source reads
    if another recovery exists: conflict already_recovered
    lock competitor usage; check narrow cohort + storage verified
    record/verify genuine Identity pilot_competitor_recovery intent and request audit
    choose header UUID and next GLOBAL sequence; observedAt = database clock
    issue private same-transaction/current-source permit
    scan using Intelligence source and Billing bounded kernel
    require sealed fully exhausted scan; reject partial/unresolved/failure
    recheck locked versions and cohort, including absence of prior lineage
    append billing opening-recorded audit + closed current-observation header
    append exactly one verified competitor snapshot and immutable source entries
    for EACH active entry: insert allocation + generation1(opening_capacity, used, quantity1)
    for archived entry: NO allocation birth, occupancy0
    CAS update ONLY competitor usage to snapshot and version+1
    force/reach deferred completeness and allocation/source checks
  COMMIT
  only after successful commit return immutable receipt
```

The request audit and Identity operation roll back with acceptance on any error. There is no successful incomplete recovery attempt stored as a new accounting header. Read-only availability in summary is advisory; the command always rechecks eligibility. Database connection/commit failures map to retryable unknown-outcome responses where appropriate; the caller retains the key. No external side effects are involved.

## SQL-enforceable invariants

### Header protocol and temporal meaning

Add nullable typed `recovery_operation_id uuid` to headers, composite FK to Identity `(actor_user_id,operation_id)`, and the two partial unique indexes above. V1 headers require it null; closed recovery headers require it non-null and `sequence>1`, source kind reconciliation, immutable original policy/cutover and direct global predecessor. At insert, under workspace then grant locks, verify current owner/member, exact recovery Identity purpose/payload, genuine request audit, exact opening audit, original eligible unavailable snapshot and no prior competitor lineage. The recovery protocol permits exactly its documented provenance keys, one collector descriptor and one source-stage manifest; unknown protocols/keys/meters reject. Existing v1 branch retains its exact five-meter semantics.

The header's `captured_at` is the accepted observation time from this transaction; record server-generated scan start/end bounds in closed provenance if needed for deadline proof, not as a historical cutover. `cutover_at` continues to equal the grant's original creation. No entry may claim a historical create request or receipt.

### Partial completeness and entries

Make completeness dispatch on the closed protocol. For recovery require exactly one competitor snapshot, verified, held zero, used equal active entry count; source stage exactly `intelligence_competitor`, exhausted, and empty set supported. Ordinals contiguous, no duplicate source/logical resource, ≤10,000 entries, matching entry/source/collector/inventory hashes. Recovery rows have provenance `kind='current_inventory_observation'`, protocol, accepting operation/header/time and exact current source version/fingerprint; active means used/quantity1 and archived means released/quantity1/zero lower bounds. Reject v1 `precutover_inventory` under recovery and reject current-observation backing under v1. Keep v1 hash function bytes unchanged; recovery hash dispatch uses a separate domain separator and commits all recovery provenance, including observation identity/time.

A deferred recovery completeness constraint compares the entire bounded current source set to entries in both directions, via the Intelligence-owned source function: no skipped source row, invented row, wrong workspace/version/fingerprint or active/archive mismatch. Use bounded count (`LIMIT maximum+1`) and source-set anti-joins, and bound statement execution; arbitrary source SQL outside application fences is unsupported operationally. Existing source mutation routes share the workspace fence; the recovery transaction holds it through commit. A test deliberately racing a normal edit/create/archive proves the contract rather than relying on page SELECT row locks.

### Applicability, adoption and future operations

Replace global-latest lookup in the capacity usage guard with:

```sql
SELECT h.*, s.*
FROM billing_pilot_opening_meter_snapshots s
JOIN billing_pilot_opening_headers h
  ON h.id=s.header_id AND h.grant_id=s.grant_id AND h.workspace_id=s.workspace_id
WHERE s.grant_id=NEW.grant_id AND s.workspace_id=NEW.workspace_id AND s.meter=NEW.meter
ORDER BY s.header_sequence DESC LIMIT 1;
```

A same-pointer live update requires that pointer to equal this latest applicable snapshot; normal live totals continue to match actual current generations (and generated outputs for storage), not the old baseline totals. A pointer change requires exact new snapshot totals/state, same policy/original cutover, increasing global sequence and the OLD pointer equal to the latest earlier snapshot for this meter. **Do not require global sequence old+1 or global predecessor=old meter pointer**, because unrelated partial headers may intervene. Global header chaining still independently requires immediate predecessor and sequence+1. Initial same-transaction placeholder exception remains exactly limited to original v1 initialization.

For recovery adoption specifically, require old original unavailable/missing-binding/zero-bounds state, matching original empty baseline, exactly this new header and version+1. Deferred acceptance checks require the competitor usage row actually adopted the new snapshot; a header cannot commit without projection adoption. Require no unrelated usage row touched by this recovery transaction as a command property verified by native before/after row comparison; other legitimate operations may update unrelated meters later. The migration must not contain a backfill/update of unrelated usage rows. The entry/snapshot FKs and immutable-history guards remain.

### Births, lineage and totals

For recovery entries, require an exact one-to-one mapping between active entries and newly inserted generation-1 used opening-backed allocations; quantity1, birth operation=header ID, no reservation/current effect, matching resource/tenant. Existing generation-birth FK/validation supplies most of this; deferred completeness adds the mandatory all-active and no-archived birth condition and requires births in the acceptance transaction. Guard header insertion against **pre-existing** competitor lineage; commit-time checks distinguish permitted new births by exact recovery header and creation transaction from forbidden unrelated lineage. Do not write a naive deferred `NOT EXISTS allocations` check that rejects the recovery's own births.

Verified competitor usage must sum live current generations exactly; at acceptance active count used, held0, bounds equal totals. Count above pilot limit10 is accepted as truthful occupancy; capacity table bounds already permit it. Ordinary capacity admission denies new creates while used+held+requested exceeds limit, and archive remains allowed to release occupancy. No lifetime meters change. Original immutable unavailable evidence remains unavailable forever; only current projection becomes verified.

Eager births are mandatory because existing archive's no-allocation fallback explicitly searches for `precutover_inventory`. Do not broaden that fallback to untrusted provenance. Existing opening-backed generation archive path (PR97 lineage SQL) works with a real version-bound future archive receipt/audit and predecessor source version; it does not require a fabricated create effect. Native acceptance must demonstrate archive both immediately after recovery and after normal content edits increment source version.

## Replay, races and failures

| Scenario | Result / invariant |
| --- | --- |
| Same actor/key simultaneous | Workspace/grant lock serializes; winner commits one header, loser replays same receipt without rescanning |
| Different keys, same workspace | First acceptance wins; second sees already recovered and conflicts; one recovery header per grant in SQL |
| Actor/key reused across workspace or enrollment purpose | Identity binding mismatch conflicts; existing actor+operation unique is authoritative; if concurrent insertion races, unique violation rolls back and is mapped by rereading committed binding, never accepted as replay |
| Ownership transfer races | Same workspace fence orders operations; new owner can recover after transfer, old owner rejected if transfer wins; no stale preflight authorization |
| Normal competitor create/edit/archive races | Shared workspace fence orders source change wholly before or after accepted scan; before changes observation; after uses normal accounting/new baseline |
| Storage/generated-output transaction races | Shared workspace/grant ordering serializes safely; recovery never updates storage; after recovery storage still uses its unchanged latest applicable snapshot |
| Scan bound/deadline/source mismatch/proof misuse | Entire transaction rolls back; no accepted header, operation, audit, births or version bump |
| CAS/deferred manifest/source/birth constraint failure | Full rollback; no partially verified meter; retry uses same key and rescans only if no acceptance committed |
| Commit succeeds but response lost | Same-key retry reads durable receipt, no new scan or changes; live summary is fetched separately |
| COMMIT reports failure/connection loss | Do not return success before transaction promise resolves; unknown outcome retains key and same-key replay resolves; do not manufacture compensating deletes |

Lock order is workspace → grant → relevant usage → stable allocation/resource order. Recovery does not acquire the enrollment actor preference/slot lock. If existing general enrollment/terminal paths use actor→workspace or workspace→grant→allocations, recovery must never acquire actor preferences late, and native races must check deadlock behavior. Private permit/completion/backing records are deactivated/consumed in finally on success or failure; replay cannot reuse a live permit. A transaction retry must issue entirely new private objects.

## Alternatives considered and decision

**Dedicated immutable recovery evidence:** introduce recovery headers/entries and a new recovery evidence discriminator/pointer on usage, plus a new allocation-birth backing and archive proof shape. V1 and global-header rules could remain untouched for old evidence; storage would continue pointing at its old global chain. This is structurally distinct and viable, with strong temporal naming and a narrow one-off footprint on the old header chain. Its public command could be just as small. It loses here because allocation births, later archive, usage guard/FKs, replay, hashes and evidence readers all acquire a second representation. A future agent copying a nearby `opening_capacity` path would need to remember an additional backing everywhere. A generic evidence-supertype would reduce duplication but broadens this MVP more than a closed protocol plus applicability rule.

**Chosen successor protocol:** reuses exact immutable-entry births and later archive structure, adds one protocol rather than a second evidence/pointer/birth hierarchy, and makes applicability a derived query over existing snapshots. It accepts a carefully reviewed change to the shared capacity pointer guard. This has better interface depth: one public command hides one familiar evidence/accounting model, and ordinary storage callers need no knowledge of recovery. The global chain is provenance order, not an instruction to mutate every meter.

**Five-meter successor/copy-forward snapshots:** rejected. It can hide application complexity but requires manufactured/copied evidence for unobserved meters, changes their applicable headers and would force unrelated pointer/version changes or another special inheritance rule. It fails the preservation requirement.

**Register collector / replay enrollment / repair on GET:** rejected. Registration already exists, enrollment returns early, and none supplies a genuine explicit current-observation intent or solves SQL completeness/applicability.

## Tradeoffs accepted

- We accept a protocol-aware amendment to shared pointer validation in exchange for retaining one evidence pointer and allocation lineage model. Native later-storage and old-v1 regression checks are release blockers.
- We accept rejecting any prior competitor accounting lineage in exchange for a small, provable MVP eligibility cohort. Broader reconciliation is a separate product operation, not a permissive fallback.
- We accept recording present over-limit occupancy in exchange for truthful totals. The action does not promise new create capacity.
- We accept scan/commit serialization under the existing workspace fence and a finite row/deadline ceiling in exchange for one atomic acceptance with no resumable multi-transaction protocol.
- We accept a new recovery-specific source adapter shape in exchange for keeping storage and v1 caller APIs unchanged; the bounded algorithm must remain one private kernel rather than a copied second scanner.

## Design red-flag screen

The caller has one command, no externally coordinated stages. Ownership remains Identity/Intelligence/Billing by existing knowledge boundaries. Snapshots define applicability; there is no independently synchronized applicable-meter array/table. Private permits and accepted scans cannot be constructed/imported as authority. V1 and recovery are separate semantic variants of one evidence representation, not two public ways to repair. The only new source query/fingerprint definition is Intelligence-owned and reused by scan/SQL validation; v1 historical fingerprints are preserved. Shared scanner refactoring has risk but does not export generic accounting modes. The deep boundary is Billing acceptance, not a sequence of pass-through prepare/collect/save modules.

## Finite native acceptance plan

This is a design acceptance plan, **not executed test evidence**. Run on an isolated native PostgreSQL instance with existing destructive-test database identity guards. Use a dedicated explicitly configured recovery suite and the repository migration harness; never a production URL. Bound each race with barriers, lock/statement timeouts and finite joins. No provider calls, live Clerk action or commercial operation is needed.

1. **Migrations:** install full integrated chain from empty; upgrade a database stopped at pre-recovery source with a real existing storage-only fixture; compare canonical schema/Drizzle mirror. Assert original history/grant/slot/usage rows unchanged by migration. Reject malformed v1 headers just as before.
2. **True observation:** target storage-only grant, original missing-binding/zero competitor snapshot, active+archived rows including rows created after original cutover. Recover as current owner. Assert one current-observation header/competitor snapshot, correct source hashes/manifest/count, active births only, held0, unchanged original cutover/evidence and every unrelated usage column including version/timestamp/pointers. Exact zero active plus archived-only and empty exhausted cases are valid.
3. **Future operations:** hold then settle/cancel ordinary storage allocation after recovery, and run PR95 generated-output terminal used/released flow with actual proof plumbing against the integrated migration set. Storage original pointer remains valid and byte sums reconcile. Archive recovered active competitor using normal current-owner route; repeat with content edit before archive. Assert genuine receipt/audit/version binding, used decremented once, no synthetic create effect; replay archive does not release twice. Ordinary new create after recovery reserves/settles capacity normally.
4. **Replay and concurrency:** same key twice with source adapter call counter; same key after archive returns identical receipt and no scan; synchronized same/different key races; recovery versus owner transfer, competitor source mutation and storage terminal mutation. Exactly one acceptance, legal ordering, bounded completion and no unintended slot/meter changes.
5. **Negative cohort/proof matrix:** absent grant, policy mismatch, non-owner, former owner, active commercial conflict, wrong reason/nonzero lower bound/nonempty original evidence, any pre-existing competitor reservation/allocation/effect/request binding, missing/wrong source pin, fabricated/stale/cross-tx permit, source duplicate/out-of-order rows, cross-workspace evidence, malformed protocol/current-as-precutover backing, skipped row/false exhaustion, bad hash or birth, and changing unrelated snapshot scope. Each fails closed with complete state equality to pre-attempt.
6. **Bounds and failure:** 10,000 rows accepts iff exhausted; 10,001 rejects, deterministic deadline failure, source read exception, failures after header/first birth/usage update, deferred failure at COMMIT, explicit rollback and successful-commit/lost-response simulation. Verify zero partial durable state; committed unknown-outcome retries replay. Test current count11 accepts, blocks another create, then archive releases room. Test v1 initialization and unrelated unavailable-meter conservative arithmetic still work.

Each group is finite and belongs in one native suite plus existing migration/terminal/competitor regression suites, with ordinary typecheck for the new ports. A browser pass can verify explicit button/disclosure/pending/retry/summary refresh, but it does not replace native SQL/race acceptance. Report skips as gaps rather than passing them as proof.

## Integration, open questions and risks

- PR95 terminal migration and PR97 competitor lineage both used `0020` on separate branches. **No migration number is reserved by this proposal.** Before implementation, the coordinator must reconcile the actual merged journal/order and generate a new forward migration against the integrated head. Never rewrite an already applied migration, drop either branch's proof guards, or treat one `0020` as both changes. Test clean install and upgrade with both capabilities present.
- The cohort restriction must be checked against the real intended storage-only fixture before coding. If it contains genuine competitor lineage or nonzero conservative bounds, this candidate correctly refuses it; that would require a new reconciler design rather than widening conditions ad hoc.
- Shared pointer validation is the greatest implementation risk. The reviewer must verify same-pointer live arithmetic stays live, successor adoption is snapshot-exact, global predecessor remains global and per-meter predecessor becomes applicable. A simple `latest header` rename is insufficient.
- Canonical current source SQL/function ownership and native query plans need confirming before implementation. The 10,000-entry/200-page protocol must remain bounded at both application and SQL acceptance boundaries.
- A read-only report cannot establish native migration validity, race freedom, real owner UI reachability or provider readiness. This proposal claims none of those results.

## Synthesis decision

This is candidate 1's independent choice, not the arena's winning decision. Prefer the closed successor protocol plus per-meter applicability for the reasons above. The coordinator fills the cross-candidate base/graft decision after comparing finished artifacts.

## Next implementation step

After architecture synthesis, first build native failing fixtures for competitor-only successor adoption followed by unchanged-pointer storage mutation, then implement the protocol-aware SQL guard/completeness changes and narrow transaction command against those invariants.
