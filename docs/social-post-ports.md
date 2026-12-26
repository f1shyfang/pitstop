# Social generation owner contract v1

Frozen for the pickup at `be79ffe5`. This is an internal TypeScript boundary for
[the implementation plan](https://github.com/f1shyfang/pitstop/issues/16#issuecomment-6495415619)
and [revision recovery](https://github.com/f1shyfang/pitstop/issues/16#issuecomment-6495320860).
It grants no production readiness, provider permissions or prices.

Reuse `AppTx` from the web DB, authenticated `Actor`, and existing social
`ContextInput`, `Context`, `LiveContext` and `Operation`. Each owner exports
its named port from the file below. Bind services server-side. These are
structural interfaces, never request payloads.

```ts
type Scope = { actor: Actor; workspaceId: string }
type Mode = ContextInput["mode"]
type Probe = (tx: AppTx, scope: Scope) => Promise<readonly Mode[]>
type RequestKey = Scope & {
  operationId: string
  purpose: Operation["purpose"]
  inputHash: string
  contextId: string
  use: ContextInput["use"]
  target: ContextInput["target"]
}
type Hold = { reservationId: string }
type Settlement = "held" | "settled" | "released" | "reconciliation_pending"

interface SocialBrand { // D, brand/application/brand-service.ts
  brand_confirmed_purposes: Probe
  authorize(tx: AppTx, key: RequestKey): Promise<{
    facts: ContextInput["facts"]
    rules: ContextInput["rules"]
    live: Pick<LiveContext, "workspaceId" | "facts" | "rules" | "mandatoryRuleFingerprint">
  }>
}
interface SocialTextRunner { // E, creative/social-posts/domain/operations.ts
  creative_text_runner: Probe
  admit(tx: AppTx, key: RequestKey, context: Context, hold: Hold): Promise<Operation>
  lookup(tx: AppTx, key: RequestKey): Promise<Operation | null>
}
interface SocialBilling { // F, billing/application/consumer-contracts.ts
  billing_social_actions: Probe
  reserve(tx: AppTx, key: RequestKey, quoteId: string): Promise<Hold>
  finish(tx: AppTx, key: RequestKey, hold: Hold, evidenceId: string): Promise<Settlement>
  lookup(tx: AppTx, key: RequestKey): Promise<(Hold & { state: Settlement }) | null>
}
```

- **D** resolves current confirmed facts and mandatory rules under owner guards.
  Require scope, revision, validity and separate processing and public-output
  permissions. Deny unknown or revoked rights before dispatch. Creative assembles
  the rest of `LiveContext` from live owner reads and rechecks `assertLive`.
  Recovery binds the original brief, lineage, mode and exact target. It cannot
  authorize fresh generation.
- **E** coordinates authorization, reservation and enqueue in the supplied
  Identity-authorized transaction. The server hashes the canonical envelope
  including subject, purpose, use, target, source versions, brief, model and
  stage plan. Same workspace, actor and operation ID with different inputs must
  conflict. Persist lease/version CAS, deadline, cancellation and dispatch intent
  before external work. Release locks before network calls. Persist one result
  per operation, with three variants for full and one for refine. Reconcile
  unknown submissions without blind redispatch.
- **F** maps prepare and recovery_prepare to `creative.social.prepare`, full to
  `creative.social.generate`, refine to `creative.social.refine` and validate to
  `creative.social.validate`. Require an approved quote or pilot allowance
  bound to the key. Missing policy or exhausted quota blocks admission. Replay
  returns the same hold. Verify durable owner evidence before settling delivery
  or releasing confirmed failure exactly once. Keep uncertain outcomes pending.
- **J** authorizes Identity and workspace binding first. Run read-only probes
  in that scope. Advertise only their intersection of `brand_only` and `rag`
  with required Dataset rights. Empty support, missing adapters or probe errors
  fail closed with private, no-store 503 and `FOUNDATION_UNAVAILABLE`. Report
  missing owner keys when known. Retain 401, validation and Identity errors.
  Readiness never reserves funds, calls providers or grants dispatch authority.

F alone owns changes to social `domain/contracts.ts`. Coordinate schema and lock
order changes before implementation and repeat the owner tests on integration.
