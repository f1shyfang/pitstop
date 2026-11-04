# Candidate 2: a dedicated current-inventory recovery receipt

## Problem and scope

Recover the existing grant in the same workspace when competitor capacity was unavailable because its source binding was missing. A current scan establishes current occupancy; it does not establish enrollment-time inventory, historic requests, or reservations. The current owner deliberately accepts that observation. Original enrollment, its permanent slot, cutover, original evidence, all other meter rows, and their future operation must survive unchanged.

This candidate prefers dedicated immutable recovery evidence, separate from the opening-header chain. It is a deliberate competitor-only MVP capability, not a generic reconciliation platform. Commercial payments, suppliers, advanced Identity, restore, provider calls, another grant/slot, backcharges, and historical repairs remain deferred.

Grounding: the supplied architecture report and its grant/SQL reports, plus targeted read-only inspection of Identity enrollment, Billing usage and generation guards, Intelligence source adapter, and the competitor archive migration. Repository HEAD is `be5c0c21c0c7d5797060c1ca78cf68c9ac3ec105`; grounded product behavior is at `3a4840f717eeed6110aa4d8f16aa8774cad4d645`. No source, DB, provider, or external account was changed. This file is a sketch, not runtime evidence. The architect/how/arena runner instructions were read; their prior grounding and orchestrated parallel candidates are reused rather than recursively spawning more workers.

## Usage, written first

Owner-facing summary GET remains read-only. For a candidate grant it explains: “Competitor usage is unavailable. Recover usage from current inventory.” An explicit “Recover competitor usage” button submits a fresh operation UUID. The disclosure says current active competitors count toward the existing limit, existing history is retained, and no previous requests are charged. A successful response shows the accepted active count, observation timestamp, and whether the current limit is exceeded. It must not say that these resources existed when the pilot began. Reload displays the current summary; the recovery receipt remains accessible as historical evidence.

### HTTP owner action

Proposed dedicated route: `POST /api/billing/workspaces/[workspaceId]/pilot/competitor-recovery` with a strict body containing only `operationId`. Apply existing authenticated mutation/origin guards and verified-actor requirements. Transport parser and response serialization stay at the boundary.

```ts
// Route: no transaction, collector, header or backing types escape here.
const command = parseCompetitorRecoveryRequest(await request.json());
const result = await recoverWorkspaceCompetitorCapacity(
  await requireVerifiedActor(request),
  parseWorkspaceId(params.workspaceId),
  command.operationId,
);
return serializeRecoveryResult(result);
```

### Owner use case and Billing boundary

```ts
// Identity owns authorization and genuine intent; Billing owns acceptance.
return db.transaction(async tx => {
  const owner = await requireWorkspaceInTransaction(tx, actor, workspaceId, "owner");
  const intent = await recordCompetitorRecoveryIntent(tx, owner, operationId);
  return pilot.recoverCompetitorCapacityInTransaction(tx, owner, intent);
}); // Resolve to HTTP success only after COMMIT, including deferred checks.
```

### Retry and read

```ts
// Same command after a lost response: no second scan, birth, or slot use.
const receipt = await recoverWorkspaceCompetitorCapacity(actor, workspaceId, operationId);
// Existing summary consumer still uses the ordinary meter projection.
const summary = await pilot.readWorkspaceSummary(owner);
renderCompetitors(summary.meters["intelligence.competitors"]);
```

The successful operation response is the immutable acceptance receipt, not a fresh summary disguised as replay. A later archive can change current usage while replay still reports “accepted 4 active competitors at T.” Current summary is fetched separately. No caller must sequence scan/prepare/commit APIs or supply meter, policy, source hashes, quantities, cutover, or proof.

## How the existing system constrains this shape

Identity's workspace row lock is the current-owner fence and the same lock normal competitor mutations use. Billing rechecks that owner, locks the grant, and persists accounting. Intelligence owns source rows and fingerprints. Billing's private object-identity permits, cursor tracking, proof consumption and completion seal own scan authority. An exported TypeScript shape alone conveys no authority.

Enrollment replay returns a matching existing grant before collection. Therefore recovery needs another explicit intent. Opening v1 has five mandatory snapshots and `precutover_inventory` semantics. Its usage guard selects the globally latest header; adding only a competitor header would strand storage's next update. Allocation generations preserve birth evidence; inventing create receipts or overwriting existing generations would break that history. The competitor archive migration has a narrowly guarded first archive of opening-backed occupancy and needs an explicit additional recovery-backed branch here.

## Shape and data structures

### Public domain types

Names below are proposed, not declarations of existing exports. Existing IDs, transaction, actor, workspace and numeric primitives should be reused where available. Brand constructors stay at trusted boundaries.

```ts
type RecoveryOperationId = Brand<string, "RecoveryOperationId">;
type CompetitorRecoveryId = Brand<string, "CompetitorRecoveryId">;
type CurrentOwnerRecoveryIntent = Opaque<{
  workspaceId: WorkspaceId;
  actorId: UserId;
  operationId: RecoveryOperationId;
  purpose: "pilot.competitor-current-inventory-recovery";
}, "IdentityRecoveryIntent">;

type CompetitorRecoveryReceipt = Readonly<{
  recoveryId: CompetitorRecoveryId;
  workspaceId: WorkspaceId;
  grantId: PilotGrantId;
  operationId: RecoveryOperationId;
  observedAt: Date;
  acceptedAt: Date;
  activeCompetitors: NonnegativeSafeInteger;
  archivedCompetitorsObserved: NonnegativeSafeInteger;
  limitAtAcceptance: NonnegativeSafeInteger;
  overLimitAtAcceptance: boolean;
}>;

type CompetitorRecoveryResult =
  | { status: "accepted" | "replayed" | "already_recovered";
      receipt: CompetitorRecoveryReceipt };
// Domain errors: forbidden, no_grant, policy_conflict, ineligible_baseline,
// unexplained_accounting_lineage, operation_conflict, scan_unavailable,
// scan_budget_exceeded, retryable_conflict. No successful partial acceptance.

function recoverWorkspaceCompetitorCapacity(
  actor: VerifiedActor, workspaceId: WorkspaceId, operationId: RecoveryOperationId,
): Promise<CompetitorRecoveryResult> { throw new Error("not implemented"); }

interface PilotPort {
  recoverCompetitorCapacityInTransaction(
    tx: AppTx, owner: WorkspaceContext, intent: CurrentOwnerRecoveryIntent,
  ): Promise<CompetitorRecoveryResult>;
}
```

Public return values contain domain facts. Wire dates and HTTP statuses are chosen only by serializers. Identity must persist/revalidate the operation purpose and canonical payload, not merely manufacture an opaque object.

### Billing-owned persistence

Add `billing_pilot_competitor_recoveries`: one immutable accepted row per grant, with composite workspace/grant scope, source opening-header/sequence and usage version, original unavailable reason, actor, Identity operation, recovery audit, policy tuple, closed protocol `competitor-current-inventory-v1`, collector source pin/hash, capture interval, source manifest/root, active and archived counts, and transaction identity. Unique grant, unique operation scope, unique audit; append-only with delete/update rejection. The canonical accepted receipt is derived from this row, with any response fields requiring historical values stored explicitly. `accepted_at` is acceptance-write time, not a claim to know exact PostgreSQL commit time.

Add immutable `billing_pilot_competitor_recovery_entries`: recovery/workspace/grant scope, contiguous ordinal, unique source competitor UUID, exact source version/fingerprint, classification `active` or `archived`, and quantity fixed at one. Active contributes one current used unit; archived contributes zero current occupancy. No receipt or reservation columns: absence is structural and cannot be filled with fictitious requests. The manifest includes archived entries to prove full source coverage. An archived observation gets no allocation birth.

Add nullable `competitor_recovery_id` to `billing_pilot_usage`, composite FK to the accepted recovery. CHECK restricts it to the competitor capacity meter. Keep the existing opening-header ID/sequence as the immutable historical origin when this pointer is present. The recovery ID becomes the current competitor baseline authority; it is not encoded as an opening header ID. Recovery must not append any opening header.

Add generation backing `recovery_capacity`, nullable recovery ID and recovery-entry ordinal. A closed three-way backing CHECK requires exactly one evidence family:

- opening backing: existing opening fields only;
- reservation backing: existing reservation fields only;
- recovery backing: competitor-only recovery entry fields only, no opening or reservation pointer.

The allocation's ordinary stable identity and current-generation pointer remain unchanged in shape. Recovery births only new generation 1, quantity one, state used, no current effect, birth operation equal to the recovery ID, from an exact active entry. Unique recovery-entry birth FK/index prevents duplicate occupancy. Recovery-entry births occur only in the acceptance transaction; future resource creation uses the existing reservation-backed path. Recovery evidence is not permission to mint new generations later.

These structures directly serve all dominant access patterns: replay by operation, already accepted by grant, summary by usage row, exact birth by recovery/ordinal, archive by allocation current generation, manifest validation by ordered entries, and complete source comparison by workspace/source UUID. No cache or secondary “current recovered usage total” table is required.

### Private scan authority

Use one Billing-owned bounded scan engine with a closed internal purpose union, preserving v1 behavior byte-for-byte. Do not create a parallel Intelligence-to-SQL acceptance route.

```ts
type ScanPurpose =
  | { kind: "initial_opening"; headerId: OpeningHeaderId; cutoverAt: Date }
  | { kind: "competitor_recovery"; recoveryId: CompetitorRecoveryId;
      meter: "intelligence.competitors"; observationStartedAt: Date };

// Not a public constructor. WeakMap state binds exact tx, active lifetime,
// collector/source pin, workspace, purpose, budget, cursors and consumed proofs.
function issueScanPermit(tx: AppTx, scope: PrivateScanScope): PrivateScanPermit;
function collectCompetitors(tx: AppTx, permit: PrivateScanPermit): Promise<SealedScan>;
function acceptRecovery(tx: AppTx, scope: LockedEligibleGrant, scan: SealedScan): Promise<CompetitorRecoveryReceipt>;
```

Intelligence's source reader accepts only a validated competitor permit for either closed purpose. It retains the same UUID-keyset page mechanism and source fingerprinting. Billing handles purpose-specific classification/backing and proof encoding, not Intelligence. `current_inventory` is never routed through v1's `precutover_inventory` constructor. Reuse mechanics (bounds, exact stage progression, duplicates, manifests, source hashes), not a misleading original-cutover semantic wrapper. A permit from another transaction, completed permit, manufactured lookalike, mismatched source hash, unsupported stage, or replayed proof fails.

Finite MVP budget: 200 rows/page, 10,000 source rows including archived, 50 returned data pages plus the bounded exhaustion check, 10-second total collection deadline, and DB transaction/statement timeouts under the enclosing request budget. At the boundary use an extra source row to distinguish exactly 10,000 exhausted rows from 10,001; never mark exhausted at a row/page cap. Bounds are server-owned constants; exceeding them rolls back. These limits are a concrete initial proposal to verify with the native runner, not new client options.

## Module map

| Owner / location | Responsibility |
| --- | --- |
| Dedicated pilot competitor-recovery route, adjacent to existing pilot route | Strict request/response shape, auth/origin guard; one use-case call |
| Identity `application/pilot-recovery.ts` and `infrastructure/pilot-recovery.ts` | Exact recovery purpose/disclosure, operation payload hash, current-owner workspace fence, transaction and committed result boundary |
| Billing existing pilot port/service and repository | One complete recovery capability; grant/usage eligibility, private scan authority, immutable evidence, allocation births, CAS and replay |
| Billing domain recovery policy helper | Pure eligibility classification and count arithmetic; no SQL/HTTP |
| Intelligence existing capacity evidence adapter | Current source reads/fingerprints under validated permit; no accepted totals or grant writes |
| Existing pilot composition | Installs actual pinned collector; no route importing Intelligence repository |
| Billing canonical SQL / schema mirror / forward migration | All pointer, birth, immutable evidence, manifest and archive proof invariants |
| Existing pilot summary UI | Owner-only explicit action and truthful accepted-observation message |

Normal competitor admission, prepared owner-capacity views, allocation readers, and archive command construction must carry the closed baseline/backing union internally. They must never infer “opening-backed” from a null reservation ID or substitute the historical usage opening pointer for a generation’s recovery entry. The ordinary summary still exposes current verified totals without storage representation details.

The normal call chain stays route → Identity transaction → Billing capability. The collector is a real ownership boundary, not another pass-through service. No external caller can import a permit issuer or raw acceptor through the module's public exports. Existing boundary lint/import rules should enforce this; if absent, add focused restricted-import rules rather than assuming `server-only` prevents internal imports.

## Eligibility and transaction pseudocode

Take workspace → grant → competitor usage → allocation locks in stable order. Do not take the actor slot-allocation lock. All normal source mutation writers must keep the same workspace fence. Ownership transfer serializes on that row.

```text
begin transaction
  lock workspace; verify verified actor is its current owner
  record/verify genuine Identity recovery intent with canonical payload
  lock existing grant and competitor usage
  reject same operation with different purpose/workspace/actor/payload
  if matching accepted operation: return historical receipt (no scan)
  if another accepted recovery for grant: return already_recovered receipt (no scan)
  validate installed policy tuple and exact initial opening provenance
  require original/current competitor baseline unavailable: missing_source_binding
  require used/held null, lower bounds zero; pointer still original sequence 1
  require no accepted successor/opening reconciliation for this grant
  require no competitor allocation of any state/generation, capacity effect,
          capacity request binding or competitor reservation line for this grant
  require original competitor snapshot/entries have no counted resource evidence
  lock/validate the zero accounting cohort; never erase or reclassify it
  issue tx-bound current-observation permit; collect exhaustive source inventory
  classify active/archived and compute sealed manifest under finite bounds
  insert recovery audit and immutable recovery/entry rows
  seed one exact recovery-backed used allocation generation per active row
  CAS competitor usage: recovery_id set, verified used=active count, held=0,
      exact lower bounds; version+1; historical opening pointer unchanged
  persist receipt as part of immutable recovery record
  force/check relevant deferred constraints before transaction returns if useful
commit (deferred checks may still fail here)
only now send successful response
```

Storage-only is an accounting eligibility term: a verified storage baseline and the specified missing competitor baseline, not “the workspace has no other inventory.” Other meters are neither remeasured nor repaired. Reject inconsistent original header/policy or unknown unavailable reasons. Exact zero competitor accounting cohort is intentionally conservative; an unexplained released allocation, outstanding hold, or old reservation is ineligible even if current active count happens to equal a guessed sum. Original snapshot may have ordinary unavailable markers but no counted competitor resource entries. A source row created after enrollment is eligible and labeled current inventory. A different current owner is eligible; the original grant issuer does not get ongoing recovery authority.

Recovery accepts truth even above the competitor limit (e.g. 12 active against 10). It grants no new allowance: normal creates are denied until occupancy falls below the policy threshold, while archives release occupancy. Arithmetic uses existing integer-safe units; no count truncation, clamping, or backcharge to lifetime meters.

## SQL-enforceable invariants

The SQL is a forward change, with canonical schema and TypeScript mirror kept in parity. Existing v1 validators keep their current semantics. No existing migration is edited and no migration number is reserved.

1. **Scope and immutable acceptance.** Composite FKs bind recovery, usage, entries and generation to exact workspace/grant/meter. Recovery and entries reject UPDATE/DELETE. Grant uniqueness makes acceptance one-shot. Header-insert guard verifies current owner, supported purpose/protocol/policy, exact genuine Identity operation and registered recovery audit proof. It checks source origin points to the existing initial unavailable snapshot, not arbitrary evidence. Creation transaction must equal the acceptance transaction.
2. **Eligibility before births.** An insert-time recovery guard takes workspace/grant/usage locks and checks the original/current null totals, zero bounds, missing-source reason, unchanged initial pointer, no successor and absent competitor accounting cohort. This runs before new births. Deferred checks separately validate exactly the births attributable to this receipt, so they do not incorrectly reject their own inserted allocations as pre-existing lineage. Reservation/capacity writers already use the workspace/grant fence; tests must prove that holds cannot slip around it.
3. **Exhaustive truthful evidence.** Deferred checks prove contiguous ordinals, unique source IDs, exact manifest/hash/counts and sealed exhausted stage. At acceptance compare persisted entries against the current workspace source rows with both anti-joins: no omitted source row and no extra entry; exact version/archive classification/quantity and canonical fingerprint. SQL canonical fingerprint computation must match the existing Intelligence formula using fixed test vectors; generic JSON serialization is insufficient. Run these checks while the shared workspace fence is held. Fingerprints and source pins prove which adapter/rules observed the rows, not enrollment-time existence.
4. **Birth completeness.** Every active entry has exactly one generation-1 used recovery-backed allocation, every such birth maps to an active entry, archived entries have none, and no recovery-backed birth is allowed outside the acceptance transaction. Validate producer/resource kind/ID, quantity, state, no effect, birth operation, current generation and row versions. Existing opening/reservation birth rules remain separate and unchanged. Prevent later changes to birth backing or recovery pointers in generation transition guards.
5. **Projection authority.** Split the capacity evidence validation into mutually exclusive branches. For competitor with no recovery ID, retain the existing v1 path. The only null→recovery transition requires this acceptance transaction, exact old eligibility, original opening fields unchanged, verified count equality to receipt and exact live allocation sum, CAS +1. For a non-null recovery ID, it can never change or become null; workspace/grant/policy/original opening fields remain fixed. Later competitor projection updates retain that baseline and use the ordinary current allocation sums; they are not required to equal the historical receipt count. Reject non-competitor recovery pointers and all lifetime recovery pointers. Unrelated capacity rows continue through the unchanged global-latest-opening rule; since no opening header was appended, their next storage update remains valid.
6. **Normal archive is evidence-bound.** Extend only the no-current-effect first-archive branch to recognize `recovery_capacity`. Require the generation's exact active recovery entry, resource ID, immutable source version, previous actual resource version >= observed version, current version=previous+1, and the ordinary current-owner/current archived source row/real archive request receipt/audit checks. Edits between observation and archive are allowed; invented previous versions and bare caller declarations are not. No create effect or create request is synthesized. After the first archive the ordinary released-generation rules apply; restore stays unsupported.
7. **Effect proof compatibility.** Recovery archive effects need closed, versioned proof encoding binding recovery ID and entry ordinal. Existing v1 opening/reservation proof bytes and hashes remain unchanged. Use the recovery encoder only for recovery-backed generations; extend request-binding verification consistently. Find every `opening_capacity`/backing switch, birth invariant, effect proof builder, validator and serializer before implementation; exhaustiveness checks should catch omitted cases. Merely widening the enum without these branches is incorrect.
8. **Live arithmetic remains authoritative.** Preserve all existing allocation sums and generated-output storage contributions in the common arithmetic portion of usage validation. No recovery trigger updates another usage row, grant, slot, lifetime counter, source row or immutable opening row. App code changes exactly the competitor row. Before/after native evidence verifies all other usage fields, totals, versions and pointers byte-for-byte, as well as grant/slot and original evidence.

The dedicated pointer is an intentional closed exception at the baseline authority boundary, not a permissive bypass. Future generic reconciliations must either explicitly support this baseline or reject it; the MVP does not silently replace a recovered baseline through opening successors.

## Replay, concurrency and failure

- **Exact replay:** current-owner authorization always runs first. Same persisted intent and accepted operation returns the stored historical receipt without scanning. Actor/operation payload reuse with changed semantics conflicts. A former owner cannot retrieve the receipt through POST after transfer.
- **Different operations race:** workspace lock serializes; first commit wins unique grant acceptance. The loser observes that immutable acceptance and returns `already_recovered` without rescanning or writing usage. Its genuine Identity intent may remain recorded in that successful transaction, but it creates no second recovery audit or receipt.
- **Source create/archive/edit races:** normal writers serialize on workspace. A source mutation committed before the recovery lock appears in the scan; a mutation waiting behind it uses recovered verified accounting afterward. An owner transfer similarly determines which owner gets authorized. Direct SQL source writers must adopt the fence; runtime design does not claim to serialize unsupported bypass writers.
- **Collector absent/broken/pin mismatch/incomplete/over budget:** reject and rollback intent, audit, births and projection. Do not persist an unavailable recovery that blocks a later retry. Existing unavailable baseline and storage state remain intact.
- **Unique/CAS/serialization failure:** roll back everything; use the same operation ID on retry. Do not retry a scan internally while retaining stale permit/proofs. A bounded whole-transaction retry may reread eligibility; otherwise return a retryable conflict.
- **Deferred constraint/COMMIT failure:** transaction promise rejects; emit no accepted body, no success event and no cache update beforehand. Retrying either finds no receipt and safely starts again, or finds the complete committed receipt after an ambiguous network outcome. There is no external effect/outbox that can escape rollback.
- **Process death:** before commit leaves nothing durable; after commit but before response is ordinary exact replay. Identity operation and Billing receipt share the DB transaction; no persistent “running” lease needs repair.
- **Operational rollback:** before deployment/acceptance, reverting code is routine. After a receipt is accepted, rollback to a reader/writer that cannot understand `recovery_capacity` is unsafe. Roll forward fixes, keep schema additive, or disable the new action while retaining compatible ordinary archive/summary code. Do not delete evidence, undo occupancy or decrement usage to fake a rollback.

## Alternatives considered and preference

### Closed successor protocol with per-meter applicable-header selection

This is a viable alternative: a new closed current-observation header with competitor-only completeness, truthful current-inventory entry provenance, and `latest applicable header` selection rather than global latest. Usage points to that new header; existing `opening_capacity` births can reuse entry identity. It offers a more uniform evidence model and avoids a third generation backing family. The public caller API can be equally small.

It loses this candidate's preference because its correctness change reaches the generic baseline selection rule for every capacity update, including later storage/generated-output operations. “Latest” now means per-meter applicability; pointer transitions must follow the last applicable predecessor rather than global consecutive sequence. A maintainer copying v1 full-header assumptions or a query selecting global max can break unrelated meters. It is appropriate if general multi-meter reconciliation is imminent, but that platform is deferred here. It can still be a better overall arena choice if the cost of adding a backing family proves larger in real implementation.

### Dedicated recovery evidence (preferred)

Recovery acceptance does not participate in original-cutover headers at all. Other meters keep the exact existing baseline authority, and storage remains on its old valid global latest header. The narrow current-observation semantics are visible in names, FKs, generation backing and first-archive proof. Complexity stays behind the same one-call API.

The cost is substantial but bounded: two new immutable tables, one additive usage pointer, recovery birth fields/backing, one explicit competitor evidence branch, and archive/effect proof support. This is not fewer SQL statements. It is a smaller semantic blast radius for a one-shot competitor capability, per boundary discipline and subtract-before-you-add. It intentionally does not build a general alternate evidence ledger for every meter.

### Recollect through enrollment or rewrite v1

Rejected: neither makes current observation truthful, and enrollment replay is intentionally not mutation recovery. Five fresh snapshots also churn unrelated pointers/versions. Copying another meter's snapshot into a fresh header merely to satisfy v1 is unaudited evidence fiction. Dropping the latest-header guard without replacement loses accepted-baseline authority.

## Design red-flag screen

- One public mutation completes the whole action; no stage options leak to callers.
- One Billing scanner/proof authority; Intelligence remains sole source owner.
- One mutable usage row is the current accounting source of truth; receipt totals are explicitly historical.
- Closed backing union makes missing runtime/SQL cases visible; no optional fields that are “always set” through casts.
- No generic repository wrapper forwards a recovery command through several layers.
- SQL and TypeScript necessarily express shared cross-boundary invariants; migration/schema parity and proof test vectors make disagreements fail checks rather than relying on hand-synced prose.
- A deliberate one-shot alternate baseline exists only for competitors; this is accepted domain complexity. Adding another recovered meter requires a new design rather than a widened string union.

## Finite native acceptance gates

These are the required proof package, not claims that tests have run. Stop after one complete passing set unless a change or failure justifies repetition. Use isolated PostgreSQL and the native app/browser harness; no production DB or providers. Record pin, applied migration manifest, commands, native responses and before/after row snapshots.

1. **Migration integration:** on a fresh isolated DB apply the complete actual ordered chain, then on an existing storage-only grant DB apply only the forward change. Resolve PR95 terminal `0020_generated_output_terminal.sql` versus PR97 competitor `0020_pilot_competitor_archive_lineage.sql` collision by inspecting their eventual merged ancestry/journal and replaying both actual function changes. Reserve no migration number now. Verify source SQL/Drizzle mirror parity and previous archive/terminal tests.
2. **Happy path:** enroll using a genuine owner intent with storage bound/competitor missing. Create deterministic pre-existing active+archived source fixture rows without claiming provider proof. Install the real pinned Intelligence collector; recover through the native owner POST. Expect one receipt, complete current source manifest, used=active, held=0, one generation per active row, no archived occupancy, no new grant/slot/lifetime usage. Include source created after enrollment to prove current semantics.
3. **Preservation and future storage:** snapshot every other usage column, grant/slot, original opening evidence and source rows before/after acceptance; exact equality. Then run one real ordinary storage held→used→released path and, with PR95 integrated, generated-output terminal settlement on the same grant. Check original storage pointer remains valid, storage version advances only for its own operation, exact bytes and original credits settle, and no stale-header error occurs.
4. **Competitor continuation:** edit a recovered active row then archive through the ordinary native API. Assert one real archive receipt/audit/effect with recovery proof, used decreases once, replay archive has no duplicate release, and immutable recovery count/version stays historical. Create a new competitor normally afterward; verify real reservation-backed birth/admission and archive. Test already-archived observed rows retain ordinary idempotent behavior without fabricated births. Restore remains refused.
5. **Quota:** recover exactly zero and over-limit active inventories; zero needs genuine exhausted scan, over-limit stays truthful and blocks new creates while archive remains possible. No zero fallback or clamp.
6. **Authorization/eligibility:** non-owner, former owner after transfer, wrong workspace, absent grant, policy mismatch, unknown unavailable reason, nonzero lower bounds, changed opening pointer, any competitor allocation/reservation/effect lineage: all fail with no partial writes. New current owner can recover an otherwise eligible original-owner grant; no slot lock/reallocation.
7. **Replay/races:** same UUID twice, lost-response retry after a real commit, different UUIDs concurrently, source mutation versus recovery, ownership transfer versus recovery. Expect one accepted receipt/cohort and coherent before-or-after source membership; no second scan on exact replay and no lost usage.
8. **Failure/SQL attacks:** force failure after entries, after births, after projection update, and at a deferred commit check. Retry same UUID successfully. Inject malformed scope/hash/manifest, missing/extra row, forged tx permit, non-exhaustion, source pin mismatch, archived allocation birth, recovery birth after acceptance, recovery pointer on storage, pointer swap/removal and forged archive predecessor. Every attack rejects atomically. Test exact 10,000 versus 10,001 rows and a deadline failure.
9. **Native UI:** current owner sees explicit action, completes it, refreshes into verified summary and historical observation wording; repeated action/retry does not change history. Read-only GET has no scan/write side effect; non-owner cannot invoke. Retain one browser trace and API/SQL evidence bundle, then run prescribed isolation cleanup.

## Synthesis decision

Candidate 2 chooses dedicated immutable recovery evidence for the bounded MVP because it keeps original-cutover history and unrelated baseline selection intact. No other candidate has been read or grafted here. The arena coordinator owns the final comparison and synthesis.

## Tradeoffs accepted

- We accept another closed generation backing family in exchange for truthful observation evidence outside original-cutover headers.
- We accept rejecting any pre-existing competitor accounting lineage in exchange for a provable one-shot birth cohort without rewriting history.
- We accept an explicit competitor-only baseline branch in exchange for leaving generic capacity applicability and future storage semantics unchanged.
- We accept failing an oversized source scan in exchange for bounded lock duration and atomic completeness.
- We accept historical receipt results on replay in exchange for deterministic idempotency; callers fetch current usage separately.

## Open questions and risks

- Can the implementation cover every backing/proof switch without changing existing v1 proof bytes? The exhaustive import/backing audit and old/new test vectors resolve this before rollout.
- Does any legitimate competitor source writer bypass the workspace fence? Enumerate all writers before acceptance; a bypass must be fixed or recovery remains unavailable, not excused by transaction isolation.
- Does the selected scan budget fit native app request/transaction limits with 10,000 rows? Benchmark once in isolation and choose lower server constants if needed; never weaken completeness to meet a timeout.
- Has the resolved PR95/PR97 migration chain retained both independently changed SQL functions and correct journals? Fresh install plus representative upgrade is the required evidence.
- Will future generic reconciliation need to supersede a recovery baseline? That is outside this MVP; reject unsupported pointer replacement until designed explicitly.

## Next implementation step

After the arena selects a shape, build the immutable evidence/birth/projection SQL contract in a forward migration against the reconciled actual migration chain, proving same-grant future storage and first archive before wiring the HTTP action.
