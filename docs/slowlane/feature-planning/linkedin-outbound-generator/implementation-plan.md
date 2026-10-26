# LinkedIn Outbound Generator — implementation plan

Planning artifact only. Initially authored after independent PRD round2 and specification round2 closure. Following C1 cancellation-timing reconciliation, governing final PRD round4 PASS is SHA-256 a94ab4d9fd7a5bce02672d277e0a7a11d4e93510480b3f3596aead4134ddcb69 and governing final technical specification round4 PASS is SHA-256 ad7db70ce4ff6ff23f9125bf472195282d564b47996d5ad609a089ab540ac020. Current plan gate status is recorded in the version-matched independent review report and review-ledger.md. This plan does not authorize execution. Stop this assignment after independent plan review closes. Source/ownership evidence and assumptions remain in coverage.md, source-manifest.json and evidence/.

## Execution prerequisites and ownership

Future implementer must start from newly inspected published product/integration pins, compare them to main61486fb and recoverya5c241c, record exact adopted source/review hashes and retain unrelated edits. Use a fresh MichaelF/ implementation branch only when separately authorized; never reuse this planning branch or any existing implementation lane. Historical program GO does not authorize this item. Read applicable current AGENTS and installed Next guides before code edits.

Root integration owner allocates Creative outbound paths, Studio Catalog/Studio dispatcher entry region, runner composition region, schema exports/journal/snapshot and unused migration number before shared edits. Keep ten domain owners and separate Brand Kit work intact. One writer per shared region; domain-private edits may be delegated only under future explicit authorization, with file ownership. Do not resolve recovery by blindly merging Creative staging or copying unreviewed code.

Identity owner must supply reviewed real actor/workspace/transaction/service/audit/client exports. Billing owner must supply reviewed actual operation binding (accountId), text actions/pricing/entitlements and discriminated supplied-AppTx terminal proof verifier. Brand owner supplies reviewed context snapshot/revision authority or manual-only context remains usable. Creative owner ratifies outbound submodule/provider/runner integration. None of these producer changes belong to an outbound implementer without an explicit ownership transfer. No production database, outreach, live spend, publish, migration or deployment is a verification step.

## Ordered vertical slices

Each slice ends with a reviewable working journey and its meaningful checks. Later slices depend on earlier gates; do not call manual-only completion paid generation completion.

### 0. Reconcile contracts and select a feasible paid protocol

Read adopted Identity/Billing/Creative/Brand actual exports against source-manifest.json; inspect current UI and all recovery findings. Record contracts/dependency pins in a future implementation evidence file. Confirm native PostgreSQL test instance is isolated and task-owned before any DDL. Reserve migration number with metadata owner; do not use0006/0012/0013. Verify Billing operations FK target through actual engine metadata.

Billing owner scope: `apps/web/src/modules/billing/application/consumer-contracts.ts` registry/types, `infrastructure/consumer-runtime.ts` projection/producer adapter and relevant terminal verification wiring, `docs/slowlane/domains/billing/runtime-composition.md`, focused Billing contract tests. Approve `creative.linkedin_message` and `creative.linkedin_evaluation`, fixed outputCount1, authoritative account binding and never_dispatched/definitive_nonbillable/delivered proof semantics. Prices remain catalog data. If actual future exports differ, ratify named interfaces before consumer implementation, never cast missing contracts or misuse creative.static/planning.relay. If a new Billing unique constraint is needed, Billing owner requests an additive migration; canonical0010 stays untouched.

Creative owner selects a documented text provider only if stable-key idempotent submit and authoritative lookup/reconciliation, nonbillable invalid-output handling, data retention and fixed-origin transport can be implemented. Record provider protocol/version and approved data handling; missing credentials block live proof. Until this is settled, keep generate/evaluate capabilities disabled and progress manual slices. No provider calls, key provisioning or commercial charges are required for planning or deterministic tests.

Exit: reviewed contract matrix and owner allocations; explicit blocked fields for unresolved vendor/pricing/account projection. Manual work can proceed with adopted Identity/DB and reviewed schema dependency; paid dispatch cannot proceed past slice3 without producer/protocol gate closure.

### 1. Persist a manual prospect and draft, then reload it

Create under `apps/web/src/modules/creative/outbound/`:

- `domain/{model,schemas,canonical-input,validation}.ts`: strict bounded plain-text schemas, Unicode code-point helper, manual language catalog independent of AI, inert LinkedIn reference validation, immutable identity/context/message and lifecycle rules.
- `application/{contracts,outbound-service}.ts`: supplied-AppTx member commands, CAS/idempotency, reference-authority port; `infrastructure/{schema,postgres-repository,runtime}.ts` with lazy draft-only composition.
- `presentation/{handlers,contracts}.ts`: shared envelopes/guardMutation/readJson, API capabilities separated by operation, sanitized unavailable reasons.

Create owner-allocated additive migration `apps/web/drizzle/<allocated>_creative_outbound.sql` for spec tables/FKs/indexes, in collaboration with Billing producer dependency. Use canonical UUID workspace keys for all local relationships and generated billing_workspace_key TEXT with precise account/workspace/operation FK. Add UNIQUE(non-null billing_operation_id), pair-nullability and queued reservation checks. Metadata owner alone updates `apps/web/src/lib/db/schema.ts`, Drizzle config/journal/snapshots using actual generation. No localStorage/customer backfill. Fresh workspace is empty.

Wire prospect/draft/capabilities routes from the route inventory below. Add `client/{OutboundWorkspace,ProspectEditor,MessageEditor}.tsx` and one assigned Studio Catalog entry plus early dispatcher branch in `components/fastlane/studio.tsx` for `/studio/create/linkedin-outbound-generator`; modify `data.ts` only if owner approves adding a separate text format descriptor. Do not make the generic video Builder accept outbound. Share existing visual controls and workspace client.

Checks: real route composition with isolated DB and mocked Clerk boundary creates manual prospects/drafts, reloads exact data, supports en/es/fr/de with no provider/pricing/worker, rejects cross-tenant IDs/URL fetch/control chars/size bounds, remains empty without fixtures. Verify composite FKs with foreign parent/workspace/account, duplicate operation failure and actual generated UUID→TEXT key. Browser verifies save state, labels, keyboard/mobile, unsaved navigation warning and plan-ended manual access. A1,A2,A3,A10.

### 2. Edit safely, validate and copy exact text

Extend `outbound-service.ts`, `canonical-input.ts`, repository and editor for separate immutable revisions, provenance/authority confirmation, prospect metadata versions and explicit no-person-reassignment semantics. Implement `application/{validation-service,evaluation-cache}.ts`, `client/TrialPanel.tsx` advisory/current/historical view, deterministic validation and exact cache lookup without provider dispatch. Cache positive schema-valid assessments only, TTL24h original time, full workspace/draft/prospect/context/message/Brand/model/rubric/prompt/policy/language key and current authorization. Inject `BrandSnapshotReader` adapter in `infrastructure/brand-reader.ts`; use actual reviewed supplied-transaction snapshot/version authority or disable Brand attachment with manual alternative, never fetch arbitrary URLs.

Add validate/evaluation list routes. Clipboard stays browser-only; exact visible current message, error fallback and no backend send endpoint. Workspace switch/signout abort and generation fences apply to all requests. Context/metadata edits mark old evaluations/output historical without overwriting current text.

Checks: two-tab CAS conflict; each cache identity field edit misses; exact TTL boundary; missing/revoked/foreign Brand; missing authority confirmation; no authorization reuse; stale workspace response suppressed; provider absent deterministic validation/save/copy still work. Clipboard permissions error offers selection. A2,A3,A5,A6,A7,A10.

### 3. Approve and persist a quoted run atomically

Create `application/{quote-service,run-service}.ts`, `infrastructure/billing-adapter.ts`, and quote/run endpoints. Producer gates from slice0 are required for paid flow; no hard-coded prices or fallback action. Use exact future reviewed OutboundBilling supplied-AppTx facade. Unlocked scoped binding read followed by workspace→Billing→prospect→draft→run lock order and authoritative re-read. Quote binds current versions/actor/catalog/model/policy; submit consumes quote once and reserves credits, persists Billing account+operation/run/command/work/audit on same transaction. No provider side effect inside transaction or before reservation commit.

Add `client/RunStatus.tsx` and explicit approval UI showing units/input/expiry. Poll actual persistent status; no optimistic success. Record separate execution/settlement states. Run creation does not overwrite editor. Implement transactional actor/workspace rate counters, max2 unsettled runs and retry-after behavior. Add adopted safe entitlement reason contract to API composition without changing shared error types unilaterally.

Checks: expired/changed quote, provider capability disabled, insufficient entitlement/credits, same-key replay, changed-key body conflict, same quote two keys, concurrent submit and metadata/company/title edit, reservation/run insert rollback, lost commit response replay and duplicate Billing operation FK. Verify one approved run/one operation/no provider calls yet. A3,A4,A8,A9,A10.

### 4. Execute generation/evaluation and survive unknown outcomes

Create `application/{runner,terminal-proof}.ts`, `infrastructure/{postgres-work-repository,text-provider,billing-terminal-verifier}.ts`, `infrastructure/providers/<ratified-provider>.ts` and `application/output-validator.ts`. Implement genuine `creative.jobs.run` service path, live lease/fence, persistent dispatch-intent linearization point and stable provider key. Current persisted initiator membership/entitlements/references required for new dispatch; durable terminal-only capability path cannot dispatch/reserve/adopt/restore. Use fixed server provider origins, bounded response/timeout, no tools/browser/LinkedIn destination. Provider fixtures represent real selected protocol, not invented vendor evidence.

Integrate sub-runner in owner-assigned `creative/presentation/runner-handler.ts` and `creative/infrastructure/runtime.ts`, or their current reviewed equivalents; existing internal Creative route invokes same shared20s budget across media/outbound, max20 work items, lease30s. Do not create duplicate runners that both dispatch a job. Configure scheduler independently only when authorized; no scheduler deployment in this assignment. Handle idempotent retry, poll, authoritative cancellation, backoff, max-attempt manual-attention and fifteen-minute alert. No automatic release or fresh submission after unknown outcome.

Generation saves one bounded schema-valid candidate; evaluation saves exact immutable trial/rubric scores and optional positive cache. Add adopt endpoint and explicit CAS adoption action. Terminal verifier implements delivered capture vs never_dispatched release vs definitive_nonbillable release; exact account/operation/action/units/evidence/lease/fence binding and genuine capabilities. Malformed output never captures; require ratified provider policy that can produce definitive nonbillable evidence, otherwise remain unavailable before submit. Billing terminal outage leaves truthful pending settlement. Output attachment after revoke/delete denied even when settlement succeeds.

Checks: provider transport fixtures, malformed/overlong/empty/score errors, injected prompt/tool instructions treated as inert text, unknown submit and stable-key lookup, crash before/after dispatch intent/provider return/output persistence/settlement, lease theft and stale writes, double worker/callback-equivalent poll, role/Brand/plan revocation before dispatch, terminal reconciliation after revocation. Forged capability/proof, foreign operation/account/workspace, mismatched digest and stale fence all fail. Use native barrier-controlled races for financial/authorization cases. A4,A5,A6,A8,A9,A12. Deterministic protocol tests do not prove live generation.

### 5. Cancel, delete, restore and purge without resurrection

Create `application/{lifecycle-service,purge-service}.ts`, extend run service and repository; add delete/restore/cancel routes and owner tombstone list/UI. Current members may request cancel; owner-only deletion/restore. Cookie cancel/delete atomically fences new dispatch and records intent/outbox, never calls service-only settlement directly. Queued/no-intent runs use leased service never_dispatched release; submitted/unknown stays reconciling until authoritative proof. Terminal cancel is idempotent no-op, never reverses capture. Late valid output is historical and only current active exact-context member adoption can use it.

Prospect delete cascades tombstones with parent epoch to drafts/trials/cache. Restore prospect does not revive children; draft restore requires active parent, current owner/Brand checks, explicit detach/replacement if revoked, fresh authority confirmation and new revisions/epochs. Never restores jobs/approvals/cache. Purge checks7days and completes within24h, with immediate no-restore workspace-erasure path. Outstanding submitted runs retain only encrypted minimal evidence for terminal reconciliation, purge within24h after terminal. Add genuine narrow purge service path, key rotation/decrypt checks, safe financial metadata retention and no payload audit/log exposure. Ratify Identity/Billing erasure/retention exception before production availability; if evidence unavailable under owner erasure policy, manual-attention never fabricated settlement.

Checks: queued cancel no provider ID/output; cancellation-vs-dispatch barrier race; delete/revoke before intent no send, after intent terminal-only; repeated cancel/delete and lost responses; owner/member distinctions; exact7day and24h fake-clock boundaries; prospect/child restore order; purge wins restore race; workspace erasure of pending run; service cannot read/restore arbitrary content; restoration does not recharge. A1,A8,A9,A11.

### 6. Integrate evidence, accessibility and operational rollout gates

Create `infrastructure/observability.ts` and actual content-free events/alarms for adoption, exact copy action, cache, job latency and financial mismatch. Add component/browser tests for all existing and new UI states; keep fixture/localStorage unchanged outside assigned entry. Turning off paid-dispatch flag leaves manual CRUD and terminal settlement worker active. Missing provider/Billing/worker/encryption config disables only paid actions with actionable reason.

Run focused checks sequentially, inspect failures, fix confirmed causes under source ownership, independently review exact source and rerun affected cases. Integrate with current reviewed dependencies and record full combined SHA, actual command and pass/fail/skip counts. Independent source review and meaningful tests are prerequisites to rollout; this document review is not code approval. No production migration or deployment during verification. Future isolated staging canary requires separate authorized workflow, selected provider/credentials and approved data retention; record live acceptance as blocked if unavailable. Seven-day funnel baseline establishes later commercial targets without inventing conversions or send metrics.

## Complete route/file inventory

All new route leaves under `apps/web/src/app/api/workspaces/[workspaceId]/creative/outbound/`:

| Leaf route.ts | Methods / slice |
|---|---|
| capabilities | GET /1 |
| prospects | GET,POST /1 |
| prospects/[prospectId] | GET,PATCH /1–2; DELETE /5 |
| prospects/[prospectId]/restore | POST /5 |
| drafts | GET,POST /1 |
| drafts/[draftId] | GET,PATCH /1–2; DELETE /5 |
| drafts/[draftId]/restore | POST /5 |
| drafts/[draftId]/validate | POST /2 |
| drafts/[draftId]/quotes | POST /3 |
| drafts/[draftId]/runs | POST /3 |
| drafts/[draftId]/adopt | POST /4 |
| drafts/[draftId]/evaluations | GET /2,4 |
| runs/[runId] | GET /3–4 |
| runs/[runId]/cancel | POST /5 |

Existing shared integration regions: components/fastlane/studio.tsx (Catalog + early dispatcher), optional data.ts descriptor; modules/creative/presentation/runner-handler.ts and infrastructure/runtime.ts; lib/db/schema.ts; owner-allocated drizzle migration/journal/snapshot; Billing files listed in slice0. Existing `app/[...path]/page.tsx` remains catch-all route unless current source shows a required minimal entry change. Read installed Next route conventions and check dynamic-segment collisions before adding these leaves. Never modify Publishing OAuth/routes, Brand Kit UI, campaign/Relay flows, media assets or provider vault as part of this item.

## Test execution plan and release evidence

Create meaningful tests colocated in outbound:

- domain/canonical-input.test.ts and validation.test.ts: each normalization/boundary, stable identity, inert reference and manual-only language cases.
- application/outbound-service.test.ts, quote-service.test.ts, runner.test.ts, lifecycle-service.test.ts, evaluation-cache.test.ts: visible flows and faults, no mirror-only assertions.
- infrastructure/outbound.postgres.integration.test.ts: actual SQL parameter types, composite constraints, timezone/JSON behavior and rollback; native races in outbound-concurrency.postgres.integration.test.ts using two independent DB connections and explicit barriers. Respect root sequential resource limits.
- infrastructure/providers/<provider>.test.ts and billing-adapter.contract.test.ts: real protocol serialization, normalized terminal evidence and actual producer signatures.
- presentation/outbound-route.integration.test.ts: real runtime+isolated DB+mock Clerk/provider boundaries, all method/role/reference/error cases and no unguarded mutations.
- client/outbound.test.tsx and browser `apps/web/e2e/linkedin-outbound-generator.spec.ts` (or current configured Playwright test directory, recorded before writing): persisted journeys, keyboard/mobile, workspace response fencing, delete/restore/copy, unavailable/unknown outcome and no send action.

Future commands (not executed in this planning assignment):

1. `pnpm --filter @repo/web exec vitest run src/modules/creative/outbound --maxWorkers=1 --fileParallelism=false` with explicit isolated DATABASE_URL/UNPOOLED and required native test variables, never production env. Record env variable names without secrets. Run native files separately if resource constraints require, record exact tests actually executed, no skipped-as-pass.
2. `pnpm --filter @repo/web typecheck` and repository configured lint/format checks on changed files; inspect actual package scripts first.
3. Current Playwright command discovered from adopted configuration, targeting outbound spec with task-owned local server/DB, mocked provider and legitimate test auth. A hypothetical command or test file is not a result. No real LinkedIn session or sending needed.
4. Fresh/upgrade migration in disposable PostgreSQL, real FK introspection and multi-session race suites; root-owned sequential combined suite at exact integrated source pin. Never treat embedded DB or old Creative test count as proof.

Final implementation evidence must map A1–A12 to actual test names/results and disclose blocked live-provider, auth/browser, retention or migration gates separately. Rollback plan disables new dispatch/entry, keeps manual reads and authenticated terminal reconciliation, and preserves reservations/data until settled; no destructive rollback of active ledgers. All database and provider side effects described above are future authorized work only.

## Acceptance/dependency closure matrix

| Criteria | Required slices | Blocking dependency / completion evidence |
|---|---|---|
| A1,A2,A3 | 1,2,5 | reviewed Identity/Brand adapter or manual alternative; route/foreign-ID/CAS+metadata-race tests |
| A4,A8,A9 | 0,3,4,5 | reviewed Billing text actions/account projection/terminal proof, selected idempotent lookup protocol; native atomicity/settlement/revocation tests |
| A5 | 1,2,4 | assigned Studio entry/client; browser reload/copy/adopt/conflict tests |
| A6,A7 | 2,4 | versioned rubric/model policy + exact cache; boundary/schema/stale trial tests |
| A10 | 1,2,3,6 | lazy composition/shared error mapping; no-config new-draft and accessibility/browser cases |
| A11 | 5,6 | ratified Identity/Billing retention/erasure policy + encryption management; purge/restore/terminal-only tests |
| A12 | 4,6 | content-free telemetry/alert environment; simulated mismatch/age alert and later baseline, no performance claims |

Unresolved assumptions remain explicit: provider identity/protocol, commercial catalog prices and entitlements, exact reviewed dependency adoption, Billing account projection/verification export, Brand authorized snapshot compatibility, migration number/shared UI ownership, isolated browser/native test setup, encryption key lifecycle and retention/erasure ratification. A passed plan review means this ordered work is coherent; none of those dependencies or feature implementation is thereby completed.
