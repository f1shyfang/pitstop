# Billing research contract seams — 2026-11-05

Read-only interface-freeze input for Root, grounded in current recovery checkout and `/tmp/mvp-research-pilot-design-judgment-20261105.md`. Only this report authored; no source/index/DB/process/provider changes or tests. This proposes implementation, not acceptance.

## Freeze recommendation

Keep `PilotPorts.reservePilotActionInTransaction(tx, context, command)` and its existing generic command/receipt unchanged. Add a separate narrow `PilotResearchPorts` interface to application contracts, constructed by Billing runtime and bound at the shared composition root. Do not add research optional parameters to generic reserve, expose caller-selected reservation UUIDs, or pass verified settlement lines to a public method.

Proposed exact signatures (all referenced existing types retain current definitions):

```ts
declare const preparedResearchBrand: unique symbol;
export type PilotPreparedResearchReservation = Readonly<{
  [preparedResearchBrand]: true;
  reservationId: string;
  grantId: string;
  workspaceId: string;
  operationId: string;
  jobId: string;
  policyHash: string;
  intentHash: string;
}>;

export type PilotResearchReservationInput = Readonly<{
  operationId: string;
  jobId: string;
  idempotencyKey: string;
  canonicalIntent: string;
}>;

export type PilotResearchPreparation =
  | Readonly<{ kind: "replay"; receipt: PilotReservationReceipt }>
  | Readonly<{ kind: "prepared"; prepared: PilotPreparedResearchReservation }>;

export interface PilotResearchAdmissionScope {
  prepareInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    input: PilotResearchReservationInput,
  ): Promise<PilotResearchPreparation>;
  commitInTransaction(
    tx: AppTx,
    owner: WorkspaceContext,
    prepared: PilotPreparedResearchReservation,
  ): Promise<PilotReservationReceipt>;
}

export interface PilotResearchTerminalScope {
  settleInTransaction(
    tx: AppTx,
    capability: ServiceCapability,
    command: PilotEvidenceSettlementCommand,
  ): Promise<PilotSettlementReceipt>;
}

export interface PilotResearchPorts {
  withAdmissionInTransaction<T>(
    tx: AppTx,
    owner: WorkspaceContext,
    run: (scope: PilotResearchAdmissionScope) => Promise<T>,
  ): Promise<T>;
  withTerminalInTransaction<T>(
    tx: AppTx,
    capability: ServiceCapability,
    locator: Readonly<{ reservationId: string; producerOperationId: string }>,
    run: (scope: PilotResearchTerminalScope) => Promise<T>,
  ): Promise<T>;
}
```

The admission wrapper **locks/revalidates before invoking `run`**, unlike the current first-owner wrapper whose prepare method takes the locks. Prefix: current owner workspace → installed policy check → active grant → `intelligence.research` usage. Only then may Intelligence lock its receipt/state/semantic predecessor/target/config/job rows in its frozen stable order. `prepare` may be called after those producer reads and before producer inserts, without reacquiring earlier locks. Billing supplies producer=`intelligence`, `jobOrResourceId=input.jobId`, exactly one line `{meter:"intelligence.research",units:"1"}`. Validate jobId as canonical UUID in this specialized entry even though generic reserve currently allows arbitrary bounded resource text. `canonicalIntent` must be canonical, content-free producer intent (no retained raw query/excerpts); Billing retains its existing canonical JSON validator/hash, while Intelligence validates protocol/plan identity.

A single prepared allocation per scope is sufficient. Exact durable replay returns an existing receipt and allocates nothing; Intelligence must also check its exact persisted receipt/manifest and tombstone, not infer route replay from Billing alone. New flow: prepare → job/manifest/closed child family and producer receipt inserts using prepared UUID → Billing commit inserts reservation/line, mutates usage, appends Billing audit → producer audits/outbox. Producer FKs requiring the reservation are deferred. No producer resource/receipt writes after the first audit; ledger statements within Billing's commit retain existing accounting order. Wrapper must reject successful callback return with an unconsumed prepared token; deferred SQL guards remain required for caught errors or direct SQL.

## Private authority and lifetime

Use the existing first-owner pattern (`pilot-repository.ts:220–250,356–369,1050–1070`) but a **separate** module-private WeakMap. Key is frozen token object identity; public fields are locator views, never trust. Record owns exact `AppTx` reference, callback scope object, current workspace/actor identity, grant/policy, operation/job/idempotency/validated canonical intent/hash, fixed lines, usage version/snapshot, server `randomUUID()`, active/consumed state. Do not export constructor, map, internal lock witnesses or a way to register caller-created tokens. Compare actual supplied tx and actor/workspace against the record. Reject foreign tx, foreign owner, copied/cast/serialized token, second preparation/consumption, or callback-escaped use. Close scope in `finally`; consume before attempted persistence so caught failures cannot reuse it. Do not let the same scope perform overlapping commits. A later invocation can only replay through durable identities.

A token is not a trusted producer proof or COMMIT receipt. SQL deferred completeness is what prevents committed sidecars without holds or holds without required producer families. No nested transaction or new DB connection. Captured usage snapshots must not be reused after unrelated same-AppTx quota writes: check locked usage version immediately before arithmetic/apply or reload already-locked usage and rerun admission. This is necessary even though other transactions cannot pass the workspace fence.

## Exact extraction seams in current reserve

`pilot-repository.ts:4303–4527` currently does everything in one function. Extract private helpers, retaining one shared implementation:

1. Current identity/grant/policy authorization (`4308–4334`) and sorted lifetime usage locking/validation (currently after replay lookup) become prefix helpers. Generic wrapper retains member authorization and active-grant requirement; research wrapper requires owner. Research locks only its fixed lifetime meter. No actor enrollment lock.
2. Command/line/canonical intent/identifier validation and exact replay/conflict checks (`4336–4416`) become normalized input + nonlocking replay helpers. Existing reservation/line replay SELECTs are nonlocking; they do not acquire reservation row locks before producer rows. Preserve the generic active-grant-before-replay behavior, policy/hash comparison, line sorting, idempotency conflict and duplicate operation conflict.
3. `admitPilotHold`, insertion, usage delta and receipt assembly (`4457–4517`) become one private commit helper taking normalized input, locked prefix and an internally allocated optional ID. Generic reserve allocates internally or preserves DB default allocation; research passes only the UUID from its private record. No new public ID option. Recheck current locked totals to avoid stale same-tx arithmetic. Preserve `knownHeldLowerBound`, version and updatedAt mutations.
4. Extract current `billing.pilot.reservation_held` audit append (`4518–4527`) as a private helper, called exactly once after reservation/line/usage mutations. Generic wrapper still returns only after its audit. Research commit occurs after producer-family/receipt writes and also returns only after Billing audit. No audit callback supplied by Intelligence can replace Billing's audit.

Do not mechanically reorder the generic early replay path to quota-limit-check already accepted work. Shared helpers can be called in different safe sequences: generic replay retains existing behavior; research prelock validates policy/meter shape before producer work but calls `admitPilotHold` only for genuinely new preparation/commit. A full meter must still permit exact replay.

## Terminal prefix and verifier seam

Current `settlePilotActionInTransaction` (`4565–4890`) has the right internal sequence: nonlocking locator → service workspace → grant → sorted usage → registered producer verifier → reservation/line locks → `applyVerifiedPilotSettlementLine`/evidence → system audit. Extract its prefix into a private `LockedPilotSettlement` record and its remainder into one shared `settleWithLockedPrefix` helper. The generic entry calls both immediately, unchanged externally. Research `withTerminal` calls prefix first, verifies producer intelligence and exactly the research line, then invokes producer callback; scoped settle invokes the same registered verifier/remainder **without restarting the earlier lock acquisition sequence**. Do not simply call today's complete settle after producer writes.

The terminal scope privately binds exact tx/capability/reservation/operation/workspace/grant/producer and closes in finally. Evidence revision is intentionally supplied only at scoped settle because producer finalization creates it. The caller still supplies only the existing three settlement identifiers, never quantities/outcome/hash/proof. Reload relevant locked usage before apply (same-tx mutation concern above). Recheck actual capability after each wait and immediately before mutations; `lockPilotSettlementWorkspaceInTransaction:4905` currently checks only before its workspace wait, so that helper needs a post-wait check or the new prefix must add it explicitly. Current grant locking correctly permits revoked original commitments; preserve that. The wrapper grants no content-attachment or send authority: Intelligence still verifies current dispatch/reconciliation epoch, lease, generation, config, membership/privacy predicates itself.

No settlement call while children remain unknown. Final callback persists associations/delivery facts/child terminal/aggregate before scoped settle; registered verifier reloads those persisted facts on exact AppTx before reservation locks. Producer audit/outbox last. Reconciliation uses this same service prefix, not an owner context, and may suppress attachment while closing trusted original finality. Legacy `commitResearchTerminal` cannot be reused as a whole: it takes producer locks first and audits before returning. Extract its predicates and content persistence under the new prefix; retain its legacy entry and semantics. Its structural `AppTxExecutor` must not be cast into a manufactured transaction witness: actual owner/default worker must thread the genuine outer `AppTx` to Billing and may pass its executor view to existing Intelligence queries.

Verifier contract needs **no signature change** (`pilot-ports.ts:671–701`). Concrete Intelligence verifier uses producer `intelligence`; it must reject competitor/capacity/legacy families on this research path and derive one research line with originallyHeld1/growth0 and final `(1,0,0)` or `(0,1,0)`, using persisted complete plan, all terminal child identities and historical delivery facts. Existing generic arithmetic retains exact revision/hash replay, contradiction rejection and monotonic accounting. Producer verifier must not acquire new producer locks after it has yielded to reservation locking; its own complete producer read/lock order must be frozen with Intelligence.

## Runtime binding and small ownership boundary

Add `createPilotResearchRuntime(verifiers: Partial<PilotProducerEvidenceRegistry>): PilotResearchPorts` in `pilot-runtime.ts`, delegating to Billing private scoped machinery. Keep `createPilotRuntime` positional signature stable; register the same real Intelligence verifier in its existing first argument and in research runtime. Composition root owns the actual construction and returns both ports, avoiding Billing→Intelligence imports. `getPilotStorageComposition` currently passes `{}` as registry; `pilotService=createPilotRuntime()` and `withDefaultPilotTransaction` also produce empty registries. Updating one test/runtime injection is insufficient: actual owner and HTTP/CLI worker routes must consume the shared composition. Do not import that composition back into `pilot-service.ts` if it introduces a cycle; route/runtime callers should obtain the composed ports explicitly. Missing verifier fails before invoking the research wrapper callback, not after admitting a hold.

Root freeze points: approve the specialized interface above, fixed producer/meter/units, private callback lifetime, producer insertion-before-commit sequence, terminal prefix split, and single real composition. Billing writer owns contracts/private tokens/shared helper extraction/runtime factory. Intelligence owns canonical intent schema, stable producer locking, exact producer replay, child/delivery/final aggregate verifier, and actual call sites. Root owns cross-family canonical SQL and composition integration. No migration ordinal or schema design is allocated by this report.

Focused tests for implementation: generic reserve/replay regressions; full-meter exact replay; foreign/copied/escaped/double tokens; same-tx changed-usage rejection/revalidation; callback exits before commit; audit/deferred-COMMIT rollback; observed prefix waits; missing verifier before callback; revoked original settlement; and registered verifier rejects malformed/unknown family. These are proposed gates, not runs performed here.
