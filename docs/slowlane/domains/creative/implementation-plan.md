# Creative Production implementation plan

Status: **PLAN READY — root conditional GO permits domain-private backend implementation after independent plan acceptance. Runtime integration remains gated.** PRD and specification have separate accepted independent reviews (`prd-review.md`, `tech-spec-review.md`). Root’s conditional GO supersedes the earlier blanket wait: owned schema/migration-source, domain logic, repositories, API handlers and deterministic tests may proceed through explicit dependency ports while shared contracts are pending. No implementation or execution evidence is claimed by this plan.

## Provenance and routing

Authored by the fresh coordinator-assigned **GPT-6.1 Sol, MEDIUM reasoning** planning agent after reading both accepted reviews and the final PRD/specification. The route is assigned provenance, not an independently inspected serving backend. Source baseline is `bc2f4426d7b55172766a30c00f1feadcfa938357`; actual Studio/Composer/UploadArea/catalog, users schema, package scripts and Drizzle configuration were inspected during planning. No code, migration, browser, database or provider execution occurred in this planning pass.

After independent plan acceptance activates root’s conditional GO, assign permitted implementation to **GPT-6 Luna, HIGH reasoning** workers. Do not silently substitute another model or reasoning level; report unavailable routing. Root serializes implementation writers in this checkout. After implementation, use a separate **GPT-6.1 Sol, MEDIUM reasoning** agent for independent code review, followed by Luna HIGH fixes and independent Sol MEDIUM confirmation. Planning acceptance does not bypass that sequence.

## Root freeze amendment and assigned UI scope

Provenance: explicit root freeze/ownership instruction received after independent plan acceptance. It supersedes earlier pending-ownership assumptions; the local baseline `program.md` does not yet contain that amendment. Creative alone creates/schedules/dispatches jobs and owns execution/recovery. Billing only persists reservations/settlement; Planning delegates intent through Creative and never executes duplicate jobs.

Root now assigns Creative **all `studio.tsx` and only `brand.tsx`’s `MediaUpload` portion**. Those UI edits are authorized; only their missing runtime integrations remain gated. Planning owns **`app.tsx` Composer/UploadArea**: coordinate interface/integration requests with that owner, do not edit `app.tsx`. All other shared-file permissions remain explicit gates. Add an authenticated bounded Creative internal runner using root/Identity service auth (max 20 due tasks/30-second invocation, adapter deadlines, no client-selected workspace/provider task payload). Missing service auth/runtime leaves runner unavailable; no auth duplication.

## Shared-contract integration amendment

Root’s concrete target was read remotely at `docs/slowlane/shared-contracts.md`, ref `MichaelF/slowlane-backend`, blob `d3b147d6bb8af1629c0f3beca75027b51b073622`. It is a target awaiting Identity runtime confirmation, not evidence exports exist. Retain explicit private ports and deterministic adapters under existing conditional GO; map real adapters to:

- `@/lib/db` (`getDb`, `AppDb`, `AppTx`), `@/lib/db/schema`, Identity branded IDs; `@/lib/auth/actor` (`requireActor`) and `@/lib/auth/workspace` (`requireWorkspace`, `withWorkspaceMutation`). Verify reads combine current membership and resource lookup atomically; mutations use supplied transaction and workspace-before-business/job lock order. Never duplicate Clerk/auth or cache global workspace authority.
- `@/lib/jobs/service` (`requireServiceCapability`, `serviceCapabilityForCli`, `withServiceWorkspaceMutation`), purpose `creative.jobs.run`; configured token/scope allowlist, persisted tenant/initiator IDs and membership/role/consent recheck. Discover due work without job locks, then claim/revalidate with workspace lock first; effects after commit. Add lock-order and revoked-initiator runner tests.
- `@/lib/api/route` (`identityRoute`, `guardMutation`), `@/lib/api/validation` (`readJson`), `@/lib/audit` (`appendAudit`), `@/lib/api/contracts` (`ApiSuccess`, `ApiFailure`, `Page`). Map errors to target codes, enforce cookie Origin/Fetch Metadata/JSON guards, explicit bearer-runner exception and private/no-store responses.
- `@/components/providers/workspace-provider` (`WorkspaceProvider`, `useWorkspace`) and `@/lib/client/api-fetch` (`apiFetch`, `useWorkspaceApi`). Scoped requests capture actor/workspace/generation and reject/abort stale completions; clear tenant state/polling on generation switch/signout and verify old responses cannot repopulate it. Planning owns shared Composer/UploadArea wiring; Creative integrates only granted UI regions.

Targeted evidence: membership revoked between earlier context resolution and read cannot reveal resource; competing mutations/runner claims follow workspace-first locks; service purpose/initiator checks deny unauthorized runs; response envelope/error mapping and generation-switch stale-request rejection hold. Missing runtime exports keep corresponding integration unavailable and documented, without blocking permitted source/test work.

## Decisions and prerequisites for integration and enablement

| Owner | Concrete decision/artifact needed |
|---|---|
| Identity/root | Final auth/workspace/role, DB transaction/error/client-fetch exports; race-safe revocation behavior; exact shared schema registry and migration journal integration assignment. |
| Billing/root | Ratify or replace reserve-before-dispatch/capture-after-verified-output policy and approval copy. Supply bound quote, entitlement/capability, credit/storage quota reservation APIs, lookup/idempotency, exclusive capture/release, reservation renewal/expiry and billable-failure/cancellation rules. |
| Brand/Intelligence/Planning | Versioned authorized source/brand/product/brief references; source provenance/access terms; race-safe submission/dispatch validity/revocation contract. |
| Publishing/Advertising/root | Exact immutable variant/media/caption-revision consumption; placement summaries; race-safe dependency and retention/GC protocol. Until settled, destructive archive/GC remains disabled where dependencies can race. |
| Root/infrastructure | Selected real generation/training adapters and credentials; private storage and isolated namespace; bounded image/video probe/codec runtime and safe egress; durable worker invocation, heartbeat/reconciliation ownership. |
| Root/frontend | Granted: all `studio.tsx`, only `brand.tsx` MediaUpload. Planning owns `app.tsx` Composer/UploadArea; coordinate owner changes. Catalog/shared composition outside granted scope still needs assignment. Real source/set selectors/persona completion inside Studio may proceed. |
| Root/test infrastructure | Verified isolated PostgreSQL connection and migration authority, test-only adapter configuration, browser/runtime setup. Existing production Neon is forbidden; coordinator's Mac test DB is not accessible to the cloud task. |

These contracts are proposals awaiting their owners, not assumed existing exports. Before implementation, re-read latest integrated contracts/source and identify drift. Under root’s conditional GO, define explicit domain-private dependency ports and deterministic test adapters in owned paths; isolate uncertain contracts for later mapping. Missing production adapters fail explicitly unavailable. Do not duplicate Clerk/authentication, fabricate real shared exports, edit unassigned shared frontend/registry files, or claim a test adapter is integrated infrastructure. Pure logic, schema/migration-source, repository and injected API-handler work/tests may proceed without a DB; DB application and real integration remain blocked until their specific prerequisites exist. Record approved decisions and return material semantic changes through review.

## Ordered work and evidence gates

### 1. Establish authorized development environment

After independent plan acceptance and root’s conditional GO, read relevant installed Next.js 16 guides as required by `apps/web/AGENTS.md`. Verify the assigned branch/worktree and permitted file ownership; preserve unrelated files. Inspect safe configuration names without printing secrets. Provision a dedicated cloud/local development PostgreSQL database or branch; confirm explicitly nonproduction target, connectivity and clean schema. Use a separate private storage namespace and test adapters labeled test-only. If no isolated DB is available, continue permitted pure/schema-source/repository/API-handler work with explicit ports and deterministic tests; record DB application and real-DB verification blocked. Never fall back to existing Neon or the inaccessible Mac DB.

Evidence gate: record assigned files, available versus pending contract references/versions, explicit private ports and test-adapter boundaries. Verify nonproduction DB identity/storage/worker configuration before using each real dependency; absent setup blocks only that dependency’s integration evidence. No production migrations or paid/public effects.

### 2. Implement schema and persistence foundation

In the owned Creative module, add domain types, strict validators, repositories and composition through explicit dependency ports. Use finalized Identity contracts when available; otherwise leave the real authorization/DB adapter explicitly unavailable and test injected handlers without duplicating authentication. Create migration `0006` for workspace-scoped creatives/variants/scripts, append-only annotation revisions and CAS heads, media/uploads, ordered sets, personas, quotes/jobs/events/outbox/inbox. Implement composite workspace references, legal checks, unique idempotency/quote-consumption/provider mapping and query indexes. **Creative owns only `0006`; root/Identity owns or explicitly assigns shared schema registry and serialized Drizzle journal integration.** Do not independently rewrite migration metadata or other domains' migrations.

Apply migrations only to the verified isolated DB after registry assignment. Implement version conflicts, cursor/filter search and protected archival. Exact annotation lookup must preserve old captions after subsequent head edits; GC cannot remove referenced revisions.

Evidence gate: domain/schema-source/repository/handler tests may run now using deterministic ports; real-PostgreSQL migration application and constraint checks remain separately blocked without verified isolated DB and registry assignment; parent/media/set/persona/workspace isolation; stale CAS conflicts; ordered set membership atomicity; immutable caption reference lookup and no latest-head substitution. Tests must fail when the invariant is violated, rather than merely mirror helper code.

### 3. Implement verified media and quotas

Build upload/finalization/access application services and explicit storage/probe/quota ports; deterministic adapters may test them now, while real adapters remain unavailable until contracts/runtime are supplied. Enforce inclusive 10,485,760-byte image and 52,428,800-byte video limits, JPG/JPEG/PNG/WebP versus MP4/MOV contexts, image-only and video-only prerequisites, byte/signature/container/decode checks, ownership/checksum and decoded resource limits. Reserve quota before upload authorization; make finalize/CAS idempotent, reconcile actual bytes/usage and enqueue deletion-confirmed cleanup. Do not expose staging/rejected objects. Implement authenticated short-lived media access or the root-approved proxy/revocation policy, and bounded allowlisted provider output fetch.

Evidence gate: exact boundary sizes, spoofed/malformed/unsupported content, image-only drag/drop rejection, cross-workspace object/access denial, concurrent quota contention, finalize duplicates, expired sessions and cleanup failure recovery. Keep provider/storage capabilities unavailable if runtime is missing.

### 4. Implement drafts, sources, quotes and approval

Add authorized API/application paths for creative/script/annotation/set/persona drafts and source selection. Resolve actual authorized versioned inspiration/brand/brief/media/persona references and snapshot ordered set members. Reject unknown format/mode and unsupported fields/options. Implement canonical snapshot/hash, Billing quote port and explicit approval; real quote adapter remains unavailable until Billing contract delivery; changes in generation-affecting fields/references invalidate the quote. Base-image review records exact verified image/persona versions; training has a separate quote and approval.

Evidence gate: each existing form family persists/reloads; source permission/version and set-order changes reject stale quotes; foreign/archived/unverified references fail; duplicate quote consumption cannot create multiple jobs; draft/caption saves and existing-variant scheduling never invoke generation charges.

### 5. Implement durable jobs, provider execution and settlement

Creative alone creates jobs and reservation outbox atomically on quote approval; Billing persists reserve/settlement state only and never dispatches generation. Implement stable Billing operation keys and outcome lookup through explicit ports, with unavailable real adapters until contracts land; dispatch only after confirmed funds and dispatch revalidation. Implement authenticated bounded internal runner invocation using the shared service-auth port, durable worker leases/fencing, due scheduling/backoff, provider submit intent/client reference, polling or authenticated callback inbox, and reconciliation of unknown outcomes before resubmission. Disable adapters lacking idempotent submit/lookup unless root approves a manual uncertainty protocol.

Verify/store immutable output before committing result plus capture outbox. Separate execution and settlement state; verified-but-unsettled results show settlement pending and are withheld from Ready under the ratified policy. Confirm exactly one capture/release disposition; release only definitive eligible failure/nonexecution, never local timeout alone. Persist cancellation intent, handle late results, restart recovery and explicit fresh-quoted retry. Persona ready requires verified base/training artifacts and correct staged approval/settlement.

Evidence gate: crash injection around reserve, submit, output commit and capture; duplicate requests/workers/callbacks; stale lease fencing; reserve/capture/release uncertainty and exclusive settlement; cancellation versus dispatch/completion; restart and deadline reconciliation. Test-only adapters prove invariants, not live generation or training.

### 6. Integrate finalized adapters, supported UI and neighboring domains

Granted Studio and Brand MediaUpload UI changes may proceed now using explicit unavailable states for missing adapters; real integrations still require finalized contracts/runtime. Within that granted ownership, replace localStorage/customer fixtures with Identity-authenticated APIs and current workspace state. Wire catalog availability, all supported builder controls, saved scripts/variants, real remix source and ordered set selection, upload verification state, draft conflicts, polling/progress, verified preview/download, persistent feedback and persona base review/training steps. Update credit/storage/count/plan displays from authoritative domains. Use explicit MiB limits and ratified generation charge copy; remove save/schedule charging and fixture slideshow-cost claims. Preserve visual design and honest empty/loading/unavailable/error states.

Delegate existing-variant scheduling to Publishing; display its placement summaries without inventing placements, dates or metrics. Provide immutable ready manifests and exact caption-revision lookup to Publishing/Advertising. Keep unavailable provider/research/placement actions visibly unavailable. Never turn fixtures into real records.

Evidence gate: browser verification across save/reload, workspace switching, actual source/set selection, form prerequisites, incomplete upload, conflict and missing-integration states; actual accessible media download; captions remain immutable for an already-consumed placement reference. No publishing or ad-spend verification.

### 7. Independent review, fixes and final acceptance report

Run meaningful module/integration checks and web package `test`, `typecheck`, `lint`, `build` after shared integration. Document environment-related failures separately from product defects. Request independent **GPT-6.1 Sol MEDIUM** code review against accepted PRD/spec/plan, emphasizing isolation, immutable references, media safety, durable external-call uncertainty and settlement. Use **GPT-6 Luna HIGH** for confirmed fixes; reviewer rechecks every blocking finding and appropriate regression evidence. Repeat only checks justified by changes/failures.

Final report must identify implemented routes/UI, exact verification performed, isolated DB/migration evidence, review findings/dispositions and unmet criteria. Real configured provider generation/training acceptance requires separately authorized execution and verified output evidence; test doubles, adapter interfaces and missing credentials cannot satisfy it. Do not purchase, publish, deploy, migrate production or launch ad spending. Mark provider-dependent journeys blocked when evidence is unavailable, even if local CRUD/tests pass.

## Completion classification

- **PLAN READY / CONDITIONAL BACKEND GO:** accepted PRD/specification and this plan exist. On independent plan acceptance, root’s conditional GO authorizes domain-private backend/schema-source/repository/API-handler work and deterministic tests in owned paths using explicit ports; exact Luna HIGH routing applies.
- **INTEGRATION BLOCKED:** missing finalized shared contracts/adapters, additional shared-file assignment, isolated DB/storage/worker or provider prerequisites block corresponding real integration, DB application, unassigned frontend edits and runtime enablement. Granted Studio and Brand MediaUpload edits may proceed, with unavailable states for missing adapters. They do not block the permitted private work. Authentication must not be duplicated.
- **IMPLEMENTED/VERIFIED:** only after authorized Luna implementation, meaningful isolated checks, independent Sol review and confirmed fixes; qualify every provider-dependent acceptance gap separately.

## Root Brand media correction: targeted implementation work

Provenance: subsequent root instruction, cross-checked against baseline `brand.tsx` pronunciation `audio/*` and demo “MP4 or MOV · Max 100MB · Max 30s”. Interim working-source demo copy differs; the source baseline and root correction govern. This is a narrow active media-work amendment, not a new implementation claim.

The assigned media worker must add/verify `pronunciation_audio` (private supported actual audio, 10 MiB/60s inclusive) and distinct `demo_video` (MP4/MOV, 100 MiB/30s inclusive), while preserving generic library video 50 MiB. Update owned schema/context enums, validators/service, S3 upload bounds, probe MIME/container/codec/stream/duration checks and capability/client copy consistently. Coordinate Brand pronunciation attachment through Creative’s public server lookup port for exact authorized ready media ID/version in the supplied workspace transaction; Brand owns its record/UI outside Creative’s MediaUpload region. Exact export name is an integration agreement, not an asserted existing export.

Required targeted evidence: malformed/truncated/disguised audio and unsupported codec/video stream rejected; exact and over byte/duration boundaries for audio/demo; generic 50 MiB unchanged; wrong context, staged/rejected/foreign/stale media version cannot attach; ready version remains immutable and playback private; duplicate finalize/quota operations reconcile safely. Independent Sol MEDIUM review rechecks these additions. Existing Luna HIGH implementation routing, conditional GO and runtime/test-evidence distinctions continue.
