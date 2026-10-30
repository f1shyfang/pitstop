# Brand Kit — implementation plan

Date: 26 October 2026. Status: actionable planning draft; implementation has not been performed by this task.

Inputs: [confirmed full-scope PRD](brand-kit-prd.md), [technical specification](brand-kit-tech-spec.md), [shared contracts](../../shared-contracts.md), [UI ownership](../../ui-ownership.md), and [Brand recovery record](../../recovery/received/brand.md). The three user-confirmed delivery steps remain the only delivery sequence. Integration/release is an acceptance gate across them.

## Working rules and integration baseline

- Preserve the current checkout's unrelated changes and all existing domain work. The inspected checkout contains the replica, not the complete recovered Brand implementation.
- Recover and compare pinned Brand source `6ef23b1ccb7881a88ee68d87336e3164ec075e59` and its recovery head `91e1190b8a2fba9f8f786edbe67cf6d5ba767f54` with the chosen current integration base. Reuse accepted work; do not blindly cherry-pick whole historical branches or duplicate migrations. Record actual Identity, Creative, Planning, Billing, and Brand source pins used in each verification run.
- Check current program/recovery ownership before any integration. Implementation, deployment, and recovery-gate approval are not granted by writing this plan. Any future branch created on this computer uses `MichaelF/`.
- Read applicable AGENTS and installed Next.js docs before code changes. Use actual exported shared contracts and a verified isolated development database, never a production database fallback.
- Brand changes domain-owned modules and Profile/Rules/Products seams. Coordinate Creative-owned MediaUpload, Intelligence-owned Competitors, Identity shell, and integration-owner schema metadata. Plan the work serially at shared seams.
- Before execution, verify the current program's applicable model/reviewer routing and approval gates. Historical dispatch metadata is not a claim that this plan received independent review.

## Step 1 — Reliable saved knowledge

Goal: shared server-backed facts, voice, products/services, promotions, and text pronunciation that survive reload and respect workspace boundaries.

### 1.1 Establish the integration base

**Responsibility:** integration owner with Brand and Identity owners.

- Inventory actual source/exports and migration state. Compare recovered Brand against adopted Identity DB/actor/workspace/audit/client helpers and reconcile imports/composition.
- Confirm member/owner normal Brand access; remove obsolete editor/admin assumptions.
- Record an isolated test database setup and sequential test ownership. Confirm migration 0003 is integrated exactly once and its Drizzle metadata is canonical.
- Record capability availability: core can operate without Creative/extraction, which must report unavailable truthfully.

**Exit:** a documented source/dependency manifest and a runnable Brand composition on the isolated database. If Identity is not integrated, its owning lane supplies the foundation; Brand does not create competing auth/workspace helpers.

### 1.2 Reconcile domain and persistence

**Primary files:** recovered `apps/web/src/modules/brand/domain/{model,errors}.ts`, application service/repository, infrastructure schema/repositories, and canonical migration under the integration owner.

- Reuse/reconcile empty revision-0 reads, knowledge provenance, 15-field allowlist, Unicode rule normalization/order, ten-rule cap, promotion date semantics, selling mode/service text, and product/archive behavior.
- Enforce 24 active products and aggregate revision conflicts inside the supplied transaction. Reconcile stable idempotency receipts, rollback, audit, and 24-hour cleanup.
- Add confirmation invalidation when brand name changes; prove text-only confirmation and stale-confirmation conflicts.
- Use explicit UTC fallback until a real workspace timezone contract exists. Inject time for policy tests.
- Standardize 64 KiB streaming JSON bounds and field-size validation; do not just rely on Content-Length.

**Exit:** focused domain and native repository tests prove saved state, current schema constraints, revision races, rollback, and retry-safe creation. No fixture import or mutation on GET.

### 1.3 Wire core routes and snapshots

**Primary files:** recovered `presentation/{runtime,http,audit}.ts`, existing `/api/brand/[workspaceId]/` core routes, and Brand-owned context application service.

- Preserve route prefix and shared envelopes; verify each route uses current membership and the actual AppTx. Secure/remove unused non-workspace aliases after checking callers.
- Implement consistent command results and matching client types; reauthorize receipt replay and exclude foreign child IDs.
- Add schemaVersion-2 text snapshot capture while retaining schemaVersion-1 compatibility. Implement complete materialization, capture time/timezone, canonical hashing, and explicit size failure. Coordinate consumer transaction/capture seam with Planning/Creative.
- Capture effective offer at snapshot time; inactive selling-mode content is excluded. Existing immutable consumer snapshots remain unchanged.

**Exit:** actual-route tests with two actors/two workspaces show correct access, guards, errors, replay/conflicts, and complete text snapshots. Snapshot service is tested through its public interface. Consumer implementation is assigned in 1.5; if its owning domain is unavailable, record BK11 consumer acceptance as blocked rather than treating a coordination request as completed work.

### 1.4 Replace Brand browser storage

**Primary files:** recovered `modules/brand/client/brand-{client,workspace}.tsx`, shared Brand Profile/Rules/Products/routing regions, and fixture imports only where Brand-owned.

- Bind all profile modals, Do/Don't, promotion, text pronunciation, saved website, mode/service, and product text/archive to workspace services.
- Remove HarbourHack defaults and fabricated logo/pronunciation claims from live Brand state. Preserve visual design and Competitors.
- Use workspace generation to discard stale responses, clear drafts on switching/signout, retain failed/conflicting drafts, and report saved only after commit.
- Show media/extraction availability honestly and preserve text-only product creation.

### 1.5 Implement Planning and Creative text consumers

**Responsibility:** Brand owns the capture DTO/service and shared contract tests; Planning owns its campaign/brief/job adapter and persistence; Creative owns generation-access, quote/job persistence, and dispatch revalidation. The integration owner coordinates transaction wiring and additive migrations. Each owner changes its own modules.

- Inventory Planning's actual intent/output records and Creative's `infrastructure/generation-access.ts`, `application/generation-jobs.ts`, generation handlers, and quote/job schema. Implement the Brand adapter where Creative currently rejects brandRef; preserve unsupported brief/inspiration rejection.
- Agree and publish the schemaVersion-2 DTO and current-kit expected-revision request. Resolve authenticated workspace references through Brand, not client JSON snapshots or direct consumer reads of Brand tables.
- Persist the immutable text snapshot/hash/version/revision atomically with a durable consumer preparation/intent under the supplied authorized transaction. Add consumer-owned persistence where needed; use the next assigned canonical migration.
- Reconcile Creative's separate prepare/external Billing quote/persist phases: durably record the captured preparation first, quote outside the transaction, then finalize the exact same hash after reauthorization. Retain a failed/expired preparation on external failure; no implicit recapture or runnable job without a valid quote.
- Carry the same snapshot to job/output records. Revalidate membership and captured promotion expiry before first dispatch; use a new preparation/quote on invalidity and preserve historical snapshots. Retry of the same intent keeps its capturedAt/hash; unrelated kit edits do not rewrite it.
- Test both real consumer adapters with rollback, foreign reference, stale revision, immutable old versus new context, expiry before dispatch, and lost-response retries. Substitute only external paid calls, not the consumer wiring or persistence.

**Exit:** Planning and Creative each demonstrate persisted schemaVersion-2 text context from an actual Brand capture and revalidation through their real public workflow. If either adapter is not available, mark the consumer portion of BK11 and the Step 1 exit as blocked; other core work can be recorded independently.

**Step 1 exit evidence:** BK1–BK3; BK4 text; BK5 URL editing; BK6; BK7 text/archive; BK11 text including both consumer adapters; BK12. Browser evidence covers empty kit → edits → reload → second session, promotion expiry, conflicting save, service restoration, product archive, and pending request during workspace switch. Run applicable independent review/checks under the current program, fix confirmed issues, and record unresolved dependencies. This is core acceptance, not full Brand completion.

## Step 2 — Usable assets

Goal: real private media uploads, product main photos/demos, pronunciation audio, and complete usable-media context.

### 2.1 Resolve Creative policy and transactional contract

**Responsibility:** Brand adapter owner with Creative owner; Billing supplies real quotas/entitlements where applicable.

- Verify actual Creative upload/finalize/probe/ready/private-preview APIs and versioned media policy; align MiB and 180-second general-video requirement throughout.
- Agree exact audio types, past-ad image/video family validation, association quotas, and cleanup. Disable only unsupported affected capabilities; do not report them accepted.
- Verify shared AppTx, workspace/profile/asset lock order, and that revocation conflicts with association locks. Preserve 50-reference inspection batching.
- Document preview expiry/revocation guarantees and how consumers recheck availability. No invented plan restriction based on the captured reference account.

**Exit:** contract tests against the actual Creative implementation and a resolved policy ledger. Simulated descriptors alone do not satisfy storage acceptance.

### 2.2 Add product demo persistence and composite submission

**Primary files:** Brand media model/schema/repository, product application command, product routes/client DTOs, and a new canonical additive migration assigned by the integration owner.

- Allow productId for demo usage, retain product-image requirement, and forbid productId for other usages.
- Add usage to product collection uniqueness/order and a one-demo-per-product partial unique index. Test migration from existing photo collections without data loss or collisions.
- Extend product creation with optional ready demo and photos, atomically with one receipt and aggregate revision increment.
- Add explicit product demo attach/replace/detach controls and routes. Update archive, list, classification, ordering validation, and context paths for the new collection identity.
- Reconcile recovered composed product/photo commands so partial success and duplicate product creation are impossible.

**Exit:** native tests for invalid/foreign/archived product links, photo/demo coexistence, concurrent demo replacement, transaction rollback, same-key lost-response replay, and one final aggregate revision.

### 2.3 Integrate upload and media UI

**Primary files:** Brand-owned upload helper/ports, product form and pronunciation UI; Creative-owned MediaUpload through its owner.

- Use the real Creative upload protocol; retain selected files/progress/errors through processing until ready or explicitly removed.
- Add product main-image/order and optional demo controls; text-only save remains possible after selections are removed. Enforce 20 selected files including at most one demo in the product form.
- Wire general/demo libraries, private preview, classification correction, and detach without byte deletion. Pronunciation attach/replace/detach/confirm uses its dedicated commands.
- Display measured policy limits and per-file failures. No “sorted automatically” claim without an actual classifier result.
- Implement full-collection main-image selection and collision-safe reordering. Handle asset loss without invented previews or confirmation.
- Preserve missing/revoked/pending/failed associations in management API/UI with their stable link/order, safe status/reason, no unusable preview, and detach/replace actions. Foreign metadata is never exposed. Omit unusable media only from generation defaults/snapshots; do not silently remove the management card.

### 2.4 Extend snapshot and validate storage end to end

**Responsibility:** Brand extends capture; Planning and Creative extend the consumer adapters/persistence delivered in 1.5; Creative owns media dispatch revalidation. This is required implementation work in all three owning modules.

- Include complete ordered usable media and per-product demo in schemaVersion-2 snapshots; no signed URLs or partially traversed pages. Include effective asset state in the hash.
- Reinspect availability on capture and before actual consumer execution. Verify expiry/asset loss changes effective context even when knowledge revision stays unchanged.
- Extend both consumers to persist ordered ready photo/demo/audio references from the captured snapshot, pass only authorized usable references to generation, and retain snapshot identity on outputs. Reject unusable references before first dispatch without changing the approved snapshot; follow existing quote release/reconciliation before an explicit new preparation.
- Run a controlled actual upload/probe/private-preview flow for photo, demo, and supported audio. Test rejection boundaries with files below/at/above measured byte/duration limits and wrong/unsupported content.
- Verify workspace switching and lost membership during transfer/association do not create cross-workspace links; verify upload failure retains the draft and no misleading success.
- Revoke or remove an attached main image/audio/demo, then prove the management association remains visibly unavailable without a preview, future context omits it, main-image fallback/confirmation changes, and actual consumer dispatch rejects an invalid captured reference. Include a source-backed missing-versus-revoked reason test plus a generic fallback when Creative cannot distinguish safely.

**Step 2 exit evidence:** media portions of BK4/BK7, BK8–BK10, BK11 media, and BK12 throughout. Record actual provider acceptance separately from fixtures. Include Creative/Brand route tests and native races; perform current-program review of the migration and shared adapter/UI changes. Any blocked required media capability keeps Step 2 incomplete.

## Step 3 — Website assistance

Goal: a real saved-website refresh produces sourced suggestions that change approved knowledge only after explicit acceptance.

### 3.1 Verify and harden extractor/runner

**Primary files:** recovered safe-website-extractor, refresh-jobs/schema, brand-refresh-runner, internal refresh route, runtime/configuration; scheduler configuration belongs to the integration owner.

- Reuse initial metadata suggestions for name/whatYouDo and state that capability in UI. No LLM or paid extraction integration is required for initial delivery.
- Verify public-address checks, address pinning/TLS validation, redirect revalidation, 2 MiB byte/decoded bounds, unsupported compression handling, and 15-second overall deadline including DNS.
- Implement verified service capability and per-job initiating-member checks, one-job runner bound, 60-second fenced lease, maximum two attempts, stale-lease recovery, and safe terminal failure.
- Configure a real authenticated schedule and agreed result retention/receipt cleanup. Do not enable refresh based only on the existence of an environment variable or runner source.
- Keep network I/O outside DB transactions and ensure stale completion cannot revive dismissed or replaced work.

**Exit:** deterministic security/lifecycle tests and actual isolated job processing with the real extractor. Capture configuration evidence without secrets.

### 3.1a Implement refresh admission controls

**Responsibility:** Brand owns enqueue validation/repository, safe conflict/rate-limit responses, client handling, and admission tests. The integration owner assigns the canonical migration; no changes to Identity authorization policy are implied.

- Implement one queued/running job per workspace, a 60-second admission cooldown, and at most ten new jobs per rolling 60 minutes under the workspace/profile lock using database time. Keep the recovered initiating-membership join in worker candidate selection.
- Add the active-job partial unique index and `(workspace_id, created_at)` rate-history index. Before applying the index, preserve the oldest active job and fail/fence later active duplicates in a reviewed no-claims migration window. Retain creation history for at least 24 hours regardless of job/result dismissal or cleanup.
- Check authorized matching receipts before limits; identical retries return the original job without new capacity or audit. Fresh keys with active work return 409 plus authorized existingJobId and create neither another job nor successful receipt. Cooldown/rate failures return 429 and Retry-After with no enqueue or success receipt. Dismiss/failure does not refund admission.
- Before new admission, a current authorized member may terminalize a queued job older than 15 minutes or an active job with a removed initiator. Record safe failure/audit, advance jobRevision, and fence the token. Preserve the bounded lease recovery for running jobs and explicit authorized dismissal; add no blanket worker bypass.
- At worker claim, terminalize never-started queued jobs at or beyond 15 minutes without fetching, even without a new admission; keep them discoverable for authorized cleanup. Distinguish never-started expiration from a requeued second lease attempt. Recovery must durably requeue/fail running work before its active slot is released.
- Add UI Open refresh behavior for active-job conflict and disabled/retry timing for throttling. Do not auto-retry with fresh keys.
- Test simultaneous members/fresh keys, same-key replay while limited, exact cooldown/window boundaries, retained history after dismissal, queued expiry, removed initiator, fenced late worker, and independent workspace limits. Assert row/audit counts as well as HTTP results.

**Exit:** native concurrency tests prove at most one active job and bounded admissions; route/client tests prove conflict/retry behavior. A queue workload exceeding one workspace's allowance does not consume another workspace's admission capacity. Worker attempt retries are the same job and do not consume new admissions.

### 3.2 Implement suggestion review and atomic acceptance

**Primary files:** refresh application service/repository, `/refresh` and `/refresh/[jobId]` routes, and Brand client website section.

- Create refresh from saved URL/revision with durable receipt and 202 status only after 3.1a admission succeeds. Return unavailable before enqueue when dependencies are missing; distinguish active-job conflict and throttling from provider failure.
- Poll persisted state with cancellation on switch; show queued/running/succeeded/failed and safe retry. Support dismissal; no false completion after navigating away.
- Render original/proposed values with source URL/time and selectable IDs. Reject empty apply selection; allow dismiss without knowledge changes.
- Check current/profile base revision, saved website, jobRevision/status, and stored IDs. Apply chosen subset, provenance, receipt, audit, and terminal job state atomically.
- Prevent client value/provenance injection and apply/dismiss/worker races. Any intervening knowledge edit requires a fresh refresh.

**Step 3 exit evidence:** BK5 extraction and BK11 accepted-suggestion context, with BK12 throughout. Actual browser journey: save website → enqueue → configured runner → inspect source → accept subset → reload → capture next context through both consumer adapters from 1.5. Also demonstrate active-job conflict, throttling without extra jobs, stale-result conflict, failure preserving facts, denied unsafe URL, dismissed in-flight work, and membership loss. Review and fix confirmed issues before acceptance.

## Acceptance matrix and final integration

| PRD criterion | Delivery step | Required proof |
|---|---|---|
| BK1 Profile | 1 | All existing field Save/Cancel, empty state, validation, reload/second-session persistence |
| BK2 Voice | 1 | Normalization/order/remove, duplicates, concurrent ten-rule cap |
| BK3 Promotion | 1 | Exact text, clear, inclusive last-day/DST/timezone boundary, current-context expiry |
| BK4 Pronunciation | 1 text; 2 audio | Confirmation fingerprint/conflicts, name/text/audio invalidation, actual audio upload/revocation |
| BK5 Website | 1 URL; 3 refresh | URL validation/persistence; bounded admissions, deduplication/conflict, throttling, real extraction, durable status, source/selection/conflict |
| BK6 Selling mode | 1 | Both modes preserved and restored; selected context only |
| BK7 Products | 1 text/archive; 2 media | 24-product race cap, retry safety, rollback of combined submission, archive exclusion |
| BK8 Product assets | 2 | Full-collection main image/fallback, order, one optional usable product demo |
| BK9 Uploads | 2 | Real bytes/probe/preview, supported content, exact measured bounds and per-file error |
| BK10 Usage | 2 | Manual classification, detach without deletion, visible missing/revoked states without previews, foreign metadata denial, unusable generation exclusion |
| BK11 Context | 1 text consumers; 2 media consumers; 3 suggestions | Owned Planning/Creative adapters, atomic durable capture, complete snapshot/hash, no transient URLs, pre-dispatch revalidation, retained output context, future-only changes |
| BK12 Access/state | All | Actual routes, two tenants/actors, revoked membership, error/conflict drafts, stale browser completions |

Full Brand acceptance requires the three step exits including the Planning and Creative implementation tasks in 1.5/2.4 and retention of accepted website changes through those adapters in Step 3. Each owner supplies current adapter, persistence, dispatch, and output evidence; an unimplemented adapter is a blocked criterion, not a deferred verification request. Use controlled adapters where provider execution would incur cost; be explicit that this proves real consumer wiring, not live paid generation. Later publishing/advertising remains out of scope. A consumer that only reads the old paginated UI context does not satisfy complete snapshot acceptance.

## Verification commands and evidence records

After recovering the actual source and configuring the isolated test database, use the repository scripts and recovered suites. Commands below are planned, not executed results:

```sh
pnpm --filter @repo/web exec vitest run src/modules/brand --no-file-parallelism
pnpm --filter @repo/web typecheck
pnpm --filter @repo/web lint
pnpm --filter @repo/web build
```

Run meaningful focused files first as each task changes; run the full Brand suite at step exits. Native PostgreSQL tests must execute rather than skip, and new concurrent tests must force actual overlapping sessions at the critical boundary. Run relevant Identity/Creative/Planning regression suites when shared contracts change; broaden further only for changed behavior or failures. Use the actual integrated browser harness and record its exact command; do not assume the inaccessible historical Brand harness is recoverable. Do not run SQL or provider acceptance until the isolated environment/destination is verified.

For each checkpoint, record source/dependency SHAs, canonical migration identifiers, commands, pass/fail/skip counts, database/runtime, actual versus mocked providers, browser journey evidence, review dispositions, and unresolved BK IDs. No secrets in logs or receipts. No tests have run as part of this documentation task.

## Rollout, rollback, and handoff

- Enable server-backed core first, then verified media, then configured extraction. Each surface shows its actual dependency availability; the UI never silently falls back to fixture persistence after an error.
- Disable the affected capability if verification or operations fail. Preserve committed knowledge, historical snapshots, and canonical migrations; avoid automatic down migrations or shared-byte deletion.
- Record migration/backfill compatibility, previous application compatibility, cleanup schedule, and recovery procedure before release. Production deployment/migration follows the existing integration owner's gate.
- Handoff includes this plan/spec, the acceptance ledger, actual open policy decisions, and any remaining owned work. Do not declare full Brand complete based on CRUD or historical tests alone.
