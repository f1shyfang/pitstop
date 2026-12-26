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

## Production integration contract (Track K)

The owner probes above remain compatible with the pickup. This section and
[the application types](../apps/web/src/modules/creative/social-posts/application/ports.ts)
define the additional production gates. A type declaration grants no authority.
Keep the installation disabled until the named workspace passes the
[release gates](https://github.com/f1shyfang/pitstop/issues/16#issuecomment-6495415619).

### Scope and exposure

Identity derives the actor from the session, then checks workspace membership,
the enabled one-to-one Dataset binding, the trusted Clerk mapping and enabled
Dataset membership for **both** modes. Require current Creative read authority
for status and permitted content, write for edits, selection and acceptance,
generate for capabilities and paid commands, and workspace ownership for grant
or binding changes. A generation grant never implies confirmation or publishing
rights. Reject missing grants and recheck the initiating user before dispatch.

For a workspace-only GET use exactly one owner-designated default selection
(platform, Brand, optional product and speaker). Missing, ambiguous or stale
selection yields no modes. Evaluate every probe for that same selection.
An X decision cannot authorize LinkedIn. Re-evaluate the actual selection for
a brief, quote, confirmation, dispatch and later exposure. Never transfer a
decision across actors, subjects, bindings or workspaces.

Intersect the owner probes with the deployment's approved per-workspace modes.
Require local health evidence for the source store, worker and settlement
consumer. Match the deployed model, stage plan and settlement policy versions.
Both checks must be successful, current and within operator-approved freshness
bounds. Reject missing, future, expired or mismatched evidence. All times on
`SocialHealth` are Unix milliseconds. A health record cannot override a failed
owner probe. The endpoint reads local evidence only. Return only the v1 status,
modes and known `SocialBlocker` keys. Preserve Identity errors and private,
no-store responses. Never return provider errors, account details or source data.

### Transaction protocol and durable evidence

Use one supplied AppTx per transition. Acquire guards in this order, skipping
unneeded resources. Order peers by stable ID.

1. Identity workspace, membership and actor mapping, binding and Dataset workspace.
2. Brand inherited and profile guards, including empty mandatory sets, then
   selected Dataset source and permission guards.
3. Creative brief head, context, set, revision, selection, operation and attempts.
4. Billing funding link, account, operation and ledger resources in Billing's
   canonical order. Pre-lock Creative evidence before invoking settlement.
   Its verifier reads those guarded rows without acquiring earlier locks.

Never hold a transaction across model I/O. Recheck all guards, version, lease,
deadline, current hold and cancellation at submission intent. Commit intent
before sending. Reacquire guards for publication. Persist immutable versions
and composite tenant keys. A changed input under the same workspace, initiator
and operation UUID conflicts. Reauthorize replay and return current status only.

Persist the operation binding with immutable work and context references.
Creative inputHash covers the exact signed inputs, sources, use, lineage,
target, model and stage plan. Persist Billing's separate requestHash from the
server quote and link the reservation atomically with enqueue. Record each
named attempt, lease, operation version, requested and served model, response
identity, actual usage when known and outcome. A delivery receipt references
the original hold, both hashes, attempts and approved settlement policy.
No session credentials, raw prompts or provider secrets belong in receipts.

Only verified delivery or confirmed failure may capture or release exactly
once. A successful HTTP response, generated text, editorial acceptance or
completed operation alone proves neither. Uncertain outcomes remain pending.
Do not resume a pending hold as held. Resolve the exact prior attempt under
Billing and Creative guards before any further stage. Cancellation, lease
loss, revocation and expiry stop new dispatch. Late evidence may reconcile
an existing effect but cannot publish a late result. Service reconciliation
requires a trusted creative.jobs.run capability and a transaction-bound match
to the original operation, initiator, reservation and receipt. It survives
membership loss solely to settle that effect. It cannot read drafts, create
work, redispatch or spend anew.

### Preparation and execution limits

Prepare from a versioned, permitted brief, confirmed facts, mandatory rules,
exclusions and unjudged candidates. Keep unresolved conflicts out of confirmed
contexts. Explicit `brand_only` uses zero examples and no embedding. For `rag`,
check enabled Datasets, every supporting recording's permissions, allowance
and compatible semantic retrieval. Embed only permitted query terms (at most
2,000 code points), combine keyword and exact-vector ranks, then confirm 2–5
distinct relevant examples on the selected platform. No keyword-only fallback
or silent mode change. Recovery preserves historical inspiration and exact
target, with no new retrieval or generation authority.

The quote bounds all normal and recovery calls. One checker recovery is
shared by the whole operation. The SDK retries zero times. Retry only a known
invalid response or verified non-submission within the named allowance.
A blocked judgement or ambiguous submission cannot justify a retry.

| Purpose | Embeddings | Generator + recovery | Checker + recovery | Deadline |
| --- | ---: | ---: | ---: | ---: |
| RAG prepare | 1 | 0 | 1 + 1 | 180 s |
| Brand-only or recovery prepare | 0 | 0 | 1 + 1 | 180 s |
| Full | 0 | 1 + 1 | 3 + 1 | 480 s |
| Refine | 0 | 1 + 1 | 1 + 1 | 480 s |
| Validate | 0 | 0 | 1 + 1 | 180 s |

Cap each request at 16,000 input tokens including framing and schema. Reserve
4,000 output tokens for preparation and 6,000 for generation or validation.
Require input plus reserve to fit the approved model. Check validation
headroom before confirming. Queue at most ten minutes, bounded earlier by
admission expiry. Allow one active operation per draft set and at most two
concurrent calls per workspace. A confirmed generation preview admits new
dispatch for at most 30 minutes, shortened by fact expiry.

### Retention and operating approval

Quarantine revoked content immediately on all read and export paths. Purge
diagnostic partials within 24 hours or sooner under owner policy. Drafts,
acceptances and backups follow approved Creative retention. Erasure removes
raw inputs, excerpts, derivative content and quoted findings. Retain only
permitted noncontent replay tombstones and financial evidence. Never expire
an unresolved operation's replay protection with its quote.

Require named approvals for workspace rollout, grants, Gateway model and
tokenizer policy, corpus use, prices and spending, settlement, retention and
incident response. Stage first. Verify native transactions, authenticated
Studio flows and permissioned model evaluation before admitting the named
internal workspace. Independent per-mode switches stop new admission and
dispatch immediately. Keep authorized cleanup and existing-effect settlement
running. Never roll back by deleting financial evidence.
