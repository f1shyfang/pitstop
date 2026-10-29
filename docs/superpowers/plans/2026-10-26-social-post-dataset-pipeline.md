# Implementation Plan: LinkedIn & X Creative Dataset Pipeline

Revision: 2 — 2026-10-26. Status: internal implementation foundation delivered; production acceptance gates remain open. Sources: [PRD revision 2](../specs/2026-10-26-social-post-dataset-prd.md), [technical specification](../specs/2026-10-26-social-post-dataset-tech-spec.md), [review record](../../reviews/2026-10-26-social-post-dataset-review.md).

Implementation update (2026-10-26): feature code now implements the internal pipeline foundation, SDK adapters, schema, worker, review/search/export UI and deterministic tests. The backlog below remains the target plan, not a claim that every production acceptance gate passed. See [implemented behavior, deviations, test commands and outstanding production prerequisites](../../dataset-pipeline-operations.md). T01 real-corpus validation and T12 production rollout remain open; model migration automation, fuzzy deduplication, independent-worker host testing and backup/monitoring provisioning remain follow-up work.

## Working rules and approval boundary

Implement internal-first. Preserve Slowlane UI/demo fixtures, browser keys and the existing users API behavior. Follow domain/application/infrastructure/presentation boundaries. Read applicable AGENTS instructions and installed Next.js guides before application work. Recheck repository state before every change; inspected baseline is `61486fb`.

The user subsequently authorized implementation. Deterministic contracts/adapters/tests and feature code are implemented on the feature branch; production migration/deployment and real-provider evaluation remain gated. Real model evaluation and production deployment have the specific external gates below; do not block all engineering on an unselected bucket/provider. No new services or external communications beyond the GitHub handoff are implied.

Each task should become a small reviewable code change in listed order. Dependency IDs are explicit. Owner labels are roles to assign, not fictional people. Do not open additional issues/PRs automatically as part of this documentation task.

## Phase 1 — Evaluate feasibility and freeze contracts

### T01 — Corpus, evaluation and production decision record

Owner: product/data lead with engineering lead. Dependencies: none; external model evaluation requires source/model-processing permission and configured budget.

- Select permitted recordings and annotate at least 50 canonical posts per platform plus repeated occurrences, including all PRD failure cases. Keep a held-out split frozen before tuning. Store data in access-controlled evaluation storage, never Git.
- Implement an offline evaluator for occurrence matching, canonical duplicate scoring, CER including missed readable posts, completeness and unsupported observations. Use spec matching/normalization and record annotation adjudication, corpus manifest and thresholds.
- Prototype FFmpeg decoding, OpenCV motion/overlap and vision/OCR reconstruction. Record cost, video-minute latency, frame counts, reviewer effort and failure modes separately for LinkedIn/X.
- Confirm worker host supports Node + FFmpeg + pinned Python/OpenCV, direct PostgreSQL leases and pgvector. Select actual storage/model adapters and verify provider handling/retention terms. Record models/dimensions/pricing in versioned manifests.
- Ratify or adjust proposed size/duration/frame/concurrency/retry defaults with evidence. Assign named corpus/admin/operations/data-rights owners; approve production budget ceilings, retention/backup erasure and expected volume.

Acceptance: reproducible report with exact denominators/confidence intervals, failures, measured provider/runtime costs and a signed-off decision register. Missing targets are explicit gaps requiring remediation or scope revision. No claim of >=95% validation without measured evidence.

Code deliverable: evaluator and synthetic fixture tests can land after plan approval; real provider trials stay gated. Later production adapter/deployment tasks cannot exit without decisions recorded here.

### T02 — Shared schemas, domain rules and provider ports

Owner: engineering. Dependencies: plan approval; can start while T01's external evaluation is pending.

- Create `packages/datasets` for Zod/JSON schemas, entities, eligibility rules and application ports; create `packages/datasets-infrastructure` for shared adapters. Register package exports/scripts in the pnpm workspace.
- Define versioned observation/metric/evidence/run/stage/revision/classification/search/export DTOs. Null, approximate/exact labels, body/thread completeness and model versions must have explicit representations.
- Add ports for storage, media helper, vision, classification, embeddings, jobs, repositories and clock/IDs. Domain/application imports no Next.js, Drizzle, SDKs or env globals.
- Define retry/error taxonomy, manifest hashes, content hash inputs and idempotency rules. Add fixture adapters for the full workflow; export JSON Schema for Python-bound payloads.

Acceptance/tests: unknown-key/invalid schema rejection, null/approximate preservation, completeness/eligibility truth table, immutable revisions and deterministic hash/version fixtures. Contract tests validate Node/Python artifacts against the same schema.

## Phase 2 — Persistence, authorization and extraction

### T03 — Workspace authority and database migrations

Owner: engineering. Dependencies: T02; production pgvector/deployment confirmation from T01.

- Add schema groups from the technical specification, composite tenant FKs, immutable revisions, occurrence/metric history, job uniqueness, permissions, epochs and export/deletion records.
- Expand Drizzle schema discovery beyond the users-only path. Share connection/schema adapters for worker and web while preserving existing user endpoints and TLS config.
- Implement trusted Clerk-ID membership lookup, cumulative role checks and operator bootstrap of named administrator; prevent last-admin removal and untrusted auto-enrollment.
- Implement the shared SQL eligibility query/view. Include every current revision/source/duplicate/classification/lifecycle condition in integration fixtures.

Acceptance/tests: migrate an empty disposable PostgreSQL/pgvector DB and a users-only DB; prove existing user behavior remains intact. Reject cross-workspace FKs and unauthorized reads/writes. Verify unknown permission, partial body and stale revision exclusion. Include migration smoke tests in CI using an isolated DB, never a shared production database.

### T04 — Durable worker and stage transaction engine

Owner: engineering. Dependencies: T02–T03.

- Add `apps/worker` Node entrypoint, pinned media-helper interface and shared infrastructure composition. Keep all media work outside web handlers.
- Implement atomic SKIP LOCKED claims, leases/heartbeats, run generation fencing, retries, cancellation and output/next-job transactions.
- Write immutable objects before publication; use token-checked commits. Add orphan sweeper and recoverable stale-lease scan. No DB transaction stays open during decoding or model calls.
- Implement persisted resource/spend reservations and structured progress/error reporting; provider calls require approved configured budgets. Add job/status polling contracts.

Acceptance/tests: crash after object upload/before commit, transaction rollback, queue redelivery, expired lease completion, cancellation race and duplicate stage insert. Assert one committed output/next-job, no lost successor, no stale publication and no repeated successful stage. Unknown provider outcomes remain conservatively accounted for.

### T05 — Private uploads, source permissions and evidence access

Owner: engineering. Dependencies: T03–T04; real storage adapter waits for T01 provider decision.

- Add server-generated immutable multipart upload keys, size verification, idempotent finalization and abandoned-upload cleanup. Finalization queues worker validation; it does not decode on the request path.
- Add FFprobe validation, local-only source handling, decoder limits and media metadata/checksum capture. Reject unsupported/corrupt media with actionable errors.
- Add versioned rights/admin membership endpoints, request authorization and authenticated video/frame Range streams. Prevent direct signed read URLs and shared caches.
- Add recording upload/list/detail UI in the dataset area using real workspace memberships; display limits, stage counts and job errors. Keep fixture Library unchanged.

Acceptance/tests: malformed/oversized/corrupt/interrupted upload, finalize replay/conflict, client object-key injection, nonmember/consumer evidence request, rights revocation before model dispatch and invalid Range. Verify source upload time never fills capture time.

### T06 — Adaptive reconstruction and observable extraction

Owner: engineering/data. Dependencies: T04–T05; real vision adapter and algorithm thresholds from T01.

- Implement sampling, segmentation, reconstruction and per-post extraction stages from the frozen run manifest. Preserve original-coordinate evidence and multiple timestamp ranges.
- Persist canonical candidates, occurrences, raw text/line breaks, field uncertainty, approximate metrics and separate real capture time/video offsets. Preserve partial article/thread/quote/repost distinctions.
- Record coverage truncation at frame/resource caps. Keep uncertain records reviewable; do not retry a whole recording because one post fails.
- Re-run the held-out evaluator without retuning on held-out failures; publish measured comparison to spike baselines.

Acceptance/tests: overlapping-frame consolidation, repeated occurrences, truncated bodies, distinct quoted text, cropped authors, null vs zero, approximate counts, no invented thread members and source-traceable spans. Exit with usable draft posts and evidence; target misses stay explicit.

## Phase 3 — Classification and human review

### T07 — Structured creative analysis

Owner: engineering/data. Dependencies: T02, T06; real classification model gated by T01.

- Implement strict structured model output, taxonomy/prompt/model manifest and explanations. Treat source content as data; never execute embedded instructions.
- Store independent immutable analysis revisions, reviewer corrections and unknown labels. A provider/parse failure preserves observable drafts and yields a retriable classification job.
- Add model output validation, bounded invalid-JSON retry and budget checking. Provide manual classification correction so reviewers can resolve failed/uncertain output.

Acceptance/tests: malformed JSON, unknown taxonomy versions, prompt-like source content, missing attributes, budget exhaustion and independent edits. No interpreted field overwrites observed author/text/metrics.

### T08 — Revision-safe review, deduplication and reprocess UI

Owner: engineering with internal reviewers. Dependencies: T06–T07.

- Build queue, side-by-side source editor and duplicate comparison. Implement approve/reject/reopen, distinct/merge and reasoned archival partial approval against expected revisions.
- Implement ordered duplicate locks, cycle/same-workspace checks and occurrence preservation; never auto-merge fuzzy/short-text matches or quote-posts.
- Add explicit run-generation reprocess action, suspension, old/new comparison, split/merge/disappearance reconciliation and audited unchanged-revision restoration after failed/cancelled runs.
- Transactionally update eligibility epochs and index/export invalidations on review edits, rights changes and merges. Add classification completeness requirement for downstream eligibility.

Acceptance/tests: concurrent stale edit/approval (`409`), open-duplicate approval block, partial approved but excluded, canonical merge history, stale worker correction overwrite and rejected reprocess restoration after revoked permission. Reviewer usability pass completes the full upload-to-approval journey.

## Phase 4 — Retrieval and exports

### T09 — Current-revision embedding and hybrid retrieval

Owner: engineering. Dependencies: T03, T07–T08; real embedding model/dimensions from T01.

- Add approval-triggered embedding jobs with revision/model/content hashes. Recheck eligibility at dispatch and publication.
- Implement FTS and exact cosine retrieval with the shared eligibility predicate, bounded candidate sets, reciprocal-rank fusion and author/thread diversity rules.
- Implement active-model backfill/switch, dimension guards, indexing status, membership/epoch final checks and explicit provider-unavailable behavior. No result cache in v1.
- Add authenticated search UI/API and documented brief-to-pattern DTOs without building generation.

Acceptance/tests: keyword availability before embedding, stale vector/current revision mismatch, incompatible models, cross-workspace vector matches, revoked source mid-query, fewer diverse results and embedding-provider failure. Benchmark exact-search latency at the approved expected dataset size; record a measured ANN upgrade trigger rather than adding one speculatively.

### T10 — Versioned asynchronous JSONL/CSV exports

Owner: engineering. Dependencies: T08–T09.

- Implement snapshot item manifests, epoch validation, export jobs/status and requester/admin-only authenticated streaming download.
- Encode schema v1 exactly as specified: canonical JSONL, documented CSV null/nested-object handling and formula-safe scalar cells.
- Recheck snapshot permissions at publication/download/chunk boundaries; invalidate stale exports and expire private objects. Do not issue signed bearer read URLs.

Acceptance/tests: text line-break/null round trips in JSONL, CSV quotes/backslashes/formula cells, pending job replay, revoked membership/source after creation and access during deletion. Download explains that already delivered bytes cannot be recalled.

## Phase 5 — Erasure, resilience and internal rollout

### T11 — Complete lifecycle cleanup and failure recovery

Owner: engineering/operations. Dependencies: basic tombstone/fencing starts in T03–T05; complete validation after T08–T10.

- Erase content-bearing revisions/analyses, all evidence/occurrences/metrics, vectors, generated exports and storage objects. Keep only approved noncontent audit events/tombstones.
- Suspend posts losing supporting sources; require explicit remaining-evidence review. Test canonical/duplicate deletion with shared recording occurrences.
- Add retention sweeps, orphan cleanup, retry/dead-letter visibility and restore-time tombstone replay. Resolve provider data-retention/backup obligations before production.

Acceptance/tests: idempotent partial cleanup retry, recording delete with alternate source, frame/object orphan, deletion during active worker/export/stream, expired evidence and restoring a pre-deletion backup. Cleanup continues while normal workers/ingestion are disabled.

### T12 — Operations, acceptance report and release

Owner: engineering/operations and product/data lead. Dependencies: T01 acceptance and T02–T11.

- Add content-free metrics/logs for queue age, failure/retry/lease recovery, latency, frame caps, spend, review corrections, indexing and deletion backlogs. Configure alerts from approved values.
- Exercise worker restarts, provider throttling, budget exhaustion and concurrency under longer recordings. Verify storage costs and decoder CPU/memory limits against deployment capacity.
- Publish held-out accuracy/coverage/cost results, permissions/deletion evidence, known limitations and internal reviewer signoff. Run repository lint/typecheck/tests/build plus isolated integration/evaluation suites.
- Write runbooks for retry/reprocess, provider failures, erasure, orphan cleanup, model changes and migration/restore. Enable for named internal workspaces only. Rollback disables ingestion/search and pauses ordinary workers while cleanup stays active.

Exit: named product/engineering/data-rights owners accept measured results and operating policy. No customer release, publishing, generation or historical virality scoring is included.

## Traceability and verification

| PRD requirement | Primary tasks | Required evidence |
| --- | --- | --- |
| P1 ingestion/recovery | T03–T06 | Upload and crash/replay integration tests |
| P2 observed reconstruction | T01, T06 | Held-out scores, coverage, evidence fixtures |
| P3 dedup/classification | T07–T08 | Versioned analysis and canonical merge tests |
| P4 review/eligibility | T03, T08 | Eligibility matrix and concurrent review tests |
| P5 retrieval/export | T09–T10 | Negative retrieval cases and export fidelity |
| P6 permissions/deletion | T03, T05, T11 | Cross-workspace denial, cleanup/restore report |
| P7 performance evidence | T02, T06, T09 | Unknown-date preservation and no viral ranking |

Use domain unit tests for actual invariants, PostgreSQL/pgvector tests for transactional/query behavior, fixture adapter tests for provider boundaries and end-to-end tests for curator/reviewer/consumer journeys. Never target production databases in CI. Real model evaluations are separate, permissioned and budgeted.

Documentation verification: relative links, heading/anchor integrity, requirement/task coverage, contract consistency, whitespace, scope and GitHub issue round-trip. No runtime tests can establish a PRD's extraction accuracy. All implementation checkboxes remain open until code and acceptance evidence exist.
