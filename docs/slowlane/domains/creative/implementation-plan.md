# Creative Production implementation plan

Status: **PLAN READY — planning complete; implementation BLOCKED pending coordinator GO and prerequisite contracts/configuration.** PRD and specification have separate accepted independent reviews (`prd-review.md`, `tech-spec-review.md`). This plan is not GO, implemented behavior, test evidence or live-provider acceptance.

## Provenance and routing

Authored by the fresh coordinator-assigned **GPT-6.1 Sol, MEDIUM reasoning** planning agent after reading both accepted reviews and the final PRD/specification. The route is assigned provenance, not an independently inspected serving backend. Source baseline is `bc2f4426d7b55172766a30c00f1feadcfa938357`; actual Studio/Composer/UploadArea/catalog, users schema, package scripts and Drizzle configuration were inspected during planning. No code, migration, browser, database or provider execution occurred in this planning pass.

Only after explicit root GO, assign implementation to **GPT-6 Luna, HIGH reasoning** workers. Do not silently substitute another model or reasoning level; report unavailable routing. Root serializes implementation writers in this checkout. After implementation, use a separate **GPT-6.1 Sol, MEDIUM reasoning** agent for independent code review, followed by Luna HIGH fixes and independent Sol MEDIUM confirmation. Planning acceptance does not bypass that sequence.

## Decisions and prerequisites requested before GO

| Owner | Concrete decision/artifact needed |
|---|---|
| Identity/root | Final auth/workspace/role, DB transaction/error/client-fetch exports; race-safe revocation behavior; exact shared schema registry and migration journal integration assignment. |
| Billing/root | Ratify or replace reserve-before-dispatch/capture-after-verified-output policy and approval copy. Supply bound quote, entitlement/capability, credit/storage quota reservation APIs, lookup/idempotency, exclusive capture/release, reservation renewal/expiry and billable-failure/cancellation rules. |
| Brand/Intelligence/Planning | Versioned authorized source/brand/product/brief references; source provenance/access terms; race-safe submission/dispatch validity/revocation contract. |
| Publishing/Advertising/root | Exact immutable variant/media/caption-revision consumption; placement summaries; race-safe dependency and retention/GC protocol. Until settled, destructive archive/GC remains disabled where dependencies can race. |
| Root/infrastructure | Selected real generation/training adapters and credentials; private storage and isolated namespace; bounded image/video probe/codec runtime and safe egress; durable worker invocation, heartbeat/reconciliation ownership. |
| Root/frontend | Explicit assignment for `studio.tsx`, narrow Composer/UploadArea changes in `app.tsx`, any catalog/shared composition wiring, real source/set selectors and persona later-step completion. |
| Root/test infrastructure | Verified isolated PostgreSQL connection and migration authority, test-only adapter configuration, browser/runtime setup. Existing production Neon is forbidden; coordinator's Mac test DB is not accessible to the cloud task. |

These contracts are proposals awaiting their owners, not assumed existing exports. Before implementation, re-read the latest integrated contracts/source and identify drift from the planning baseline. Record approved decisions and revised scope; return material semantic changes through the relevant review gate. If a prerequisite remains absent, report the affected stage/capability blocked. Do not invent a compatible-looking local contract or accept work that cannot execute durably.

## Ordered work and evidence gates

### 1. Establish authorized development environment

After GO and contract delivery, read relevant installed Next.js 16 guides as required by `apps/web/AGENTS.md`. Verify the assigned branch/worktree and permitted file ownership; preserve unrelated files. Inspect safe configuration names without printing secrets. Provision a dedicated cloud/local development PostgreSQL database or branch; confirm explicitly nonproduction target, connectivity and clean schema. Use a separate private storage namespace and test adapters labeled test-only. If no isolated DB is available, stop DB-dependent work and record setup as blocked; never fall back to existing Neon or the inaccessible Mac DB.

Evidence gate: approved contract references/versions, assigned files, verified nonproduction database identity and isolated storage/worker configuration recorded without credentials. No migrations or paid/public effects on production.

### 2. Implement schema and persistence foundation

In the owned Creative module, add domain types, strict validators, repositories and composition through Identity contracts. Create migration `0006` for workspace-scoped creatives/variants/scripts, append-only annotation revisions and CAS heads, media/uploads, ordered sets, personas, quotes/jobs/events/outbox/inbox. Implement composite workspace references, legal checks, unique idempotency/quote-consumption/provider mapping and query indexes. **Creative owns only `0006`; root/Identity owns or explicitly assigns shared schema registry and serialized Drizzle journal integration.** Do not independently rewrite migration metadata or other domains' migrations.

Apply migrations only to the verified isolated DB after registry assignment. Implement version conflicts, cursor/filter search and protected archival. Exact annotation lookup must preserve old captions after subsequent head edits; GC cannot remove referenced revisions.

Evidence gate: real-PostgreSQL migration application and constraint checks; parent/media/set/persona/workspace isolation; stale CAS conflicts; ordered set membership atomicity; immutable caption reference lookup and no latest-head substitution. Tests must fail when the invariant is violated, rather than merely mirror helper code.

### 3. Implement verified media and quotas

Build storage/probe adapters and upload/finalization/access application services. Enforce inclusive 10,485,760-byte image and 52,428,800-byte video limits, JPG/JPEG/PNG/WebP versus MP4/MOV contexts, image-only and video-only prerequisites, byte/signature/container/decode checks, ownership/checksum and decoded resource limits. Reserve quota before upload authorization; make finalize/CAS idempotent, reconcile actual bytes/usage and enqueue deletion-confirmed cleanup. Do not expose staging/rejected objects. Implement authenticated short-lived media access or the root-approved proxy/revocation policy, and bounded allowlisted provider output fetch.

Evidence gate: exact boundary sizes, spoofed/malformed/unsupported content, image-only drag/drop rejection, cross-workspace object/access denial, concurrent quota contention, finalize duplicates, expired sessions and cleanup failure recovery. Keep provider/storage capabilities unavailable if runtime is missing.

### 4. Implement drafts, sources, quotes and approval

Add authorized API/application paths for creative/script/annotation/set/persona drafts and source selection. Resolve actual authorized versioned inspiration/brand/brief/media/persona references and snapshot ordered set members. Reject unknown format/mode and unsupported fields/options. Implement canonical snapshot/hash, server Billing quote and explicit approval; changes in generation-affecting fields/references invalidate the quote. Base-image review records exact verified image/persona versions; training has a separate quote and approval.

Evidence gate: each existing form family persists/reloads; source permission/version and set-order changes reject stale quotes; foreign/archived/unverified references fail; duplicate quote consumption cannot create multiple jobs; draft/caption saves and existing-variant scheduling never invoke generation charges.

### 5. Implement durable jobs, provider execution and settlement

Create jobs and reservation outbox atomically on quote approval. Integrate stable Billing operation keys and outcome lookup; dispatch only after confirmed funds and dispatch revalidation. Implement durable worker leases/fencing, due scheduling/backoff, provider submit intent/client reference, polling or authenticated callback inbox, and reconciliation of unknown outcomes before resubmission. Disable adapters lacking idempotent submit/lookup unless root approves a manual uncertainty protocol.

Verify/store immutable output before committing result plus capture outbox. Separate execution and settlement state; verified-but-unsettled results show settlement pending and are withheld from Ready under the ratified policy. Confirm exactly one capture/release disposition; release only definitive eligible failure/nonexecution, never local timeout alone. Persist cancellation intent, handle late results, restart recovery and explicit fresh-quoted retry. Persona ready requires verified base/training artifacts and correct staged approval/settlement.

Evidence gate: crash injection around reserve, submit, output commit and capture; duplicate requests/workers/callbacks; stale lease fencing; reserve/capture/release uncertainty and exclusive settlement; cancellation versus dispatch/completion; restart and deadline reconciliation. Test-only adapters prove invariants, not live generation or training.

### 6. Wire actual supported UI and neighboring domains

Only within assigned shared-file ownership, replace localStorage/customer fixtures with Identity-authenticated APIs and current workspace state. Wire catalog availability, all supported builder controls, saved scripts/variants, real remix source and ordered set selection, upload verification state, draft conflicts, polling/progress, verified preview/download, persistent feedback and persona base review/training steps. Update credit/storage/count/plan displays from authoritative domains. Use explicit MiB limits and ratified generation charge copy; remove save/schedule charging and fixture slideshow-cost claims. Preserve visual design and honest empty/loading/unavailable/error states.

Delegate existing-variant scheduling to Publishing; display its placement summaries without inventing placements, dates or metrics. Provide immutable ready manifests and exact caption-revision lookup to Publishing/Advertising. Keep unavailable provider/research/placement actions visibly unavailable. Never turn fixtures into real records.

Evidence gate: browser verification across save/reload, workspace switching, actual source/set selection, form prerequisites, incomplete upload, conflict and missing-integration states; actual accessible media download; captions remain immutable for an already-consumed placement reference. No publishing or ad-spend verification.

### 7. Independent review, fixes and final acceptance report

Run meaningful module/integration checks and web package `test`, `typecheck`, `lint`, `build` after shared integration. Document environment-related failures separately from product defects. Request independent **GPT-6.1 Sol MEDIUM** code review against accepted PRD/spec/plan, emphasizing isolation, immutable references, media safety, durable external-call uncertainty and settlement. Use **GPT-6 Luna HIGH** for confirmed fixes; reviewer rechecks every blocking finding and appropriate regression evidence. Repeat only checks justified by changes/failures.

Final report must identify implemented routes/UI, exact verification performed, isolated DB/migration evidence, review findings/dispositions and unmet criteria. Real configured provider generation/training acceptance requires separately authorized execution and verified output evidence; test doubles, adapter interfaces and missing credentials cannot satisfy it. Do not purchase, publish, deploy, migrate production or launch ad spending. Mark provider-dependent journeys blocked when evidence is unavailable, even if local CRUD/tests pass.

## Completion classification

- **PLAN READY:** accepted PRD, accepted specification and this actionable plan exist with provenance and explicit prerequisites. This is the current state.
- **IMPLEMENTATION BLOCKED:** root GO, shared contracts/ownership or isolated runtime prerequisites remain outstanding. No implementation has been authorized by this artifact.
- **IMPLEMENTED/VERIFIED:** only after authorized Luna implementation, meaningful isolated checks, independent Sol review and confirmed fixes; qualify every provider-dependent acceptance gap separately.
