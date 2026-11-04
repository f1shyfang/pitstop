# Identity invitation delivery: next completion increment

Read-only plan, 2026-11-05. No source edits, dependency installation, database execution, provider calls, deployment, or external writes were performed. Only this `/tmp` document was written. Preserve concurrent work and allocate shared-file hunks before implementation.

## Authority and source pins

- Planning authority: `/Users/mf/dev/fastlane-publishing-continuation-20261104`, exact object `1823004c`, `docs/slowlane/backend-completion-20261104/{backlog.json,plan-clause-map.md}` and linked Identity PRD/spec/implementation-plan. The worktree has moved beyond this object; this plan uses `git show 1823004c:...` for authority.
- Invitation source: `/Users/mf/dev/fastlane-account-contract-20261104`, exact object `8c37ff0e`, principally `apps/web/src/modules/identity/application/run-deliveries.ts`, existing runner route/CLI and Clerk transport. Worktree HEAD was already `176fec39` during inspection; re-pin the final current-fix SHA before implementation and preserve the supplied new fixes (20/hour, inactive replay 422, post-lock capability revalidation, legacy retryAt).
- Backlog IDENTITY-07 is R7 invitation lifecycle; IDENTITY-08 is R8 durable truthful delivery; IDENTITY-13 is R13 ownership/shared handoffs. Their old partial assessments are inventory, not evidence that the current fixes are missing. Do not rewrite already-fixed contracts or infer full completion from current review PASS/browser progress.
- Mandatory detail annex `ID-INVITE-BOUNDS`, implementation-plan lines 73–77 (Slice 5), and technical-spec S7/S9 require a service-only aggregate queue measurement, safe claim/outcome/error hooks, independent expired-started recovery, real transition/idempotency tests, and honest unavailable scheduler/provider state. Slice 7 line 95 requires an operational baseline and explicit external sink/alert status. They explicitly say **“Document scheduler unconfigured state, no schedule creation here.”** Live invitation/scheduler verification requires later separate authorization.

## Recommendation

Implement one bounded Identity delivery-observability increment: a strict injected safe emitter, a service-gated aggregate health query, and post-commit hooks on the existing delivery runner, with focused portable/native tests and an honest evidence/runbook document. Retain the existing durable attempts, authenticated route, CLI, provider adapter, capability mechanism and owner UI. No new monitoring service, queue, job framework, retry policy, cron, provider or product setting is needed.

This increment completes the missing *delivery telemetry source contract* in IDENTITY-08/Slice 5. It does not alone close IDENTITY-07, IDENTITY-08, IDENTITY-12, IDENTITY-13, the whole Identity domain, or operational/live-provider acceptance.

## Observed implementation versus proof gaps

| Area | Actual inspected source | Remaining work |
| --- | --- | --- |
| Durable dispatch/recovery | `run-deliveries.ts` has durable queued/started attempts; separate expired-started scan before disabled queued work; bounded scans, workspace skip locks, 30s lease, <=20s budget/25 limit, <=10s transport timeout, provider call after claim commit. | Retain; prove exact final source on isolated native PostgreSQL. Tests already exist in `pglite-migrations.test.ts` and `native-postgres.integration.test.ts`; extend where coverage lacks the new events. |
| Completion | `8c37ff0e` reconciliation takes genuine capability, checks again after workspace/invitation locks, matches attempt lease, allows exact lease-expired unknown late completion, updates only latest aggregate sequence. | Retain current fixes; instrument only confirmed persisted transitions. Rejected/duplicate completion must not count as outcome. |
| Telemetry | No Identity `observability.ts`/telemetry adapter found. Runner returns batch stats and audits; neither is the required operational emitter/aggregate queue-age measurement. | Actual implementation gap. Add adapter/query/hooks described below. |
| HTTP runner | Existing POST `/api/internal/jobs/identity-invitations/run` authenticates exact `identity.jobs.run`, strict `{limit?}`, and calls existing runner. | Retain entrypoint. A separate small approved-spec correction remains: S7 says <=1KiB body, but shared `readJson` currently enforces 16KiB. See route-bound appendix below; do not silently claim exact route conformance. |
| CLI | Existing `identity:deliver-invitations --once [--limit 1-25]`, genuine CLI capability, react-server condition, safe generic failure and pool close. | No new CLI needed. Existing tests plus operator runbook. |
| Provider | Existing Clerk transport gates on secret, `INVITATION_DELIVERY=clerk`, `CLERK_WORKSPACE_INVITES_VERIFIED=true`; distinguishes 4xx failed from timeout/5xx/malformed unknown; sends auth invitation, not membership. | No adapter replacement. Controlled live existing/new owned-recipient flow is operational proof, still unverified. |
| Schedule | `apps/web/vercel.json` contains only `/api/internal/relay/pricing`; no Identity schedule. No repository evidence of configured production Identity invocation. | State UNCONFIGURED/UNVERIFIED. Approved slice does not authorize creating one. Later operator must bind existing POST or CLI on actual chosen host and prove invocation/restart. |
| Shared ownership | `lib/jobs/service.ts` is shared across domains; Identity producer contract already exists. | Read-only reuse. No broad changes to jobs/auth, shell/provider/settings, Billing or Publishing. Root allocates any narrowly required shared readJson hunk. |

## Exact file allocation

All source paths below are under `apps/web/src/` in the final approved Identity worktree; document paths are repository-relative.

1. **New `modules/identity/infrastructure/observability.ts` and `observability.test.ts`:** server-only strict safe event union, runtime field/enum/numeric validation, injected sink, sanitized local structured-log default, isolated sink failures. No dependencies or environment variables required.
2. **New `modules/identity/application/delivery-observability.ts` and `delivery-observability.test.ts`:** genuine exact-purpose service gate and a single fixed-shape aggregate query over attempt status/createdAt/leaseExpiresAt; pure normalized snapshot-to-event calculation using server/database time. Keep raw row access private and return aggregates only.
3. **Modify `modules/identity/application/run-deliveries.ts`:** optional injected emitter in the existing WithDb dependency seam; default runtime emitter for ordinary entrypoint. Return transition descriptors from transactions, emit after successful transaction resolution, and sample aggregate queue state once per bounded run (also safe error path). Do not emit network/log side effects within transactions or change existing route/CLI result shape.
4. **Modify `modules/identity/infrastructure/pglite-migrations.test.ts`:** focused transition, disabled-provider and recovery event checks using existing real migrated fixture and injected provider/collector; avoid duplicate fixture harnesses.
5. **Modify `modules/identity/infrastructure/native-postgres.integration.test.ts`:** genuine capability, concurrent runner/lease/late-sequence/rollback event assertions against existing native fixture. Add deterministic cross-connection gates rather than sleeps.
6. **New `docs/slowlane/feature-planning/identity/implementation-evidence/observability.md`:** exact final pins, commands/test counts, safe synthetic measurements, local/staging distinction, privacy assertions, disclosed lost-event limits, and sink/alert/scheduler/provider status. No fabricated staging baseline.
7. **Modify `docs/identity-foundation-integration.md` (narrow Identity operator section):** existing entrypoints/config names, unavailable state, restart/recovery and unknown handling, operator-owned future scheduler proof. Optionally add comments only to `apps/web/.env.example` to explain existing flags; keep disabled/false defaults.

No schema/migration/package/lockfile change is expected. No UI edit is needed for this telemetry increment. Root must review any discovered behavior bug separately instead of hiding it in instrumentation.

## Typed safe events and query semantics

Use an explicit discriminated union with `action` as discriminator, selected from these fixed literals. Construct fresh event objects; never spread a caller, DB row, Error, provider result or request. Runtime validation remains necessary because TypeScript is not a privacy boundary.

```ts
type DeliveryEvent =
  | { action: 'delivery_claim'; outcome: 'started'; count: 1 }
  | { action: 'delivery_outcome'; outcome: 'accepted' | 'failed' | 'unknown' | 'cancelled' | 'unavailable'; code: DeliveryCode; count: 1 }
  | { action: 'delivery_queue'; count: number; ageSeconds: number }
  | { action: 'delivery_expired_started'; count: number }
  | { action: 'delivery_unknown'; count: number }
  | { action: 'delivery_run'; outcome: 'completed' | 'failed'; code: 'ok' | 'forbidden' | 'unavailable' | 'internal'; durationMs: number };
```

`DeliveryCode` is a closed enum mapped at the call site from known branches: `provider_accepted`, `provider_rejected`, `provider_unknown`, `lease_expired`, `requester_removed`, `requester_not_owner`, `invitation_inactive`, `provider_unconfigured`. Enforce valid action/outcome/code combinations, not arbitrary strings. Do not copy the DB's varchar outcomeCode unchecked. Fixed log prefix identifies Identity; no workspace, invitation, attempt, actor or provider ID is necessary for these counts. No request ID is needed in this increment. Counts are nonnegative safe integers, durations/age finite nonnegative numbers; invalid event/unknown properties are rejected or dropped before reaching the sink.

If the existing approved Slice 1 adapter is implemented by another concurrent owner before this starts, adopt its equivalent approved union/injection contract rather than introducing a second emitter. The eventual broader union includes bootstrap/auth-denial/CAS events, but do not pretend these hooks are completed by delivery-only work.

Service-gated query:

- Assert genuine `identity.jobs.run` before querying, and current scope again before emitting global aggregates if disabled during the read. Never expose it on owner/member/public routes or accept caller IDs/filters.
- One constant-result-shape aggregate SELECT, not loading queue rows or paginating all attempts in application memory. Use database/server `now()` once for the snapshot. A query can use conditional counts/MIN with status predicates and existing queue index; no arbitrary LIMIT that would silently truncate counts. “Bounded” means fixed query/result shape and no payload materialization; database work still depends on table size and must be reported honestly.
- `queuedCount` counts persisted attempt.status=`queued` (including disabled/unavailable invitations whose attempt remains queued). `oldestQueuedAgeSeconds = max(0, (sampleNow - min(queued.createdAt))/1000)`, exactly 0 when no queued attempt. Do not count started as unsent queued just because owner DTO presentation remains queued.
- Independently count `started` with leaseExpiresAt <= sampleNow and all persisted `unknown` attempts. Recoveries may reduce expired-started gauge and increase unknown gauge. Gauges count durable attempts, not unique invitations or sends.
- Sample before recovery and after batch when feasible within existing budget, or define one consistent end-of-run sample plus independent expired-started recovery transition events. Prefer one end-of-run aggregate sample to keep this increment small; `lease_expired` outcome reports successful recoveries even when post-recovery expired gauge is zero. Tests pin the selected semantics. Telemetry must not defeat the runner's budget with new repeated queries.
- Query/telemetry failure must not invalidate successful dispatch/settlement. Emit safe fixed failure if possible; retain actual business result/error. No recursive failure logging.

## Post-commit events and failure isolation

- Claim event only after started+lease commit; never after merely selecting a candidate or attempting a lock. Provider acceptance means provider accepted request, never inbox delivery or workspace membership.
- Helper result must distinguish `busy`, `unchanged`, `changed` (and transition descriptor), rather than reusing current boolean “processed”/null values for metrics. `markUnavailable` currently returns true both for real change and existing unavailable; repeated disabled runs must not count repeated unavailable transitions. A missing/already-transitioned queued attempt must not become a synthetic cancelled outcome.
- Cancellation descriptors must capture actual requester removed/demoted/inactive branches. Preserve existing runner return behavior unless a separately reviewed correctness change is necessary.
- Reconcile emits only when it committed a new persisted outcome. Duplicate terminal completion, stale/wrong lease/forged purpose/rejected capability, or transaction rollback emits zero outcome. A late valid old sequence may record its own real attempt outcome while never changing the newer invitation aggregate; count that actual attempt transition once.
- `started -> unknown (lease_expired) -> accepted/failed` legitimately produces two different state transitions. Define unknown/accepted counters as transition counts, not mutually exclusive lifetime totals. Duplicate late results produce none. This avoids a hidden durable dedup store or “exactly once telemetry” promise.
- Synchronous sink interface is best-effort and must not block business work. Catch validation/log/sink throws. If an injected sink returns a promise at runtime, attach rejection handling without awaiting it or generating unhandled rejections. Never log its error/message. No retries, network flushes, locks, or sink calls inside DB callbacks; do not turn telemetry into another outbox.
- Logs can be lost between commit and emission or process death; disclose this. Audit remains atomic/persisted truth and owner UI uses persisted state. No external aggregation/durable monitoring guarantee is made.

## Meaningful verification

1. **Privacy/adapter unit contract:** inject collector and throwing/rejecting sink. Feed email, bearer, invitation fragment/token, signing-key and provider-body canaries through valid business inputs and arbitrary extra event properties/errors; serialize all captured default/collector calls and assert none appear. Check closed action/code combinations, invalid numeric rejection and fresh projection. A sink failure must preserve successful result, original thrown business error, DB rows and audit outcome.
2. **Queue snapshot:** exact empty=0/0; fixed native sample time minus oldest queued time; two queued timestamps; future timestamp clamps to zero; started excluded from queued; expired started and unknown independently counted; provider disabled still sampled. Assert genuine/wrong-purpose/forged/disabled capability denies before query and leaks no aggregates. Use actual SQL aggregation on native PostgreSQL, not mock-only arithmetic.
3. **Transition correctness:** one claim and one actual terminal event for success; provider 4xx failed; timeout/5xx/malformed unknown; repeated unavailable no double count; no event on rolled-back audit transaction or skipped busy workspace. Sink failure after commit changes no dispatch count or provider-call count.
4. **Recovery/native concurrency:** concurrent workers send once and emit one claim; restart resumes unsent queued; expired started before/after mocked send becomes unknown without automatic resend, even with disabled queued backlog; repeat run no repeated recovery event. Removed/demoted owner before start cannot send; after-start removal/revoke allows original settlement without membership/expiry/owner mutation. Old attempt late result never overwrites newer aggregate. Duplicate result event count stays one. Use deferred provider/barrier/independent connections, no real emails.
5. **Budget and safety regression:** existing bounded scan/budget/timeout/busy-workspace suites remain executable; aggregate instrumentation adds a fixed number of queries and no per-row provider payload loading. Confirm no public route/owner DTO exposes operational aggregates.
6. Run focused tests first with `--passWithNoTests=false`, explicit expected files/nonzero counts. Run native tests only on verified isolated TEST_DATABASE_URL_UNPOOLED with required suite enabled; skips are BLOCKED. Then final-source typecheck and approved full/lint/build gates per Slice 7, serialized heavy suites. Existing browser acceptance of current fixes remains separate; telemetry source does not justify rerunning unrelated browser journeys unless source behavior changes.

## Route-bound correction (separate narrow contract item)

S7 explicitly bounds service runner JSON to 1KiB. Existing `readJson(request,schema)` is 16KiB regardless of route. If closing the delivery runner's exact S7 contract in this package, root leases `lib/api/validation.ts` and matching tests: add optional validated `maxBytes` preserving default16KiB and streaming enforcement, then call with1024 only from existing Identity internal runner route. Add route tests for exact bearer/scope, strict body/limit, 1024-byte boundary, oversized Content-Length and chunked oversized body; assert runner is not called for rejection. This is an actual gap, not scheduler wiring. Do not apply `guardMutation` origin/cookie requirements to the bearer service route or alter all other domains' limits.

## Acceptance mapping and dependencies

| Requirement | This increment's evidence | Still open after it |
| --- | --- | --- |
| IDENTITY-07 / R7 / ID-INVITE-BOUNDS Slice4 | Preserve fixed20/hour and422 replay, retain lifecycle tests. Telemetry canaries cover invitation privacy. | Current-fix browser/native gates and all other R7 cases, controlled verified-email new/existing real Clerk flow. No claim entire row is closed. |
| IDENTITY-08 / R8 / Slice5 / S7,S9 | Strict emitter; gated queue/unknown/expired gauges; actual transition counters; native claim/completion/recovery/idempotency; honest unavailable provider/scheduler. Optional1KiB correction closes that specific route clause. | Controlled live adapter proof, actual host schedule operation/restart, and any unexecuted native/browser cases. |
| IDENTITY-12 / Slice1+7 / ID-EXECUTED-GATES | Delivery telemetry evidence and exact final-source checks; proposed baseline artifact with actual synthetic samples. | Bootstrap success/failure, auth-denial and CAS hooks/baseline if no other owner supplies them; staging sink/alert operation; full migration/integrated acceptance. |
| IDENTITY-13 / R13 | Explicit file ownership, no adjacent feature edits, no new notification/provider product, shared helper contract reused. | Rendered unsupported Account controls/assigned shell evidence and wider producer-consumer ownership reconciliation. This is not a telemetry criterion to relabel complete. |

Dependencies before source GO: root independent plan review; final current-fix pin and test status; shared emitter ownership check; root-approved file leases (especially optional validation helper); existing identity schema and genuine `identity.jobs.run` contract. Portable source work does not depend on live provider credentials or a host scheduler. Native execution depends on existing isolated test DB authority/config. No package install or new migration should be necessary.

## Production scheduling and operational proof: later operator work

The approved source plan requires durable recovery and documented scheduling status; these exist as implementation seams, not deployed proof. Do not create a duplicate recovery route, timer, automatic unknown retry, synthetic “sent” status, external monitoring service or new schedule in this increment.

After separately authorized host/provider activation, operator must choose the actual existing POST or once-only CLI, supply existing secret/scope via trusted config, bound invocation frequency/deadline/concurrency to host capability and record deployed SHA. Existing POST needs authenticated Bearer, application/json and `{limit}`; a host's unauthenticated GET cron cannot simply target it. Do not presume Vercel cron can supply the existing bearer contract; use reviewed host-supported invocation without inventing a new authentication bypass.

Required actual operational evidence: authenticated invocation reaches the deployed runner; unauthorized/wrong scope denies; queue persists while schedule unavailable; restarting executor resumes queued and converts expired started to unknown without resend; measured queued age/unknown snapshots and safe outcomes are collected through the real configured sink. Record observation interval and measured baseline before proposing sustained unknown/queue-age thresholds for root review. Until then, scheduler UNCONFIGURED/UNVERIFIED, external telemetry backend/alerts UNCONFIGURED, live delivery UNVERIFIED; local structured events and synthetic tests must be labelled as such.

Controlled Clerk proof later uses owned synthetic development/staging recipients only, real configured default transport and existing/new user verified-email/consent/redirect-fragment behavior; it never grants workspace membership by email delivery. Set verification true only after that separately authorized proof. No ordinary test sends email. Provider success and actual inbox/redirect behavior require separate observed evidence; a mocked provider ID proves only source contracts.

Recovery runbook keeps disabled/false defaults until authorized, disables affected runner/entrypoints on incident, preserves attempts/invitations/audit, and permits only existing explicit owner-confirmed resend with duplicate-risk warning for unknown. No blind unknown retries, data resets, automatic retention/purge, fixture restoration, or new product policy.
